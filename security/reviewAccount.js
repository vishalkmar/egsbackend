/**
 * Store-review test account (Google Play "App access" login for reviewers).
 *
 * Only this one email can log in with the fixed code. No OTP email is sent for it.
 * Normal accounts are never affected.
 * Guess limits: the usual per-IP/per-email rate limits apply, and after 10 wrong
 * codes the account is locked for 15 minutes.
 * Override with REVIEW_LOGIN_EMAIL / REVIEW_LOGIN_CODE; set REVIEW_LOGIN_ENABLED=false
 * to switch it off.
 */
const { safeEqual } = require("./crypto");

const EMAIL = String(process.env.REVIEW_LOGIN_EMAIL || "testreviewplaysote@gmail.com").trim().toLowerCase();
const CODE = String(process.env.REVIEW_LOGIN_CODE || "954079").trim();
const ENABLED = String(process.env.REVIEW_LOGIN_ENABLED || "true").toLowerCase() !== "false" && /^\d{6}$/.test(CODE);

const MAX_FAILS = 10;
const LOCK_MS = 15 * 60 * 1000;
let fails = 0;
let lockedUntil = 0;

function isReviewEmail(email) {
  return ENABLED && String(email || "").trim().toLowerCase() === EMAIL;
}

/** true only for the right code; counts failures and locks after too many */
function checkReviewCode(code) {
  if (!ENABLED) return false;
  if (Date.now() < lockedUntil) return false;
  const ok = safeEqual(String(code || ""), CODE);
  if (ok) {
    fails = 0;
    return true;
  }
  fails += 1;
  if (fails >= MAX_FAILS) {
    fails = 0;
    lockedUntil = Date.now() + LOCK_MS;
  }
  return false;
}

module.exports = { isReviewEmail, checkReviewCode, REVIEW_EMAIL: EMAIL };
