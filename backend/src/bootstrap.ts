import { DataTypes } from "sequelize";
import { hashPassword } from "./auth.js";
import { sequelize } from "./db.js";
import { BillType, User } from "./models.js";
import { CashMovement, Deposit, Holding, Income } from "./finance-models.js";

export async function migrateFinanceTables() {
  const query = sequelize.getQueryInterface();
  const legacy = "deposits";
  const target = Deposit.tableName;
  const tables = await query.showAllTables();
  const schemas = [
    [Income.tableName, Object.keys(Income.getAttributes())],
    [target, Object.keys(Deposit.getAttributes())],
    [CashMovement.tableName, Object.keys(CashMovement.getAttributes())],
    [Holding.tableName, Object.keys(Holding.getAttributes())]
  ] as const;
  for (const [table, fields] of schemas) {
    if (!tables.includes(table)) continue;
    const columns = await query.describeTable(table);
    const missing = fields.filter(field => !Object.hasOwn(columns, field));
    if (!missing.length) continue;
    const backup = `${table}_incomplete`;
    const hasRows = await sequelize.query(`SELECT 1 FROM \`${table}\` LIMIT 1`);
    if (hasRows[0].length || tables.includes(backup)) {
      throw new Error(`Cannot automatically repair ${table}: missing columns ${missing.join(", ")}`);
    }
    await query.renameTable(table, backup);
    tables.splice(tables.indexOf(table), 1);
  }
  if (!tables.includes(legacy) || tables.includes(target)) return;

  const columns = await query.describeTable(legacy);
  const matches = Object.values(Deposit.getAttributes()).every(attribute =>
    Object.hasOwn(columns, attribute.field!));
  if (!matches) return;

  // The old index identifies a table successfully initialized by this app.
  const indexes = await query.showIndex(legacy, {}) as unknown as { name: string }[];
  if (indexes.some(index => index.name === "deposits_user_id_start")) {
    await query.renameTable(legacy, target);
  }
}

export async function ensureUserExportConfigColumns() {
  const queryInterface = sequelize.getQueryInterface();
  const table = await queryInterface.describeTable("users");

  if (!("exportStartDate" in table)) {
    await queryInterface.addColumn("users", "exportStartDate", {
      type: DataTypes.DATEONLY,
      allowNull: true
    });
  }

  if (!("exportEndDate" in table)) {
    await queryInterface.addColumn("users", "exportEndDate", {
      type: DataTypes.DATEONLY,
      allowNull: true
    });
  }

  if (!("exportCycleDay" in table)) {
    await queryInterface.addColumn("users", "exportCycleDay", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true
    });
  }
}

export async function ensureSuperAdmin(username: string, password: string) {
  const existing = await User.findOne({ where: { username } });
  const passwordHash = await hashPassword(password);

  if (!existing) {
    const user = await User.create({
      username,
      passwordHash,
      role: "SUPER_ADMIN",
      status: "ENABLED"
    });

    await BillType.bulkCreate([
      { userId: user.id, name: "饮食", sortOrder: 1, enabled: true },
      { userId: user.id, name: "交通", sortOrder: 2, enabled: true },
      { userId: user.id, name: "日用", sortOrder: 3, enabled: true }
    ]);
    return;
  }

  await existing.update({
    passwordHash,
    role: "SUPER_ADMIN",
    status: "ENABLED"
  });
}
