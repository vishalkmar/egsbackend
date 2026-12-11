/**
 * Admin login: password, then only the second factors explicitly enabled.
 *   step 1  POST /auth/admin/login          { email, password }
 *           -> sends an email code (if email codes are on) and sets a 10-min httpOnly
 *              challenge cookie. Nothing else is returned (no token).
 *   step 2  POST /auth/admin/login/verify   { emailCode?, totpCode? }
 *           -> every enabled factor must pass, then a session is created.
 *
 * Password: ADMIN_PASSWORD_HASH (bcrypt) when set, otherwise ADMIN_PASSWORD, compared in
 * constant time. 5 wrong passwords lock the login for 15 minutes.
 */
const bcrypt = require("bcryptjs");
const { z } = require("zod");
const { Op } = require("sequelize");
const { AdminSecurity } = require("../../models");
const { safeEqual, decrypt } = require("../../security/crypto");
const totp = require("../../security/totp");
const { issueCode, consumeCode, maskEmail } = require("../../security/codes");
const {
  createSession,
  rotateSession,
  revokeSession,
  clearAuthCookies,
  signPurpose,
  verifyPurpose,
  baseCookie,
  authenticate,
  revokeByRefresh,
} = require("../../security/sessions");

const CHALLENGE_COOKIE = "egs_admin_mfa";
const CHALLENGE_TTL_SEC = 10 * 60;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;
const INVALID = "Invalid credentials";

const loginSchema = z
  .object({
    email: z.string().trim().min(3).max(120),
    password: z.string().min(1).max(128),
    accessLevel: z.string().max(40).optional(),
  })
  .strict();

const verifySchema = z
  .object({
    emailCode: z.string().trim().regex(/^\d{6}$/).optional(),
    totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
  })
  .strict();

const adminEmail = () => String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const fail = (res, message = INVALID, status = 401) => res.status(status).json({ success: false, message });

/** Row with MFA settings for the admin (email codes OFF until configured) */
async function getSecurity() {
  const email = adminEmail();
  const [row] = await AdminSecurity.findOrCreate({
    where: { adminEmail: email },
    defaults: { adminEmail: email, mfaEmail: "", mfaEmailVerified: false, emailOtpEnabled: false, totpEnabled: false },
  });
  return row;
}

/** Wrong passwords lock the caller's IP for 15 min (never the admin account itself) */
const ipFails = new Map();
const ipKey = (req) => String(req.ip || "");
function ipLocked(req) {
  const e = ipFails.get(ipKey(req));
  return Boolean(e && e.until > Date.now());
}
function ipFailure(req) {
  const k = ipKey(req);
  const e = ipFails.get(k) || { count: 0, until: 0 };
  e.count += 1;
  if (e.count >= LOCK_AFTER) {
    e.count = 0;
    e.until = Date.now() + LOCK_MS;
  }
  ipFails.set(k, e);
  if (ipFails.size > 10_000) ipFails.clear(); // bound memory
}

/** Second-step failures (password already correct) lock the account for 15 min */
async function recordFailure(sec) {
  await AdminSecurity.increment("failedLogins", { where: { id: sec.id } });
  await sec.reload();
  if (sec.failedLogins >= LOCK_AFTER) {
    await sec.update({ failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MS) });
  }
}

/** Email is opt-in; legacy auto-created destinations are not verified. */
const methodsOf = (sec) => ({ email: Boolean(sec.mfaEmailVerified && sec.emailOtpEnabled), totp: Boolean(sec.totpEnabled) });

async function passwordMatches(password) {
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (hash && /^\$2[aby]\$\d{2}\$/.test(hash)) return bcrypt.compare(password, hash);
  const plain = process.env.ADMIN_PASSWORD || "";
  if (!plain) return false;
  return safeEqual(password, plain);
}

exports.adminLogin = async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, INVALID);
    const email = parsed.data.email.toLowerCase();
    const expected = adminEmail();
    if (!expected) return fail(res, INVALID);

    const sec = await getSecurity();
    if (ipLocked(req)) return fail(res, "Too many failed attempts. Try again later.", 429);

    const emailOk = safeEqual(email, expected);
    const passOk = await passwordMatches(parsed.data.password); // always run (no timing shortcut)
    if (!emailOk || !passOk) {
      ipFailure(req);
      return fail(res, INVALID);
    }

    const methods = methodsOf(sec);
    if (!methods.email && !methods.totp) {
      await sec.update({ failedLogins: 0, lockedUntil: null });
      ipFails.delete(ipKey(req));
      res.clearCookie(CHALLENGE_COOKIE, { ...baseCookie(), path: "/api/auth/admin" });
      await createSession(req, res, "admin", { subjectId: expected, email: expected });
      return res.status(200).json({ success: true, mfaRequired: false, message: "Signed in", admin: { email: expected, role: "super_admin" } });
    }
    let otpId = null;
    if (methods.email) {
      const row = await issueCode({ subject: expected, purpose: "admin_login", sentTo: sec.mfaEmail });
      otpId = row.id;
    }

    const challenge = signPurpose("admin_mfa", { sub: expected, otpId, methods }, CHALLENGE_TTL_SEC);
    res.cookie(CHALLENGE_COOKIE, challenge, { ...baseCookie(), path: "/api/auth/admin", maxAge: CHALLENGE_TTL_SEC * 1000 });

    return res.status(200).json({
      success: true,
      mfaRequired: true,
      methods,
      sentTo: methods.email ? maskEmail(sec.mfaEmail) : null,
      message: "Enter the security code to finish signing in.",
    });
  } catch (err) {
    console.error("[admin] login failed:", err.name);
    return fail(res, "Server error", 500);
  }
};

exports.adminResendCode = async (req, res) => {
  try {
    const claims = verifyPurpose("admin_mfa", req.cookies?.[CHALLENGE_COOKIE]);
    if (!claims.methods?.email) return fail(res, "Email codes are not enabled", 400);
    const sec = await getSecurity();
    if (claims.sub !== adminEmail() || !methodsOf(sec).email) return fail(res, "Your sign-in expired. Please start again.", 401);
    const row = await issueCode({ subject: claims.sub, purpose: "admin_login", sentTo: sec.mfaEmail });
    const challenge = signPurpose("admin_mfa", { sub: claims.sub, otpId: row.id, methods: claims.methods }, CHALLENGE_TTL_SEC);
    res.cookie(CHALLENGE_COOKIE, challenge, { ...baseCookie(), path: "/api/auth/admin", maxAge: CHALLENGE_TTL_SEC * 1000 });
    return res.status(200).json({ success: true, message: "A new code has been sent." });
  } catch {
    return fail(res, "Your sign-in expired. Please start again.", 401);
  }
};

exports.adminVerifyLogin = async (req, res) => {
  let claims;
  try {
    claims = verifyPurpose("admin_mfa", req.cookies?.[CHALLENGE_COOKIE]);
  } catch {
    return fail(res, "Your sign-in expired. Please start again.", 401);
  }
  try {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) return fail(res, "Invalid code", 400);
    if (claims.sub !== adminEmail()) return fail(res, "Your sign-in expired. Please start again.", 401);

    const sec = await getSecurity();
    if (sec.lockedUntil && sec.lockedUntil.getTime() > Date.now()) {
      return fail(res, "Too many failed attempts. Try again later.", 429);
    }
    const methods = methodsOf(sec); // current settings win over the challenge
    if (!methods.email && !methods.totp) return fail(res, "Settings changed. Please sign in again.", 401);
    let ok = true;

    if (methods.totp) {
      const step = sec.totpSecretEnc ? totp.verify(decrypt(sec.totpSecretEnc), parsed.data.totpCode, Number(sec.totpLastStep)) : null;
      if (step === null) ok = false;
      else {
        // compare-and-set: the same code can never be used twice, even in parallel
        const [n] = await AdminSecurity.update({ totpLastStep: step }, { where: { id: sec.id, totpLastStep: { [Op.lt]: step } } });
        if (n !== 1) ok = false;
      }
    }
    if (methods.email) {
      const row = await consumeCode({ subject: claims.sub, purpose: "admin_login", code: parsed.data.emailCode, id: claims.otpId || undefined });
      if (!row) ok = false;
    }
    if (!ok) {
      await recordFailure(sec);
      // TOTP-only challenges allow one try; email challenges are limited by the code's own 5 tries
      if (!methods.email) res.clearCookie(CHALLENGE_COOKIE, { ...baseCookie(), path: "/api/auth/admin" });
      return fail(res, "Invalid or expired code", 401);
    }

    await sec.update({ failedLogins: 0, lockedUntil: null });
    res.clearCookie(CHALLENGE_COOKIE, { ...baseCookie(), path: "/api/auth/admin" });
    await createSession(req, res, "admin", { subjectId: claims.sub, email: claims.sub });
    return res.status(200).json({ success: true, message: "Signed in", admin: { email: claims.sub, role: "super_admin" } });
  } catch (err) {
    console.error("[admin] verify failed:", err.name);
    return fail(res, "Server error", 500);
  }
};

exports.adminRefresh = async (req, res) => {
  try {
    await rotateSession(req, res, "admin", { emailFor: async (id) => (id === adminEmail() ? id : null) });
    return res.status(200).json({ success: true });
  } catch {
    return fail(res, "Session expired. Please sign in again.", 401);
  }
};

exports.adminLogout = async (req, res) => {
  try {
    const auth = await authenticate(req, "admin");
    if (auth) await revokeSession(auth.sid, "logout");
    await revokeByRefresh(req, "admin", "logout");
  } catch {
    // ignore
  }
  clearAuthCookies(res, "admin");
  return res.status(200).json({ success: true, message: "Logged out" });
};

exports.getSecurity = getSecurity;
exports.methodsOf = methodsOf;

exports.passwordMatches = passwordMatches;
