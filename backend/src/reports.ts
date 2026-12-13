import { Router, type Request, type Response, type NextFunction } from "express";
import dayjs from "dayjs";
import { Op } from "sequelize";
import { sequelize } from "./db.js";
import { Deposit, Directory, Holding, HoldingSnapshot, Income } from "./finance-models.js";
import { BillEntry, BillType, User } from "./models.js";
import { assertDate } from "./utils.js";

export const reports = Router();
const cents = (value: string | null) => Math.round(Number(value) * 100);
const dateFormat = "YYYY-MM-DD";
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
const growth = (current: number, previous: number) => previous === 0 ? null :
  Math.round((current - previous) / previous * 10000) / 100;

function reportRoute(handler: (req: Request, res: Response, user: User) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const { user } = req as Request & { user: { id: number } };
    void User.findByPk(user.id).then(account => {
      if (!account || account.status !== "ENABLED") return res.sendStatus(403);
      return handler(req, res, account);
    }).catch(next);
  };
}

reports.get("/users", reportRoute(async (_req, res, user) => {
  if (user.role !== "SUPER_ADMIN") return res.sendStatus(403);
  res.json(await User.findAll({ attributes: ["id", "username"], order: [["id", "ASC"]] }));
}));

function periods(query: Request["query"]) {
  const unit = query.unit;
  if (unit !== "month" && unit !== "year") throw new Error("请选择按年或按月");
  const pattern = unit === "month" ? /^\d{4}-\d{2}$/ : /^\d{4}$/;
  function parse(value: unknown) {
    if (typeof value !== "string" || !pattern.test(value)) throw new Error("请输入有效的年月范围");
    return dayjs(assertDate(value + (unit === "month" ? "-01" : "-01-01")));
  }
  const start = parse(query.start);
  const end = parse(query.end);
  const now = today();
  if (start.isAfter(end) || end.format(dateFormat) > now) throw new Error("结束年月须在开始年月与当前年月之间");
  const count = end.diff(start, unit) + 1;
  if (count > (unit === "month" ? 120 : 50)) throw new Error("最多查询 120 个月或 50 年");
  const format = unit === "month" ? "YYYY-MM" : "YYYY";
  return Array.from({ length: count + 1 }, (_, index) => {
    const date = start.add(index - 1, unit);
    const periodEnd = date.endOf(unit).format(dateFormat);
    return { key: date.format(format), start: date.format(dateFormat), end: periodEnd > now ? now : periodEnd };
  });
}

function reportUsers(selected: unknown, user: User) {
  if (selected !== undefined && (typeof selected !== "string" || !/^\d+(,\d+)*$/.test(selected))) {
    throw new Error("用户筛选不正确");
  }
  const requested = selected ? [...new Set(selected.split(",").map(Number))] : [user.id];
  if (requested.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("用户筛选不正确");
  return user.role !== "SUPER_ADMIN" && requested.some(id => id !== user.id) ? null : { [Op.in]: requested };
}

function reportKind(kind: unknown) {
  if (kind !== "expense" && kind !== "income" && kind !== "assets") throw new Error("报表类型不正确");
  return kind;
}

reports.get("/:kind", reportRoute(async (req, res, user) => {
  const kind = reportKind(req.params.kind);
  const userId = reportUsers(req.query.users, user);
  if (!userId) return res.sendStatus(403);
  const buckets = periods(req.query);
  const last = buckets[buckets.length - 1].end;
  if (kind === "assets") {
    const rows = await assetPeriods(userId, buckets, last);
    return res.json(rows);
  }
  const rows = await cashReportRows(kind, userId, buckets[1].start, last);
  const size = req.query.unit === "month" ? 7 : 4;
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = row.occurredOn.slice(0, size);
    totals.set(key, (totals.get(key) ?? 0) + cents(row.amount));
  }
  return res.json(buckets.slice(1).map(bucket => ({ period: bucket.key, amount: (totals.get(bucket.key) ?? 0) / 100 })));
}));

type UserScope = { [Op.in]: number[] };
type AssetMetric = "balance" | "principal" | "interest";
type AssetAmounts = Record<AssetMetric, number>;
type Breakdown = Map<number, Map<string, AssetAmounts>>;
type Bucket = ReturnType<typeof periods>[number];
const assetAmounts = (): AssetAmounts => ({ balance: 0, principal: 0, interest: 0 });

async function cashReportRows(kind: "income" | "expense", userId: UserScope, start: string, end: string) {
  const where = { userId, occurredOn: { [Op.between]: [start, end] } };
  if (kind === "income") {
    const rows = await Income.findAll({ attributes: ["userId", "occurredOn", "amount", "typeId"], where });
    return rows.map(row => ({ userId: row.userId, occurredOn: row.occurredOn, amount: row.amount, typeId: row.typeId }));
  }
  const rows = await BillEntry.findAll({ attributes: ["userId", "occurredOn", "amount", "billTypeId"], where });
  return rows.map(row => ({ userId: row.userId, occurredOn: row.occurredOn, amount: row.amount, typeId: row.billTypeId }));
}

async function assetBuckets(userId: UserScope, buckets: Bucket[], last: string) {
  return sequelize.transaction(async transaction => {
    const [deposits, holdings, snapshots] = await Promise.all([
      Deposit.findAll({ where: { userId, start: { [Op.lte]: last } }, transaction }),
      Holding.findAll({ where: { userId }, transaction }),
      HoldingSnapshot.findAll({ where: { userId, pricedOn: { [Op.lte]: last } }, transaction,
        order: [["pricedOn", "ASC"], ["id", "ASC"]] })
    ]);
    const positions = new Map(holdings.map(row => [row.id, row]));
    const history = snapshots.flatMap(row => {
      const holding = positions.get(row.holdingId);
      return holding ? [{ id: row.holdingId, userId: row.userId, kind: holding.kind, date: row.pricedOn,
        cost: row.cost, quantity: row.quantity, price: row.price }] : [];
    }).concat(holdings.map(row => ({ id: row.id, userId: row.userId, kind: row.kind, date: row.pricedOn,
      cost: row.cost, quantity: row.quantity, price: row.price }))).sort((a, b) => a.date.localeCompare(b.date));
    const latest = new Map<number, typeof history[number]>();
    let historyIndex = 0;
    return buckets.map(bucket => {
      const breakdown: Breakdown = new Map();
      function category(id: number, name: string) {
        let types = breakdown.get(id);
        if (!types) breakdown.set(id, types = new Map());
        let amounts = types.get(name);
        if (!amounts) types.set(name, amounts = assetAmounts());
        return amounts;
      }
      for (const deposit of deposits) {
        if (deposit.start <= bucket.end && (!deposit.closedOn || deposit.closedOn > bucket.end)) {
          const amounts = category(deposit.userId, "定期存款");
          amounts.principal += cents(deposit.principal);
          amounts.balance += cents(deposit.principal);
        }
        if (deposit.closedOn && deposit.closedOn >= bucket.start && deposit.closedOn <= bucket.end) {
          category(deposit.userId, "定期存款").interest += cents(deposit.actual);
        }
      }
      while (historyIndex < history.length && history[historyIndex].date <= bucket.end) {
        const row = history[historyIndex++];
        latest.set(row.id, row);
      }
      for (const row of latest.values()) {
        const amounts = category(row.userId, row.kind === "fund" ? "基金" : "股票");
        amounts.principal += cents(row.cost);
        amounts.balance += Math.round(Number(row.quantity) * Number(row.price) * 100);
      }
      return breakdown;
    });
  });
}

async function assetPeriods(userId: UserScope, buckets: Bucket[], last: string) {
  const results = await assetBuckets(userId, buckets, last);
  let previous = assetAmounts();
  return results.map((breakdown, index) => {
    const total = assetAmounts();
    for (const types of breakdown.values()) {
      for (const amounts of types.values()) {
        total.balance += amounts.balance;
        total.principal += amounts.principal;
        total.interest += amounts.interest;
      }
    }
    const result = { period: buckets[index].key, asOf: buckets[index].end, balance: total.balance / 100,
      principal: total.principal / 100, interest: total.interest / 100,
      principalGrowth: growth(total.principal, previous.principal), interestGrowth: growth(total.interest, previous.interest) };
    previous = total;
    return result;
  }).slice(1);
}

reports.get("/:kind/breakdown", reportRoute(async (req, res, user) => {
  const kind = reportKind(req.params.kind);
  const userId = reportUsers(req.query.users, user);
  if (!userId) return res.sendStatus(403);
  const [, bucket] = periods({ unit: req.query.unit, start: req.query.period, end: req.query.period });
  const metric = req.query.metric ?? "balance";
  if (metric !== "balance" && metric !== "principal" && metric !== "interest") throw new Error("金额指标不正确");
  const amounts = new Map<number, Map<string, number>>();
  if (kind === "assets") {
    const [breakdown] = await assetBuckets(userId, [bucket], bucket.end);
    for (const [id, types] of breakdown) {
      amounts.set(id, new Map([...types].map(([name, values]) => [name, values[metric]])));
    }
  } else {
    const [rows, types] = await Promise.all([
      cashReportRows(kind, userId, bucket.start, bucket.end),
      kind === "income" ? Directory.findAll({ attributes: ["id", "name"], where: { userId, kind: "income-type" } }) :
        BillType.findAll({ attributes: ["id", "name"], where: { userId } })
    ]);
    const names = new Map(types.map(type => [type.id, type.name]));
    for (const row of rows) {
      const name = names.get(row.typeId) ?? "未分类";
      let categories = amounts.get(row.userId);
      if (!categories) amounts.set(row.userId, categories = new Map());
      categories.set(name, (categories.get(name) ?? 0) + cents(row.amount));
    }
  }
  const accounts = await User.findAll({ attributes: ["id", "username"], where: { id: userId } });
  const subtotal = (values: Iterable<number>) => [...values].reduce((sum, amount) => sum + amount, 0);
  const totals = accounts.map(account => subtotal(amounts.get(account.id)?.values() ?? []));
  const total = subtotal(totals);
  const share = (amount: number, base: number) => base ? Math.round(amount / base * 10000) / 100 : null;
  res.json({ total: total / 100, users: accounts.map((account, index) => ({
    id: account.id, name: account.username, amount: totals[index] / 100, share: share(totals[index], total),
    categories: [...(amounts.get(account.id) ?? [])].filter(([, amount]) => amount !== 0)
      .sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({
        name, amount: amount / 100, share: share(amount, totals[index])
      }))
  })).sort((a, b) => b.amount - a.amount || a.id - b.id) });
}));
