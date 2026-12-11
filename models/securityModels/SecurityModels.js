const { DataTypes } = require("sequelize");
const { sequelize } = require("../../config/db");

/**
 * Login sessions (users + admin).
 * Only a SHA-256 hash of the refresh token is stored. Refresh tokens rotate on
 * every use; re-use of an old token revokes the whole family (theft detection).
 */
const AuthSession = sequelize.define(
  "AuthSession",
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    subjectType: { type: DataTypes.ENUM("user", "admin"), allowNull: false },
    subjectId: { type: DataTypes.STRING(120), allowNull: false },
    familyId: { type: DataTypes.UUID, allowNull: false },
    refreshHash: { type: DataTypes.STRING(64), allowNull: false },
    previousHash: { type: DataTypes.STRING(64), allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    revokedAt: { type: DataTypes.DATE, allowNull: true },
    revokeReason: { type: DataTypes.STRING(60), allowNull: true },
    lastUsedAt: { type: DataTypes.DATE, allowNull: true },
    userAgent: { type: DataTypes.STRING(255), allowNull: true },
    ipHash: { type: DataTypes.STRING(64), allowNull: true },
  },
  {
    tableName: "auth_sessions",
    timestamps: true,
    indexes: [
      { fields: ["subject_type", "subject_id"] },
      { unique: true, fields: ["refresh_hash"] },
      { fields: ["previous_hash"] },
      { fields: ["family_id"] },
    ],
  }
);

/** Admin MFA settings (one row per admin email) */
const AdminSecurity = sequelize.define(
  "AdminSecurity",
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    adminEmail: { type: DataTypes.STRING(120), allowNull: false, unique: true },
    mfaEmail: { type: DataTypes.STRING(120), allowNull: false },
    mfaEmailVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    emailOtpEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    totpEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    totpSecretEnc: { type: DataTypes.TEXT, allowNull: true },
    totpPendingEnc: { type: DataTypes.TEXT, allowNull: true },
    totpLastStep: { type: DataTypes.BIGINT, allowNull: false, defaultValue: -1 },
    failedLogins: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lockedUntil: { type: DataTypes.DATE, allowNull: true },
  },
  { tableName: "admin_security", timestamps: true }
);

/** One-time email codes for admin login + sensitive security actions */
const AuthOtp = sequelize.define(
  "AuthOtp",
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    subject: { type: DataTypes.STRING(120), allowNull: false },
    purpose: { type: DataTypes.STRING(40), allowNull: false },
    codeHash: { type: DataTypes.STRING(64), allowNull: false },
    sentTo: { type: DataTypes.STRING(120), allowNull: false },
    meta: { type: DataTypes.JSON, allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    usedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: "auth_otps",
    timestamps: true,
    indexes: [{ fields: ["subject", "purpose"] }],
  }
);

module.exports = { AuthSession, AdminSecurity, AuthOtp };
