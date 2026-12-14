import { DataTypes as D, type Model } from "sequelize";
import { sequelize } from "./db.js";

type Owned = { id: number; userId: number };
type Row<T> = Model<Owned & T, Partial<Owned> & T> & Owned & T;
const ownerId = () => ({ type: D.INTEGER.UNSIGNED, allowNull: false });
const primaryId = () => ({ type: D.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true });
const text = (length: number) => ({ type: D.STRING(length), allowNull: false });
const decimal = (scale = 2) => ({ type: D.DECIMAL(16, scale), allowNull: false });
const date = () => ({ type: D.DATEONLY, allowNull: false });

export const Directory = sequelize.define<Row<{
  kind: "bank" | "income-type"; name: string; sortOrder: number; enabled: boolean; isDefault: boolean;
}>>("FinanceDirectory", {
  id: primaryId(), userId: ownerId(), kind: D.ENUM("bank", "income-type"), name: text(50),
  sortOrder: D.INTEGER, enabled: D.BOOLEAN, isDefault: D.BOOLEAN
}, { tableName: "finance_directories", indexes: [{ unique: true, fields: ["userId", "kind", "name"] }] });

export const Income = sequelize.define<Row<{
  typeId: number; occurredOn: string; amount: string; note: string;
}>>("Income", {
  id: primaryId(), userId: ownerId(), typeId: ownerId(), occurredOn: date(), amount: decimal(), note: text(255)
}, { tableName: "income_entries", indexes: [{ fields: ["userId", "occurredOn"] }] });

export const Deposit = sequelize.define<Row<{
  bankId: number; name: string; principal: string; start: string; end: string; rate: string;
  closedOn: string | null; actual: string | null; status: "ACTIVE" | "WITHDRAWN" | "SETTLED" | "RENEWED";
  previousId: number | null;
}>>("Deposit", {
  id: primaryId(), userId: ownerId(), bankId: ownerId(), name: text(100), principal: decimal(), start: date(), end: date(),
  rate: decimal(4), closedOn: D.DATEONLY, actual: D.DECIMAL(16, 2),
  status: D.ENUM("ACTIVE", "WITHDRAWN", "SETTLED", "RENEWED"), previousId: D.INTEGER.UNSIGNED
}, { tableName: "finance_deposits", indexes: [{ fields: ["userId", "start"] }] });

export const CashMovement = sequelize.define<Row<{
  kind: "OPENING" | "DEPOSIT" | "PAYOUT" | "RENEW_INTEREST";
  occurredOn: string; amount: string; note: string; depositId: number | null;
}>>("CashMovement", {
  id: primaryId(), userId: ownerId(), kind: D.ENUM("OPENING", "DEPOSIT", "PAYOUT", "RENEW_INTEREST"),
  occurredOn: date(), amount: decimal(), note: text(255), depositId: D.INTEGER.UNSIGNED
}, { tableName: "cash_movements", indexes: [{ fields: ["userId", "occurredOn"] }] });

type TransferFields = {
  senderId: number; recipientId: number; senderName: string; recipientName: string;
  occurredOn: string; amount: string; note: string; requestId: string;
};
export const CashTransfer = sequelize.define<Model<TransferFields & { id: number }, TransferFields> & TransferFields & { id: number }>("CashTransfer", {
  id: primaryId(), senderId: ownerId(), recipientId: ownerId(),
  senderName: text(50), recipientName: text(50), occurredOn: date(), amount: decimal(),
  note: text(255), requestId: text(32)
}, { tableName: "finance_cash_transfers", indexes: [
  { unique: true, fields: ["senderId", "requestId"] },
  { fields: ["recipientId", "occurredOn"] }
] });

export const Holding = sequelize.define<Row<{
  kind: "fund" | "stock"; name: string; code: string; quantity: string;
  cost: string; price: string; pricedOn: string;
}>>("Holding", {
  id: primaryId(), userId: ownerId(), kind: D.ENUM("fund", "stock"), name: text(100), code: text(50),
  quantity: decimal(4), cost: decimal(), price: decimal(4), pricedOn: date()
}, { tableName: "investment_holdings", indexes: [{ fields: ["userId", "kind", "pricedOn"] }] });

export const HoldingSnapshot = sequelize.define<Row<{
  holdingId: number; quantity: string; cost: string; price: string; pricedOn: string;
}>>("HoldingSnapshot", {
  id: primaryId(), userId: ownerId(), holdingId: ownerId(),
  quantity: decimal(4), cost: decimal(), price: decimal(4), pricedOn: date()
}, { tableName: "investment_holding_snapshots", indexes: [{ fields: ["userId", "holdingId", "pricedOn"] }] });
