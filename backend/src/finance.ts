import { Router, type Request, type Response } from "express";
import { Op, type Transaction } from "sequelize";
import ExcelJS from "exceljs";
import { sequelize } from "./db.js";
import { BillEntry, BillType, User } from "./models.js";
import { CashMovement, CashTransfer, Deposit, Directory, Holding, HoldingSnapshot, Income } from "./finance-models.js";
import { assertDate } from "./utils.js";

export const finance = Router();
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
const cents = (value: string) => Math.round(Number(value) * 100);
const money = (value: number) => (value / 100).toFixed(2);
const days = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86400000;
const estimatedInterest = (row: { principal: string; rate: string; start: string; end: string }) =>
  money(Math.round(cents(row.principal) * Number(row.rate) * days(row.start, row.end) / 36500));

function numberText(value: unknown, scale = 2, positive = false) {
  const text = String(value ?? "").trim();
  if (!new RegExp(`^\\d{1,10}(\\.\\d{1,${scale}})?$`).test(text) || (positive && Number(text) <= 0)) {
    throw new Error("请输入有效的数值");
  }
  return Number(text).toFixed(scale);
}

function label(value: unknown, max: number, required = true) {
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && !text) || text.length > max) throw new Error(`请输入有效文本，最多 ${max} 个字符`);
  return text;
}

function postedDate(value: unknown) {
  const date = assertDate(value);
  if (date > today()) throw new Error("日期不能晚于今天");
  return date;
}

function period(query: Request["query"]) {
  const start = query.start ? assertDate(query.start) : undefined;
  const end = query.end ? assertDate(query.end) : undefined;
  if (start && end && start > end) throw new Error("结束日期不能早于开始日期");
  return { start, end };
}

function route(handler: (req: Request, res: Response, userId: number) => Promise<unknown>) {
  return (req: Request, res: Response, next: (error?: unknown) => void) => {
    const { user } = req as Request & { user: { id: number } };
    Promise.resolve(handler(req, res, user.id)).catch(next);
  };
}

export function withFinanceLock<T>(userId: number, action: (tx: Transaction) => Promise<T>, requireEnabled = true) {
  return sequelize.transaction(async tx => {
    const user = await User.findByPk(userId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!user || (requireEnabled && user.status !== "ENABLED")) throw new Error("账号不可用");
    return action(tx);
  });
}

async function ensureDefaults(userId: number, transaction: Transaction) {
  const exists = await Directory.findOne({ where: { userId, kind: "income-type", isDefault: true }, transaction });
  if (!exists) {
    const [salary] = await Directory.findOrCreate({
      where: { userId, kind: "income-type", name: "工资收入" },
      defaults: { userId, kind: "income-type", name: "工资收入", isDefault: true, sortOrder: 0, enabled: true },
      transaction
    });
    if (!salary.isDefault) await salary.update({ isDefault: true }, { transaction });
  }
}

function directoryKind(value: unknown) {
  if (value !== "bank" && value !== "income-type") throw new Error("目录类型不正确");
  return value;
}

finance.get("/directory/:kind", route(async (req, res, userId) => {
  const kind = directoryKind(req.params.kind);
  if (kind === "income-type") await withFinanceLock(userId, tx => ensureDefaults(userId, tx));
  res.json(await Directory.findAll({ where: { userId, kind }, order: [["sortOrder", "ASC"], ["id", "ASC"]] }));
}));

finance.post("/directory/:kind", route(async (req, res, userId) => {
  const kind = directoryKind(req.params.kind);
  const name = label(req.body?.name, 50);
  const enabled = req.body?.enabled !== false;
  const row = await withFinanceLock(userId, async transaction => {
    if (kind === "income-type") await ensureDefaults(userId, transaction);
    const maxSortOrder = await Directory.max<number, InstanceType<typeof Directory>>("sortOrder", { where: { userId, kind }, transaction });
    return Directory.create({ name, enabled, sortOrder: (maxSortOrder ?? 0) + 1, userId, kind, isDefault: false }, { transaction });
  });
  res.status(201).json(row);
}));

function directoryData(body: Request["body"]) {
  const sortOrder = Number(body?.sortOrder ?? 0);
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 1000000) throw new Error("排序必须是整数");
  return { name: label(body?.name, 50), sortOrder, enabled: body?.enabled !== false };
}

finance.put("/directory/:kind/:id", route(async (req, res, userId) => {
  const kind = directoryKind(req.params.kind);
  const data = directoryData(req.body);
  const row = await withFinanceLock(userId, async transaction => {
    const entry = await Directory.findOne({ where: { userId, kind, id: Number(req.params.id) }, transaction });
    if (!entry) throw new Error("记录不存在");
    return entry.update(data, { transaction });
  });
  res.json(row);
}));

finance.delete("/directory/:kind/:id", route(async (req, res, userId) => {
  const kind = directoryKind(req.params.kind);
  const id = Number(req.params.id);
  await withFinanceLock(userId, async transaction => {
    const entry = await Directory.findOne({ where: { userId, kind, id }, transaction });
    if (!entry) throw new Error("记录不存在");
    const used = kind === "bank" ? await Deposit.count({ where: { userId, bankId: id }, transaction })
      : await Income.count({ where: { userId, typeId: id }, transaction });
    if (used || entry.isDefault) throw new Error("该项目已被使用，可以停用");
    await entry.destroy({ transaction });
  });
  res.sendStatus(204);
}));

type CashRow = { key: string; date: string; label: string; note: string; amount: number; time: number; incomeId?: number; typeId?: number; transfer?: boolean };
const cashLabels = { OPENING: "期初活期余额", DEPOSIT: "转入储蓄", PAYOUT: "存款本息到账", RENEW_INTEREST: "转存利息到账" };

async function cashRows(userId: number, transaction: Transaction) {
  const where = { userId, occurredOn: { [Op.lte]: today() } };
  const [bills, incomes, movements, types, billTypes, transfers] = await Promise.all([
    BillEntry.findAll({ where, transaction }), Income.findAll({ where, transaction }),
    CashMovement.findAll({ where, transaction }), Directory.findAll({ where: { userId, kind: "income-type" }, transaction }),
    BillType.findAll({ where: { userId }, transaction }),
    CashTransfer.findAll({ where: { occurredOn: where.occurredOn,
      [Op.or]: [{ senderId: userId }, { recipientId: userId }] }, transaction })
  ]);
  const incomeNames = new Map(types.map(type => [type.id, type.name]));
  const billNames = new Map(billTypes.map(type => [type.id, type.name]));
  const rows: CashRow[] = [
    ...incomes.map(row => ({ key: `i${row.id}`, date: row.occurredOn, label: `收入 · ${incomeNames.get(row.typeId) ?? "其他"}`,
      incomeId: row.id, typeId: row.typeId, note: row.note, amount: cents(row.amount), time: (row.get("createdAt") as Date).getTime() })),
    ...bills.map(row => ({ key: `b${row.id}`, date: row.occurredOn, label: `支出 · ${billNames.get(row.billTypeId) ?? "其他"}`,
      note: row.note ?? "", amount: -cents(row.amount), time: (row.get("createdAt") as Date).getTime() })),
    ...movements.map(row => ({ key: `m${row.id}`, date: row.occurredOn, label: cashLabels[row.kind], note: row.note,
      amount: cents(row.amount), time: row.kind === "OPENING" ? 0 : (row.get("createdAt") as Date).getTime() })),
    ...transfers.map(row => {
      const outgoing = row.senderId === userId;
      return { key: `t${row.id}`, date: row.occurredOn, label: outgoing ? `转出 · ${row.recipientName}` : `转入 · ${row.senderName}`,
        note: row.note, amount: cents(row.amount) * (outgoing ? -1 : 1), time: (row.get("createdAt") as Date).getTime(), transfer: true };
    })
  ];
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.time - b.time || a.key.localeCompare(b.key, "en", { numeric: true }));
}

async function cashStatement(userId: number, query: Request["query"]) {
  const { start, end } = period(query);
  const min = query.min ? cents(numberText(query.min)) : 0;
  const max = query.max ? cents(numberText(query.max)) : Infinity;
  if (min > max) throw new Error("最大金额不能小于最小金额");
  const scope = String(query.scope ?? "");
  return sequelize.transaction(async transaction => {
    const rows = await cashRows(userId, transaction);
    const hasOpening = Boolean(await CashMovement.count({ where: { userId, kind: "OPENING" }, transaction }));
    let balance = 0;
    const items = rows.flatMap(row => {
      balance += row.amount;
      if ((start && row.date < start) || (end && row.date > end) || Math.abs(row.amount) < min ||
        Math.abs(row.amount) > max || (scope && (scope === "transfer" ? !row.transfer :
          row.typeId === undefined || (scope !== "income" && scope !== String(row.typeId))))) return [];
      return [{ ...row, amount: money(row.amount), balance: money(balance) }];
    }).reverse();
    return { items, balance: money(balance), hasOpening, firstDate: rows[0]?.date };
  });
}

finance.get("/cash", route(async (req, res, userId) => res.json(await cashStatement(userId, req.query))));

finance.get("/cash/recipients", route(async (_req, res, userId) => {
  const sender = await User.findByPk(userId);
  if (!sender || sender.status !== "ENABLED") return res.sendStatus(403);
  return res.json(await User.findAll({ attributes: ["id", "username"],
    where: { id: { [Op.ne]: userId }, status: "ENABLED" }, order: [["username", "ASC"]] }));
}));

finance.post("/cash/transfers", route(async (req, res, userId) => {
  const recipientId = Number(req.body?.recipientId);
  if (!Number.isSafeInteger(recipientId) || recipientId <= 0 || recipientId === userId) throw new Error("请选择其他用户");
  const amount = numberText(req.body?.amount, 2, true);
  const note = label(req.body?.note, 255, false);
  const requestId = req.body?.requestId;
  if (typeof requestId !== "string" || !/^[0-9a-f]{32}$/.test(requestId)) throw new Error("划转请求编号不正确");

  await sequelize.transaction(async transaction => {
    // Lock both accounts in ID order, including when two users transfer in opposite directions.
    const [firstId, secondId] = userId < recipientId ? [userId, recipientId] : [recipientId, userId];
    const lock = { transaction, lock: transaction.LOCK.UPDATE };
    const first = await User.findByPk(firstId, lock);
    const second = await User.findByPk(secondId, lock);
    const [sender, recipient] = firstId === userId ? [first, second] : [second, first];
    if (!sender || sender.status !== "ENABLED") throw new Error("账号不可用");
    const existing = await CashTransfer.findOne({ where: { senderId: userId, requestId }, transaction });
    if (existing) {
      if (existing.recipientId !== recipientId || cents(existing.amount) !== cents(amount) || existing.note !== note) {
        throw new Error("该请求已完成，请关闭弹窗后重新发起划转");
      }
      return;
    }
    if (!recipient || recipient.status !== "ENABLED") throw new Error("收款用户不存在或已停用");
    const rows = await cashRows(userId, transaction);
    if (rows.reduce((sum, row) => sum + row.amount, 0) < cents(amount)) throw new Error("活期余额不足");
    await CashTransfer.create({ senderId: userId, recipientId, senderName: sender.username,
      recipientName: recipient.username, occurredOn: today(), amount, note, requestId }, { transaction });
  });
  res.sendStatus(204);
}));

function incomeFields(body: Request["body"]) {
  const typeId = Number(body?.typeId);
  if (!Number.isSafeInteger(typeId) || typeId <= 0) throw new Error("请选择收入类型");
  return { typeId, occurredOn: postedDate(body?.occurredOn),
    amount: numberText(body?.amount, 2, true), note: label(body?.note, 255, false) };
}

async function requireEnabledIncomeType(userId: number, typeId: number, transaction: Transaction) {
  const type = await Directory.findOne({ where: { id: typeId, userId, enabled: true, kind: "income-type" }, transaction });
  if (!type) throw new Error("收入类型不存在或已停用");
}

finance.post("/income", route(async (req, res, userId) => {
  const fields = incomeFields(req.body);
  const row = await withFinanceLock(userId, async transaction => {
    await requireEnabledIncomeType(userId, fields.typeId, transaction);
    return Income.create({ userId, ...fields }, { transaction });
  });
  res.status(201).json(row);
}));

finance.put("/income/:id", route(async (req, res, userId) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("收入编号不正确");
  const fields = incomeFields(req.body);
  const row = await withFinanceLock(userId, async transaction => {
    const entry = await Income.findOne({ where: { id, userId }, transaction });
    if (!entry) return null;
    if (entry.typeId !== fields.typeId) await requireEnabledIncomeType(userId, fields.typeId, transaction);
    return entry.update(fields, { transaction });
  });
  if (!row) return res.status(404).json({ message: "收入记录不存在" });
  res.json(row);
}));

finance.post("/cash/opening", route(async (req, res, userId) => {
  const occurredOn = postedDate(req.body?.occurredOn);
  const amount = numberText(req.body?.amount);
  await withFinanceLock(userId, async transaction => {
    if (await CashMovement.count({ where: { userId, kind: "OPENING" }, transaction })) throw new Error("期初余额已设置");
    const rows = await cashRows(userId, transaction);
    if (rows[0] && occurredOn > rows[0].date) throw new Error("期初日期不能晚于第一笔流水");
    await CashMovement.create({ userId, occurredOn, amount, note: "", kind: "OPENING", depositId: null }, { transaction });
  });
  res.sendStatus(204);
}));

function term(body: Request["body"]) {
  const start = postedDate(body?.start);
  const end = assertDate(body?.end);
  const rate = numberText(body?.rate, 4);
  if (end <= start) throw new Error("到期日须晚于起息日");
  if (Number(rate) > 100) throw new Error("年利率不能超过 100%");
  return { start, end, rate };
}

function sortAssets<T>(items: T[], query: Request["query"], fields: Record<string, (row: T) => number | string>) {
  const { sortBy, sortDirection } = query;
  if (typeof sortBy !== "string" || !Object.hasOwn(fields, sortBy) ||
    (sortDirection !== "asc" && sortDirection !== "desc")) return items;
  const read = fields[sortBy];
  const direction = sortDirection === "asc" ? 1 : -1;
  return items.sort((a, b) => {
    const left = read(a);
    const right = read(b);
    return direction * (left < right ? -1 : left > right ? 1 : 0);
  });
}

async function depositList(userId: number, query: Request["query"]) {
  const { start, end } = period(query);
  const bankId = query.bankId ? Number(query.bankId) : undefined;
  const [rows, banks] = await Promise.all([
    Deposit.findAll({ where: { userId, ...(bankId !== undefined ? { bankId } : {}) }, order: [["start", "DESC"], ["id", "DESC"]] }),
    Directory.findAll({ where: { userId, kind: "bank" } })
  ]);
  const bankNames = new Map(banks.map(bank => [bank.id, bank.name]));
  const items = rows.filter(row => (!end || row.start <= end) && (!start || (row.closedOn ?? today()) >= start)).map(row => ({
    ...row.toJSON(), bank: bankNames.get(row.bankId), estimatedInterest: estimatedInterest(row),
    due: row.status === "ACTIVE" && row.end <= today()
  }));
  const splitParents = new Set((await Deposit.findAll({
    attributes: ["previousId"], where: { userId, status: "WITHDRAWN", previousId: { [Op.in]: items.map(row => row.id) } }
  })).map(row => row.previousId));
  return sortAssets(items.map(row => ({ ...row, hasWithdrawalHistory: splitParents.has(row.id) })), query, {
    principal: row => Number(row.principal), term: row => row.end,
    rate: row => Number(row.rate), interest: row => Number(row.actual ?? row.estimatedInterest)
  });
}

finance.get("/deposits", route(async (req, res, userId) => res.json(await depositList(userId, req.query))));
function createDeposit(fromCash: boolean) {
  return route(async (req, res, userId) => {
    const dates = term(req.body);
    const principal = numberText(req.body?.principal, 2, true);
    const name = label(req.body?.name, 100);
    const bankId = Number(req.body?.bankId);
    const row = await withFinanceLock(userId, async transaction => {
      const bank = await Directory.findOne({ where: { id: bankId, userId, kind: "bank", enabled: true }, transaction });
      if (!bank) throw new Error("银行不存在或已停用");
      if (fromCash) {
        const rows = await cashRows(userId, transaction);
        if (rows.reduce((sum, entry) => sum + entry.amount, 0) < cents(principal)) throw new Error("活期余额不足");
      }
      const deposit = await Deposit.create({ userId, bankId, name, principal, ...dates, status: "ACTIVE",
        actual: null, closedOn: null, previousId: null }, { transaction });
      if (fromCash) {
        await CashMovement.create({ userId, kind: "DEPOSIT", occurredOn: dates.start, amount: money(-cents(principal)),
          note: `${bank.name} · ${name}`, depositId: deposit.id }, { transaction });
      }
      return deposit;
    });
    res.status(201).json(row);
  });
}

finance.post("/deposits", createDeposit(true));
finance.post("/deposits/existing", createDeposit(false));

finance.put("/deposits/:id", route(async (req, res, userId) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("存款编号不正确");
  const name = label(req.body?.name, 100);
  const bankId = Number(req.body?.bankId);
  const principal = numberText(req.body?.principal, 2, true);
  const dates = term(req.body);
  const row = await withFinanceLock(userId, async transaction => {
    const entry = await Deposit.findOne({ where: { id, userId }, transaction });
    if (!entry || entry.status !== "ACTIVE") throw new Error("只能编辑未结清的存款");
    const principalChanged = cents(principal) !== cents(entry.principal);
    const startChanged = dates.start !== entry.start;
    const termsChanged = principalChanged || startChanged || dates.end !== entry.end || Number(dates.rate) !== Number(entry.rate);
    if (entry.previousId !== null && (principalChanged || startChanged)) {
      throw new Error("转存记录的本金和起息日不能修改");
    }
    if (termsChanged && await Deposit.count({ where: { userId, previousId: id, status: "WITHDRAWN" }, transaction })) {
      throw new Error("已有部分支取记录，不能修改本金、日期或利率");
    }
    const bank = await Directory.findOne({
      where: { id: bankId, userId, kind: "bank", ...(bankId === entry.bankId ? {} : { enabled: true }) }, transaction
    });
    if (!bank) throw new Error("银行不存在或已停用");
    const movement = await CashMovement.findOne({ where: { userId, depositId: id, kind: "DEPOSIT" }, transaction });
    if (movement) {
      const debit = principalChanged ? cents(principal) : -cents(movement.amount);
      const increase = debit + cents(movement.amount);
      if (increase > 0) {
        const rows = await cashRows(userId, transaction);
        if (rows.reduce((sum, item) => sum + item.amount, 0) < increase) throw new Error("活期余额不足");
      }
      await movement.update({ occurredOn: dates.start, amount: money(-debit), note: `${bank.name} · ${name}` }, { transaction });
    }
    return entry.update({ name, bankId, principal, ...dates }, { transaction });
  });
  res.json(row);
}));

finance.post("/deposits/:id/:action", route(async (req, res, userId) => {
  const action = req.params.action;
  if (action !== "withdraw" && action !== "settle" && action !== "renew") throw new Error("存款操作不正确");
  const actual = numberText(req.body?.actual);
  const withdrawal = action === "withdraw" && req.body?.withdrawalPrincipal != null
    ? cents(numberText(req.body.withdrawalPrincipal, 2, true)) : undefined;
  const expectedPrincipal = action === "withdraw" && req.body?.expectedPrincipal != null
    ? cents(numberText(req.body.expectedPrincipal, 2, true)) : undefined;
  const dates = action === "renew" ? term(req.body) : undefined;
  const closedOn = dates?.start ?? postedDate(req.body?.closedOn);
  await withFinanceLock(userId, async transaction => {
    const row = await Deposit.findOne({ where: { id: Number(req.params.id), userId }, transaction });
    if (!row || row.status !== "ACTIVE") throw new Error("存款不存在或已结清");
    if (closedOn < row.start || (action === "withdraw" ? closedOn >= row.end : closedOn < row.end)) {
      throw new Error("结清日期与存款期限不符");
    }
    const principal = cents(row.principal);
    if (expectedPrincipal !== undefined && expectedPrincipal !== principal) {
      throw new Error("剩余本金已变化，请刷新后重新支取");
    }
    if (withdrawal !== undefined && withdrawal > principal) throw new Error("支取本金不能超过剩余本金");
    const actualCents = cents(actual);
    const bank = await Directory.findOne({ where: { id: row.bankId, userId, kind: "bank" }, transaction });
    const note = [bank?.name, row.name].filter(Boolean).join(" · ");
    if (withdrawal !== undefined && withdrawal < principal) {
      const withdrawn = await Deposit.create({
        userId, bankId: row.bankId, name: row.name, principal: money(withdrawal),
        start: row.start, end: row.end, rate: row.rate, status: "WITHDRAWN",
        actual, closedOn, previousId: row.id
      }, { transaction });
      await row.update({ principal: money(principal - withdrawal) }, { transaction });
      await CashMovement.create({ userId, kind: "PAYOUT", occurredOn: closedOn,
        amount: money(withdrawal + actualCents), note: `部分支取 · ${note}`, depositId: withdrawn.id }, { transaction });
      return;
    }
    let payout = principal + actualCents;
    if (dates) {
      const includeInterest = req.body?.includeInterest === true;
      await Deposit.create({ userId, bankId: row.bankId, name: row.name, principal: money(principal + (includeInterest ? actualCents : 0)),
        ...dates, status: "ACTIVE", actual: null, closedOn: null, previousId: row.id }, { transaction });
      payout = includeInterest ? 0 : actualCents;
    }
    await row.update({ status: dates ? "RENEWED" : action === "withdraw" ? "WITHDRAWN" : "SETTLED", closedOn, actual }, { transaction });
    if (payout) await CashMovement.create({ userId, kind: dates ? "RENEW_INTEREST" : "PAYOUT", occurredOn: closedOn,
      amount: money(payout), note, depositId: row.id }, { transaction });
  });
  res.sendStatus(204);
}));

function investmentKind(value: unknown) {
  if (value !== "fund" && value !== "stock") throw new Error("持仓类型不正确");
  return value;
}

async function holdings(userId: number, kind: "fund" | "stock", query: Request["query"]) {
  const { start, end } = period(query);
  const rows = await Holding.findAll({ where: { userId, kind }, order: [["pricedOn", "DESC"], ["id", "DESC"]] });
  const items = rows.filter(row => (!start || row.pricedOn >= start) && (!end || row.pricedOn <= end)).map(row => {
    const value = Math.round(Number(row.price) * Number(row.quantity) * 100);
    return { ...row.toJSON(), value: money(value), profit: money(value - cents(row.cost)) };
  });
  return sortAssets(items, query, {
    cost: row => Number(row.cost), value: row => Number(row.value), profit: row => Number(row.profit)
  });
}

finance.get("/holdings/:kind", route(async (req, res, userId) =>
  res.json(await holdings(userId, investmentKind(req.params.kind), req.query))));

finance.get("/asset-total/:kind", route(async (req, res, userId) => {
  if (req.params.kind === "deposit") {
    const principal = await Deposit.sum("principal", { where: { userId, status: "ACTIVE" } });
    return res.json({ total: money(cents(String(principal ?? 0))) });
  }
  const rows = await holdings(userId, investmentKind(req.params.kind), {});
  return res.json({ total: money(rows.reduce((sum, row) => sum + cents(row.value), 0)) });
}));

finance.post("/holdings/:kind", route(async (req, res, userId) => {
  const kind = investmentKind(req.params.kind);
  const data = holdingData(req.body, kind);
  res.status(201).json(await withFinanceLock(userId, transaction => Holding.create({ userId, kind, ...data }, { transaction })));
}));
finance.put("/holdings/:kind/:id", route(async (req, res, userId) => {
  const kind = investmentKind(req.params.kind);
  const data = holdingData(req.body, kind);
  const row = await withFinanceLock(userId, async transaction => {
    const entry = await Holding.findOne({ where: { userId, kind, id: Number(req.params.id) }, transaction });
    if (!entry) throw new Error("持仓不存在");
    if (data.pricedOn < entry.pricedOn) throw new Error("估值日期不能早于当前估值日期");
    await HoldingSnapshot.create({
      userId, holdingId: entry.id, quantity: entry.quantity, cost: entry.cost, price: entry.price, pricedOn: entry.pricedOn
    }, { transaction });
    return entry.update(data, { transaction });
  });
  res.json(row);
}));

function holdingData(body: Request["body"], kind: "fund" | "stock") {
  const quantity = numberText(body?.quantity, 4, true);
  const price = numberText(body?.price, 4);
  if (kind === "stock" && !Number.isInteger(Number(quantity))) throw new Error("股数必须为整数");
  if (!Number.isSafeInteger(Math.round(Number(quantity) * Number(price) * 100))) throw new Error("持仓市值过大");
  return { name: label(body?.name, 100), code: label(body?.code, 50), quantity, price,
    cost: numberText(body?.cost), pricedOn: postedDate(body?.pricedOn) };
}

async function workbook(res: Response, name: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("明细");
  sheet.addRow(headers);
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach(column => { column.width = 20; });
  sheet.addRows(rows);
  const buffer = await book.xlsx.writeBuffer();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.xlsx"`);
  res.send(Buffer.from(buffer));
}

finance.get("/exports/:kind", route(async (req, res, userId) => {
  const kind = req.params.kind;
  if (kind === "cash") {
    const { items } = await cashStatement(userId, req.query);
    return workbook(res, "cash", ["日期", "类别", "备注", "变动金额", "变动后余额"],
      items.map(row => [row.date, row.label, row.note, Number(row.amount), Number(row.balance)]));
  }
  if (kind === "deposit") {
    const items = await depositList(userId, req.query);
    const status = { ACTIVE: "在存", WITHDRAWN: "提前支取", SETTLED: "已结清", RENEWED: "已转存" };
    return workbook(res, kind, ["银行", "名称", "本金", "起息日", "到期日", "年利率(%)", "预计利息", "实收利息", "状态", "结清日"],
      items.map(row => [row.bank, row.name, Number(row.principal), row.start, row.end, Number(row.rate),
        Number(row.estimatedInterest), row.actual == null ? null : Number(row.actual), row.due ? "到期待处理" : status[row.status], row.closedOn]));
  }
  const investment = investmentKind(kind);
  const items = await holdings(userId, investment, req.query);
  return workbook(res, investment, ["名称", "代码", investment === "fund" ? "份额" : "股数", "成本", "净值或价格", "估值日期", "市值", "浮动盈亏"],
    items.map(row => [row.name, row.code, Number(row.quantity), Number(row.cost), Number(row.price), row.pricedOn,
      Number(row.value), Number(row.profit)]));
}));
