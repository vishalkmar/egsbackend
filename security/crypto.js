/**
 * Key management + crypto helpers.
 *
 * Every purpose gets its OWN key, derived with HKDF from JWT_SECRET
 * (or taken from a dedicated env var when set). A token signed for one
 * purpose (e.g. user access) can therefore never be accepted for another
 * (admin access, refresh, MFA challenge...).
 */
const crypto = require("crypto");

const MIN_SECRET_LENGTH = 32;

function masterSecret() {
  const s = process.env.JWT_SECRET || "";
  if (s.length < MIN_SECRET_LENGTH) {
    // Fail closed: never run with a weak or missing secret
    throw new Error("JWT_SECRET is missing or too short (min 32 chars).");
  }
  return s;
}

const cache = new Map();

/** 32-byte key for a purpose. Dedicated env var wins (e.g. JWT_USER_ACCESS_SECRET). */
function keyFor(purpose) {
  if (cache.has(purpose)) return cache.get(purpose);
  const envName = `JWT_${purpose.toUpperCase()}_SECRET`;
  const dedicated = process.env[envName];
  const key =
    dedicated && dedicated.length >= MIN_SECRET_LENGTH
      ? Buffer.from(dedicated)
      : Buffer.from(crypto.hkdfSync("sha256", masterSecret(), "egs-salt-v1", `egs:${purpose}`, 32));
  cache.set(purpose, key);
  return key;
}

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

const hmac = (purpose, value) => crypto.createHmac("sha256", keyFor(purpose)).update(String(value)).digest("hex");

/** Constant-time string compare (hashes first so lengths never leak) */
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const hb = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a ?? "").length === String(b ?? "").length;
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

const randomDigits = (n = 6) => String(crypto.randomInt(0, 10 ** n)).padStart(n, "0");

/** AES-256-GCM encryption for secrets at rest (TOTP seeds) */
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFor("mfa_enc"), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
}

function decrypt(payload) {
  const [v, iv, tag, data] = String(payload || "").split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Invalid encrypted payload");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor("mfa_enc"), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/** Hash of an OTP code, bound to its record id (HMAC, fast + not reversible) */
const hashCode = (id, code) => hmac("otp", `${id}:${code}`);

module.exports = { keyFor, sha256, hmac, safeEqual, randomToken, randomDigits, encrypt, decrypt, hashCode };
