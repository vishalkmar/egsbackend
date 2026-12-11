const { DataTypes } = require("sequelize");

// Additive and idempotent: legacy auto-enabled addresses start unverified/off.
// Once an address is verified, subsequent starts preserve the admin's choices.
module.exports = async function migrateAdminEmailOptIn(sequelize) {
  const query = sequelize.getQueryInterface();
  const columns = await query.describeTable("admin_security");
  if (!columns.mfa_email_verified) {
    try {
      await query.addColumn("admin_security", "mfa_email_verified", {
        type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false,
      });
    } catch (error) {
      // Another server instance may have completed the same additive migration.
      const current = await query.describeTable("admin_security");
      if (!current.mfa_email_verified) throw error;
    }
  }
};
