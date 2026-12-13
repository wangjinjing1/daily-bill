import { Router, type Request, type Response, type NextFunction } from "express";
import dayjs from "dayjs";
import { Op } from "sequelize";
import { sequelize } from "./db.js";
import { Deposit, Holding, HoldingSnapshot, Income } from "./finance-models.js";
import { BillEntry, User } from "./models.js";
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

reports.get("/:kind", reportRoute(async (req, res, user) => {
  const kind = req.params.kind;
  if (kind !== "expense" && kind !== "income" && kind !== "assets") throw new Error("报表类型不正确");
  const selected = req.query.users;
  if (selected !== undefined && (typeof selected !== "string" || !/^\d+(,\d+)*$/.test(selected))) {
    throw new Error("用户筛选不正确");
  }
  const requested = selected ? [...new Set(selected.split(",").map(Number))] : [user.id];
  if (user.role !== "SUPER_ADMIN" && requested.some(id => id !== user.id)) return res.sendStatus(403);
  if (requested.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("用户筛选不正确");
  const userId = { [Op.in]: requested };
  const buckets = periods(req.query);
  const last = buckets[buckets.length - 1].end;
  if (kind === "assets") {
    const rows = await assetPeriods(userId, buckets, last);
    return res.json(rows);
  }
  const where = { userId, occurredOn: { [Op.between]: [buckets[1].start, last] } };
  const rows = kind === "income"
    ? await Income.findAll({ attributes: ["occurredOn", "amount"], where })
    : await BillEntry.findAll({ attributes: ["occurredOn", "amount"], where });
  const size = req.query.unit === "month" ? 7 : 4;
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = row.occurredOn.slice(0, size);
    totals.set(key, (totals.get(key) ?? 0) + cents(row.amount));
  }
  return res.json(buckets.slice(1).map(bucket => ({ period: bucket.key, amount: (totals.get(bucket.key) ?? 0) / 100 })));
}));

async function assetPeriods(userId: { [Op.in]: number[] }, buckets: ReturnType<typeof periods>, last: string) {
  return sequelize.transaction(async transaction => {
    const [deposits, holdings, snapshots] = await Promise.all([
      Deposit.findAll({ where: { userId, start: { [Op.lte]: last } }, transaction }),
      Holding.findAll({ where: { userId }, transaction }),
      HoldingSnapshot.findAll({ where: { userId, pricedOn: { [Op.lte]: last } }, transaction,
        order: [["pricedOn", "ASC"], ["id", "ASC"]] })
    ]);
    const history = snapshots.map(row => ({
      id: row.holdingId, date: row.pricedOn, cost: row.cost, quantity: row.quantity, price: row.price
    })).concat(holdings.map(row => ({
      id: row.id, date: row.pricedOn, cost: row.cost, quantity: row.quantity, price: row.price
    }))).sort((a, b) => a.date.localeCompare(b.date));
    const latest = new Map<number, typeof history[number]>();
    let historyIndex = 0;
    let previous = { principal: 0, interest: 0 };
    return buckets.map(bucket => {
      let principal = 0;
      let balance = 0;
      let interest = 0;
      for (const deposit of deposits) {
        if (deposit.start <= bucket.end && (!deposit.closedOn || deposit.closedOn > bucket.end)) {
          principal += cents(deposit.principal);
          balance += cents(deposit.principal);
        }
        if (deposit.closedOn && deposit.closedOn >= bucket.start && deposit.closedOn <= bucket.end) {
          interest += cents(deposit.actual);
        }
      }
      while (historyIndex < history.length && history[historyIndex].date <= bucket.end) {
        const row = history[historyIndex++];
        latest.set(row.id, row);
      }
      for (const row of latest.values()) {
        principal += cents(row.cost);
        balance += Math.round(Number(row.quantity) * Number(row.price) * 100);
      }
      const result = { period: bucket.key, asOf: bucket.end, balance: balance / 100, principal: principal / 100,
        interest: interest / 100, principalGrowth: growth(principal, previous.principal),
        interestGrowth: growth(interest, previous.interest) };
      previous = { principal, interest };
      return result;
    }).slice(1);
  });
}
