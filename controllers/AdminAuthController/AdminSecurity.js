/** Admin security: confirm the password and any enabled factors before changes.
 * New email addresses must be verified before email OTP can be enabled.
 */
const QRCode = require("qrcode");
const { z } = require("zod");
const totp = require("../../security/totp");
const { encrypt, decrypt } = require("../../security/crypto");
const { issueCode, consumeCode, maskEmail } = require("../../security/codes");
const { listSessions, revokeAll } = require("../../security/sessions");
const { getSecurity, methodsOf, passwordMatches } = require("./AdminAuth");

const SENSITIVE = ["change_mfa_email", "toggle_email_otp", "totp_setup", "totp_disable"];
const { Op } = require("sequelize");
const { AdminSecurity } = require("../../models");
const code6 = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");
const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .max(120)
  .regex(/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/, "Enter a valid email");

const credentials = {
  password: z.string().min(1).max(128),
  code: code6.optional(),
  totpCode: code6.optional(),
};

async function confirmIdentity(req, res, sec, data, purpose) {
  if (!(await passwordMatches(data.password))) { bad(res, "Incorrect password", 401); return false; }
  const methods = methodsOf(sec);
  if (methods.totp) {
    const step = sec.totpSecretEnc ? totp.verify(decrypt(sec.totpSecretEnc), data.totpCode, Number(sec.totpLastStep)) : null;
    if (step === null) { bad(res, "Invalid authenticator code", 401); return false; }
    const [updated] = await AdminSecurity.update({ totpLastStep: step }, { where: { id: sec.id, totpLastStep: { [Op.lt]: step } } });
    if (!updated) { bad(res, "Authenticator code already used", 401); return false; }
  }
  if (methods.email) {
    const row = await consumeCode({ subject: mainEmail(), purpose, code: data.code });
    if (!row) { bad(res, "Invalid or expired email code", 401); return false; }
  }
  return true;
}

const mainEmail = () => String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message });
const parse = (schema, body) => {
  const r = schema.safeParse(body || {});
  return r.success ? { data: r.data } : { error: r.error.issues[0]?.message || "Invalid input" };
};

async function view(req, sec) {
  const sessions = await listSessions("admin", mainEmail());
  return {
    adminEmail: mainEmail(),
    mfaEmail: sec.mfaEmailVerified ? sec.mfaEmail : "",
    mfaEmailVerified: Boolean(sec.mfaEmailVerified),
    emailOtpEnabled: methodsOf(sec).email,
    totpEnabled: sec.totpEnabled,
    totpSetupPending: Boolean(sec.totpPendingEnc),
    sessions: sessions.map((s) => ({
      id: s.id,
      current: s.id === req.admin.sid,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
    })),
  };
}

const endOtherSessions = (req) => revokeAll("admin", mainEmail(), { exceptId: req.admin.sid, reason: "security_change" });

exports.getSecuritySettings = async (req, res) => {
  const sec = await getSecurity();
  return res.json({ success: true, security: await view(req, sec) });
};

/** Only an enabled, verified OTP email receives security-action codes. */
exports.requestSecurityCode = async (req, res) => {
  const { data, error } = parse(z.object({ purpose: z.enum(SENSITIVE) }).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (!methodsOf(sec).email) return res.json({ success: true, emailCodeRequired: false });
  await issueCode({ subject: mainEmail(), purpose: data.purpose, sentTo: sec.mfaEmail });
  return res.json({ success: true, emailCodeRequired: true, message: `Code sent to ${maskEmail(sec.mfaEmail)}.` });
};

/** Verify the chosen destination without requiring access to ADMIN_EMAIL. */
exports.startMfaEmailChange = async (req, res) => {
  const { data, error } = parse(z.object({ newEmail: emailField, ...credentials }).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (!(await confirmIdentity(req, res, sec, data, "change_mfa_email"))) return;
  await issueCode({ subject: mainEmail(), purpose: "verify_mfa_email", sentTo: data.newEmail, meta: { newEmail: data.newEmail, sessionId: req.admin.sid } });
  return res.json({ success: true, message: `Now enter the code sent to ${maskEmail(data.newEmail)}.` });
};

exports.confirmMfaEmailChange = async (req, res) => {
  const { data, error } = parse(z.object({ code: code6 }).strict(), req.body);
  if (error) return bad(res, error);
  const row = await consumeCode({ subject: mainEmail(), purpose: "verify_mfa_email", code: data.code });
  if (!row || !row.meta?.newEmail || row.meta.sessionId !== req.admin.sid) return bad(res, "Invalid or expired code", 401);
  const sec = await getSecurity();
  await sec.update({ mfaEmail: row.meta.newEmail, mfaEmailVerified: true, emailOtpEnabled: methodsOf(sec).email });
  await endOtherSessions(req);
  return res.json({ success: true, message: "Login code email updated.", security: await view(req, sec) });
};

exports.setEmailOtp = async (req, res) => {
  const { data, error } = parse(z.object({ enabled: z.boolean(), ...credentials }).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (data.enabled && !sec.mfaEmailVerified) return bad(res, "Set and verify an email address first.");
  if (!(await confirmIdentity(req, res, sec, data, "toggle_email_otp"))) return;
  await sec.update({ emailOtpEnabled: data.enabled });
  await endOtherSessions(req);
  return res.json({ success: true, message: `Email codes ${data.enabled ? "enabled" : "disabled"}.`, security: await view(req, sec) });
};

/** Step 1 of authenticator setup: returns QR + manual key (pending until confirmed) */
exports.startTotpSetup = async (req, res) => {
  const { data, error } = parse(z.object(credentials).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (sec.totpEnabled) return bad(res, "Authenticator app is already enabled.");
  if (!(await confirmIdentity(req, res, sec, data, "totp_setup"))) return;
  const secret = totp.generateSecret();
  await sec.update({ totpPendingEnc: encrypt(secret) });
  const uri = totp.otpauthUri({ secret, account: mainEmail() });
  const qr = await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 1, width: 220 });
  res.setHeader("Cache-Control", "no-store");
  return res.json({ success: true, qr, secret, message: "Scan the QR code, then enter the 6-digit code from the app." });
};

/** Step 2: confirm with a code from the app */
exports.confirmTotpSetup = async (req, res) => {
  const { data, error } = parse(z.object({ totpCode: code6 }).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (!sec.totpPendingEnc) return bad(res, "Start the setup again.");
  const secret = decrypt(sec.totpPendingEnc);
  const step = totp.verify(secret, data.totpCode);
  if (step === null) return bad(res, "Code did not match. Check the time on your phone and try again.", 401);
  await sec.update({ totpSecretEnc: encrypt(secret), totpPendingEnc: null, totpEnabled: true, totpLastStep: step });
  await endOtherSessions(req);
  return res.json({ success: true, message: "Authenticator app enabled.", security: await view(req, sec) });
};

exports.disableTotp = async (req, res) => {
  const { data, error } = parse(z.object(credentials).strict(), req.body);
  if (error) return bad(res, error);
  const sec = await getSecurity();
  if (!sec.totpEnabled || !sec.totpSecretEnc) return bad(res, "Authenticator app is not enabled.");
  if (!(await confirmIdentity(req, res, sec, data, "totp_disable"))) return;
  await sec.update({ totpEnabled: false, totpSecretEnc: null, totpPendingEnc: null });
  await endOtherSessions(req);
  return res.json({ success: true, message: "Authenticator app disabled.", security: await view(req, sec) });
};

exports.revokeOtherSessions = async (req, res) => {
  await endOtherSessions(req);
  const sec = await getSecurity();
  return res.json({ success: true, message: "All other sessions were signed out.", security: await view(req, sec) });
};
