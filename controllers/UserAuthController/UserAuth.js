/**
 * User login with email OTP.
 *
 * Security rules:
 *  - The OTP is never returned by the API, only emailed. It is bcrypt-hashed at rest,
 *    expires (OTP_EXPIRES_MIN, default 10), allows OTP_MAX_ATTEMPTS tries and is single-use
 *    (consumed atomically, so it cannot be used twice even in parallel).
 *  - Responses never reveal whether an email is registered, and never expose DB/SMTP errors.
 *  - New users finish their profile with a short-lived, httpOnly "profile" token that is
 *    only issued after a successful OTP check (the email is taken from that token, not
 *    from the request body).
 *  - Sessions live in httpOnly cookies (no token in the response body / localStorage).
 */
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { z } = require("zod");
const { Op } = require("sequelize");

const { User, UserOtp, AuthOtp } = require("../../models");
const { sendOtpEmail } = require("../../utils/mailer");
const { isReviewEmail, checkReviewCode } = require("../../security/reviewAccount");
const {
  createSession,
  rotateSession,
  revokeSession,
  revokeAll,
  clearAuthCookies,
  signPurpose,
  verifyPurpose,
  baseCookie,
  authenticate,
  revokeByRefresh,
} = require("../../security/sessions");

const emailField = z
  .string()
  .trim()
  .min(6)
  .max(120)
  .regex(/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/, "Please enter a valid email");

const nameField = z
  .string()
  .trim()
  .min(2, "Name must be at least 2 characters")
  .max(100)
  .regex(/^[\p{L}\p{M} .'-]+$/u, "Name can contain letters, spaces, dots, apostrophes and hyphens only");

const phoneField = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 -]{8,17}$/, "Please enter a valid phone number");

const sendOtpSchema = z.object({ email: emailField }).strict();
const verifyOtpSchema = z.object({ email: emailField, otp: z.string().regex(/^\d{6}$/, "Code must be 6 digits") }).strict();
const completeProfileSchema = z.object({ name: nameField, phone: phoneField }).strict();

const GENERIC_SENT = "If this email can receive messages, a verification code has been sent.";
const GENERIC_BAD_CODE = "Invalid or expired code. Please try again or request a new code.";
const PROFILE_COOKIE = "egs_profile";
const PROFILE_TTL_SEC = 10 * 60;
const RESEND_GAP_MS = 30_000;

const normalizeEmail = (email) => String(email || "").trim().toLowerCase();
const otpTtlMs = () => Math.min(Math.max(Number(process.env.OTP_EXPIRES_MIN) || 10, 2), 15) * 60 * 1000;
const maxAttempts = () => Math.min(Math.max(Number(process.env.OTP_MAX_ATTEMPTS) || 5, 3), 10);
const profileComplete = (user) => Boolean(user && user.name && user.phone);
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name || "", phone: u.phone || "", role: "user" });
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message });

// A fixed dummy hash so "no OTP found" costs the same time as a real compare
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(8).toString("hex"), 10);

// 1) SEND OTP — same answer whether or not the account exists
exports.sendUserOtp = async (req, res) => {
  const parsed = sendOtpSchema.safeParse(req.body);
  if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || "Invalid input");
  const email = normalizeEmail(parsed.data.email);

  // store-review test account logs in with its fixed code: nothing to send
  if (isReviewEmail(email)) {
    return res.status(200).json({ success: true, message: GENERIC_SENT, expiresInSec: Math.floor(otpTtlMs() / 1000) });
  }

  try {
    const recent = await UserOtp.findOne({ where: { email, used: false }, order: [["createdAt", "DESC"]] });
    if (recent?.lastSentAt && Date.now() - new Date(recent.lastSentAt).getTime() < RESEND_GAP_MS) {
      // Same generic answer: do not tell attackers anything about timing state
      return res.status(200).json({ success: true, message: GENERIC_SENT, expiresInSec: Math.floor(otpTtlMs() / 1000) });
    }

    const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const otpHash = await bcrypt.hash(otp, 10);

    await UserOtp.update({ used: true }, { where: { email, used: false } });
    await UserOtp.create({
      email,
      otpHash,
      expiresAt: new Date(Date.now() + otpTtlMs()),
      attempts: 0,
      maxAttempts: maxAttempts(),
      used: false,
      lastSentAt: new Date(),
    });

    try {
      await sendOtpEmail({ to: email, otp });
    } catch (err) {
      console.error("[otp] email send failed:", err.code || err.name);
    }
  } catch (err) {
    console.error("[otp] send failed:", err.name);
  }

  return res.status(200).json({ success: true, message: GENERIC_SENT, expiresInSec: Math.floor(otpTtlMs() / 1000) });
};

// 2) VERIFY OTP
exports.verifyUserOtp = async (req, res) => {
  try {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || "Invalid input");
    const email = normalizeEmail(parsed.data.email);

    if (isReviewEmail(email)) {
      if (!checkReviewCode(parsed.data.otp)) {
        await bcrypt.compare(parsed.data.otp, DUMMY_HASH); // same timing as a normal miss
        return bad(res, GENERIC_BAD_CODE);
      }
      return finishLogin(req, res, email, `review:${crypto.randomUUID()}`);
    }

    const otpDoc = await UserOtp.findOne({ where: { email, used: false }, order: [["createdAt", "DESC"]] });
    if (!otpDoc || otpDoc.expiresAt.getTime() < Date.now() || otpDoc.attempts >= otpDoc.maxAttempts) {
      await bcrypt.compare(parsed.data.otp, DUMMY_HASH); // equalise timing
      if (otpDoc) await UserOtp.update({ used: true }, { where: { id: otpDoc.id } });
      return bad(res, GENERIC_BAD_CODE);
    }

    // take an attempt slot atomically: parallel guesses can never exceed maxAttempts
    const [slot] = await UserOtp.update(
      { attempts: UserOtp.sequelize.literal("attempts + 1") },
      { where: { id: otpDoc.id, used: false, attempts: { [Op.lt]: otpDoc.maxAttempts } } }
    );
    if (slot !== 1) {
      await bcrypt.compare(parsed.data.otp, DUMMY_HASH);
      return bad(res, GENERIC_BAD_CODE);
    }
    const match = await bcrypt.compare(parsed.data.otp, otpDoc.otpHash);
    if (!match) return bad(res, GENERIC_BAD_CODE);

    // single use: only the first request that flips used=false -> true wins
    const [consumed] = await UserOtp.update({ used: true }, { where: { id: otpDoc.id, used: false } });
    if (consumed !== 1) return bad(res, GENERIC_BAD_CODE);

    return finishLogin(req, res, email, otpDoc.id);
  } catch (err) {
    console.error("[otp] verify failed:", err.name);
    return bad(res, "Server error", 500);
  }
};

// after a verified code: log in, or ask a new/incomplete account for its profile first
async function finishLogin(req, res, email, otpId) {
  const user = await User.findOne({ where: { email } });
  if (!profileComplete(user)) {
    const profileToken = signPurpose("profile", { email, otpId }, PROFILE_TTL_SEC);
    res.cookie(PROFILE_COOKIE, profileToken, { ...baseCookie(), path: "/api/auth/user", maxAge: PROFILE_TTL_SEC * 1000 });
    return res.status(200).json({ success: true, needsProfile: true, message: "Code verified. Please complete your profile." });
  }

  await user.update({ lastLoginAt: new Date() });
  await createSession(req, res, "user", { subjectId: user.id, email: user.email });
  return res.status(200).json({ success: true, message: "Login successful", user: publicUser(user) });
}

// 3) COMPLETE PROFILE — only with the profile token issued by a successful OTP check
exports.completeProfile = async (req, res) => {
  try {
    let claims;
    try {
      claims = verifyPurpose("profile", req.cookies?.[PROFILE_COOKIE]);
    } catch {
      return bad(res, "Verification expired. Please request a new code.", 401);
    }
    const parsed = completeProfileSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || "Invalid input");

    const email = normalizeEmail(claims.email);
    // the profile token works once (marker keyed by the OTP it was issued for)
    const [, created] = await AuthOtp.findOrCreate({
      where: { subject: `profile:${claims.otpId}`, purpose: "profile_token" },
      defaults: { codeHash: "used", sentTo: email, expiresAt: new Date(Date.now() + PROFILE_TTL_SEC * 1000), usedAt: new Date() },
    });
    if (!created) return bad(res, "Verification expired. Please request a new code.", 401);
    let user = await User.findOne({ where: { email } });
    if (!user) {
      user = await User.create({ email, name: parsed.data.name, phone: parsed.data.phone, lastLoginAt: new Date() });
    } else {
      // only fills missing fields; an existing complete profile is never overwritten here
      const updates = { lastLoginAt: new Date() };
      if (!user.name) updates.name = parsed.data.name;
      if (!user.phone) updates.phone = parsed.data.phone;
      await user.update(updates);
    }

    res.clearCookie(PROFILE_COOKIE, { ...baseCookie(), path: "/api/auth/user" });
    await createSession(req, res, "user", { subjectId: user.id, email: user.email });
    return res.status(200).json({ success: true, message: "Profile completed. You are logged in.", user: publicUser(user) });
  } catch (err) {
    console.error("[profile] complete failed:", err.name);
    return bad(res, "Server error", 500);
  }
};

// 4) REFRESH — rotates the refresh token (re-use of an old one revokes the session family)
exports.refreshUser = async (req, res) => {
  try {
    await rotateSession(req, res, "user", {
      emailFor: async (id) => (await User.findByPk(id))?.email || null,
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    return bad(res, "Session expired. Please log in again.", 401);
  }
};

// 5) LOGOUT — ends this session on the server too
exports.logoutUser = async (req, res) => {
  try {
    const auth = await authenticate(req, "user");
    if (auth) await revokeSession(auth.sid, "logout");
    await revokeByRefresh(req, "user", "logout");
  } catch {
    // ignore
  }
  clearAuthCookies(res, "user");
  return res.status(200).json({ success: true, message: "Logged out" });
};

// 6) LOGOUT EVERYWHERE
exports.logoutAllUser = async (req, res) => {
  await revokeAll("user", req.user.id, { reason: "logout_all" });
  clearAuthCookies(res, "user");
  return res.status(200).json({ success: true, message: "Logged out from all devices" });
};

exports._schemas = { nameField, phoneField };
