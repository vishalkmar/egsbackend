const { Sequelize } = require("sequelize");

const dialect = process.env.DB_DIALECT || "mysql";
const defaultPort = dialect === "mysql" ? 3306 : 5432;

const sequelize = new Sequelize(
  process.env.DATABASE_NAME || "iccictor_egs",
  process.env.DATABASE_USER || "iccictor_egs",
  process.env.DATABASE_PASSWORD || "",
  {
    host: process.env.DATABASE_HOST || "127.0.0.1",
    port: Number(process.env.DATABASE_PORT || defaultPort),
    dialect,
    logging: false,
    define: {
      underscored: true,
      freezeTableName: false,
    },
    pool: {
      max: 10,
      min: 0,
      acquire: 30000,
      idle: 10000,
    },
  }
);

const connectDB = async () => {
  await sequelize.authenticate();
  console.log(`${dialect.toUpperCase()} connected`);

  const { initModels, AuthSession, AdminSecurity, AuthOtp } = require("../models");
  initModels();

  // Security tables (sessions, admin MFA, admin codes): created if missing.
  // CREATE TABLE IF NOT EXISTS only, existing tables are never altered.
  for (const Model of [AuthSession, AdminSecurity, AuthOtp]) {
    await Model.sync();
  }

  await require("../migrations/20261211-admin-email-opt-in")(sequelize);

  // Business tables are never synced/altered/dropped from code (DB_SYNC force/alter removed:
  // they would rewrite or wipe production tables). Use reviewed migrations instead.
  console.log("Security migration complete; business tables untouched.");
};

module.exports = connectDB;
module.exports.sequelize = sequelize;
