/**
 * One-time email codes for admin login and sensitive security actions.
 * Stored as HMAC (never plain), 10 min expiry, max 5 attempts, single use,
 * one active code per (subject, purpose).
 */
const crypto = require("crypto");
const { Op } = require("sequelize");
const { AuthOtp } = require("../models");
const { hashCode, randomDigits, safeEqual } = require("./crypto");
const { sendCodeEmail } = require("../utils/mailer");

const TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_GAP_MS = 30 * 1000;

const PURPOSE_TEXT = {
  admin_login: "admin login",
  change_mfa_email: "changing the login code email",
  verify_mfa_email: "confirming the new login code email",
  toggle_email_otp: "turning email codes on/off",
  totp_setup: "setting up the authenticator app",
  totp_disable: "turning off the authenticator app",
  delete_account: "deleting your EGS account",
};

const PURPOSE_WARNING = {
  delete_account: "If you did not ask to delete your account, ignore this email; your account stays active.",
};

/** Creates + emails a new code. Returns the record (without the code). */
async function issueCode({ subject, purpose, sentTo, meta = null }) {
  const last = await AuthOtp.findOne({ where: { subject, purpose, usedAt: null }, order: [["createdAt", "DESC"]] });
  if (last && Date.now() - last.createdAt.getTime() < RESEND_GAP_MS && last.sentTo === sentTo && (last.meta?.sessionId || null) === (meta?.sessionId || null)) {
    return last; // too soon: silently keep the current code
  }
  await AuthOtp.update({ usedAt: new Date() }, { where: { subject, purpose, usedAt: null } });

  const id = crypto.randomUUID();
  const code = randomDigits(6);
  const row = await AuthOtp.create({
    id,
    subject,
    purpose,
    sentTo,
    meta,
    codeHash: hashCode(id, code),
    expiresAt: new Date(Date.now() + TTL_MS),
  });
  try {
    await sendCodeEmail({ to: sentTo, code, purposeText: PURPOSE_TEXT[purpose] || "verification", warning: PURPOSE_WARNING[purpose] });
  } catch (err) {
    await row.update({ usedAt: new Date() });
    console.error("[codes] email send failed:", err.code || err.name);
    throw new Error("Could not send the verification email. Please try again.");
  }
  return row;
}

/** Verifies + consumes a code. Returns the record on success, null otherwise. */
async function consumeCode({ subject, purpose, code, id }) {
  const c = String(code || "").trim();
  if (!/^\d{6}$/.test(c)) return null;
  const where = { subject, purpose, usedAt: null, expiresAt: { [Op.gt]: new Date() } };
  if (id) where.id = id;
  const row = await AuthOtp.findOne({ where, order: [["createdAt", "DESC"]] });
  if (!row) return null;
  const [slot] = await AuthOtp.update(
    { attempts: AuthOtp.sequelize.literal("attempts + 1") },
    { where: { id: row.id, usedAt: null, attempts: { [Op.lt]: MAX_ATTEMPTS } } }
  );
  if (slot !== 1) {
    await AuthOtp.update({ usedAt: new Date() }, { where: { id: row.id } });
    return null;
  }
  if (!safeEqual(row.codeHash, hashCode(row.id, c))) return null;
  const [ok] = await AuthOtp.update({ usedAt: new Date() }, { where: { id: row.id, usedAt: null } });
  return ok === 1 ? row : null;
}

/** a***n@g***.com */
function maskEmail(email) {
  const [user = "", domain = ""] = String(email || "").split("@");
  const m = (s) => (s.length <= 2 ? `${s[0] || ""}*` : `${s[0]}${"*".repeat(Math.min(s.length - 2, 6))}${s[s.length - 1]}`);
  const [host, ...rest] = domain.split(".");
  return `${m(user)}@${m(host || "")}${rest.length ? "." + rest.join(".") : ""}`;
}

module.exports = { issueCode, consumeCode, maskEmail };
