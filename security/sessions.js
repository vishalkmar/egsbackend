/**
 * Sessions + JWTs.
 *
 *  - Access token: JWT, HS256 only, 15 min, iss/aud pinned, carries the session id (sid).
 *    Every request re-checks the session row, so logout / revoke / security changes
 *    end old sessions immediately (no "old session alive after reset").
 *  - Refresh token: random 256-bit value, stored only as SHA-256. Rotated on every use.
 *    Using an already-rotated token = theft -> the whole session family is revoked.
 *  - Both live in httpOnly cookies (never in localStorage, never in response bodies).
 */
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { Op } = require("sequelize");
const { AuthSession } = require("../models");
const { keyFor, sha256, randomToken } = require("./crypto");

const ISSUER = "egs-api";
const ALG = "HS256";
const isProd = () => process.env.NODE_ENV === "production";

const CONFIG = {
  user: {
    accessCookie: "egs_at",
    refreshCookie: "egs_rt",
    accessTtlSec: 15 * 60,
    refreshTtlSec: 7 * 24 * 3600,
    refreshPath: "/api/auth/user",
    audience: "egs-user",
  },
  admin: {
    accessCookie: "egs_admin_at",
    refreshCookie: "egs_admin_rt",
    accessTtlSec: 15 * 60,
    refreshTtlSec: 12 * 3600, // admin must log in again at least every 12h
    refreshPath: "/api/auth/admin",
    audience: "egs-admin",
  },
};

/* ---------------- cookies ---------------- */

// Frontend (services.) and API (backend.) are the same site, so SameSite=Lax works
// and blocks cross-site requests from carrying the cookies (CSRF baseline).
const baseCookie = () => ({ httpOnly: true, secure: isProd(), sameSite: "lax" });

function setAuthCookies(res, kind, { access, refresh }) {
  const c = CONFIG[kind];
  res.cookie(c.accessCookie, access, { ...baseCookie(), path: "/", maxAge: c.accessTtlSec * 1000 });
  res.cookie(c.refreshCookie, refresh, { ...baseCookie(), path: c.refreshPath, maxAge: c.refreshTtlSec * 1000 });
}

function clearAuthCookies(res, kind) {
  const c = CONFIG[kind];
  res.clearCookie(c.accessCookie, { ...baseCookie(), path: "/" });
  res.clearCookie(c.refreshCookie, { ...baseCookie(), path: c.refreshPath });
}

/* ---------------- JWT ---------------- */

function signAccess(kind, { sub, sid, email }) {
  const c = CONFIG[kind];
  return jwt.sign({ sid, email, typ: "access" }, keyFor(`${kind}_access`), {
    algorithm: ALG,
    expiresIn: c.accessTtlSec,
    issuer: ISSUER,
    audience: c.audience,
    subject: String(sub),
    jwtid: crypto.randomUUID(),
  });
}

function verifyAccess(kind, token) {
  const c = CONFIG[kind];
  const payload = jwt.verify(token, keyFor(`${kind}_access`), {
    algorithms: [ALG], // never "none", never RS/HS confusion
    issuer: ISSUER,
    audience: c.audience,
    clockTolerance: 5,
  });
  if (payload.typ !== "access" || !payload.sid || !payload.sub) throw new Error("Bad token");
  return payload;
}

/** Short-lived single-purpose tokens (MFA challenge, profile completion) */
function signPurpose(purpose, data, ttlSec) {
  return jwt.sign({ ...data, typ: purpose }, keyFor(`purpose_${purpose}`), {
    algorithm: ALG,
    expiresIn: ttlSec,
    issuer: ISSUER,
    audience: `egs-${purpose}`,
    jwtid: crypto.randomUUID(),
  });
}

function verifyPurpose(purpose, token) {
  const payload = jwt.verify(String(token || ""), keyFor(`purpose_${purpose}`), {
    algorithms: [ALG],
    issuer: ISSUER,
    audience: `egs-${purpose}`,
  });
  if (payload.typ !== purpose) throw new Error("Bad token");
  return payload;
}

/* ---------------- sessions ---------------- */

const clientInfo = (req) => ({
  userAgent: String(req.headers["user-agent"] || "").slice(0, 255),
  ipHash: req.ip ? sha256(`ip:${req.ip}`) : null,
});

async function createSession(req, res, kind, { subjectId, email }) {
  const c = CONFIG[kind];
  const refresh = randomToken(32);
  const session = await AuthSession.create({
    subjectType: kind,
    subjectId: String(subjectId),
    familyId: crypto.randomUUID(),
    refreshHash: sha256(refresh),
    expiresAt: new Date(Date.now() + c.refreshTtlSec * 1000),
    lastUsedAt: new Date(),
    ...clientInfo(req),
  });
  const access = signAccess(kind, { sub: subjectId, sid: session.id, email });
  setAuthCookies(res, kind, { access, refresh });
  return session;
}

/** Rotates the refresh token. Returns { session } or throws. Detects token re-use. */
async function rotateSession(req, res, kind, { emailFor }) {
  const c = CONFIG[kind];
  const presented = req.cookies?.[c.refreshCookie];
  if (!presented) throw Object.assign(new Error("No refresh token"), { status: 401 });
  const hash = sha256(presented);

  const session = await AuthSession.findOne({ where: { refreshHash: hash, subjectType: kind } });
  if (!session) {
    // Was this an already-rotated token? Then someone is replaying a stolen token.
    const reused = await AuthSession.findOne({ where: { previousHash: hash, subjectType: kind } });
    // two tabs refreshing at the same moment is not theft: allow a short grace window
    if (reused && Date.now() - new Date(reused.lastUsedAt || 0).getTime() > 10_000) {
      await AuthSession.update(
        { revokedAt: new Date(), revokeReason: "refresh_reuse" },
        { where: { familyId: reused.familyId, revokedAt: null } }
      );
    }
    clearAuthCookies(res, kind);
    throw Object.assign(new Error("Invalid refresh token"), { status: 401 });
  }
  if (session.revokedAt || session.expiresAt.getTime() < Date.now()) {
    clearAuthCookies(res, kind);
    throw Object.assign(new Error("Session ended"), { status: 401 });
  }

  const next = randomToken(32);
  // Atomic swap: only one concurrent refresh can win
  const [count] = await AuthSession.update(
    { refreshHash: sha256(next), previousHash: hash, lastUsedAt: new Date() },
    { where: { id: session.id, refreshHash: hash, revokedAt: null } }
  );
  if (count !== 1) {
    clearAuthCookies(res, kind);
    throw Object.assign(new Error("Refresh conflict"), { status: 401 });
  }

  const email = await emailFor(session.subjectId);
  if (!email) {
    await revokeSession(session.id, "subject_missing");
    clearAuthCookies(res, kind);
    throw Object.assign(new Error("Account not found"), { status: 401 });
  }
  const access = signAccess(kind, { sub: session.subjectId, sid: session.id, email });
  setAuthCookies(res, kind, { access, refresh: next });
  return { session, email };
}

/** Validates the access cookie + live session. Returns { sub, sid, email } or null. */
async function authenticate(req, kind) {
  const token = req.cookies?.[CONFIG[kind].accessCookie];
  if (!token) return null;
  let payload;
  try {
    payload = verifyAccess(kind, token);
  } catch {
    return null;
  }
  const session = await AuthSession.findByPk(payload.sid);
  if (
    !session ||
    session.subjectType !== kind ||
    session.subjectId !== String(payload.sub) ||
    session.revokedAt ||
    session.expiresAt.getTime() < Date.now()
  ) {
    return null;
  }
  return { sub: String(payload.sub), sid: session.id, email: payload.email };
}

/** Ends the session that owns the presented refresh cookie (works after the access token expired) */
async function revokeByRefresh(req, kind, reason = "logout") {
  const rt = req.cookies?.[CONFIG[kind].refreshCookie];
  if (!rt) return;
  await AuthSession.update(
    { revokedAt: new Date(), revokeReason: reason },
    { where: { refreshHash: sha256(rt), subjectType: kind, revokedAt: null } }
  );
}

async function revokeSession(id, reason = "logout") {
  await AuthSession.update({ revokedAt: new Date(), revokeReason: reason }, { where: { id, revokedAt: null } });
}

/** Ends every session of a subject (optionally keeping one, e.g. the current admin session) */
async function revokeAll(kind, subjectId, { exceptId, reason = "revoke_all" } = {}) {
  const where = { subjectType: kind, subjectId: String(subjectId), revokedAt: null };
  if (exceptId) where.id = { [Op.ne]: exceptId };
  await AuthSession.update({ revokedAt: new Date(), revokeReason: reason }, { where });
}

async function listSessions(kind, subjectId) {
  return AuthSession.findAll({
    where: { subjectType: kind, subjectId: String(subjectId), revokedAt: null, expiresAt: { [Op.gt]: new Date() } },
    order: [["lastUsedAt", "DESC"]],
    attributes: ["id", "userAgent", "createdAt", "lastUsedAt", "expiresAt"],
  });
}

module.exports = {
  CONFIG,
  baseCookie,
  createSession,
  rotateSession,
  authenticate,
  revokeSession,
  revokeByRefresh,
  revokeAll,
  listSessions,
  clearAuthCookies,
  signPurpose,
  verifyPurpose,
};
