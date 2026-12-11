/**
 * HTTP hardening: CORS allow-list, CSRF origin guard, JSON-only writes,
 * rate limits, security headers and a leak-free error handler.
 */
const helmet = require("helmet");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { sha256 } = require("./crypto");

const isProd = () => process.env.NODE_ENV === "production";
const norm = (o) => String(o || "").trim().toLowerCase().replace(/\/$/, "");

function allowedOrigins() {
  const list = [
    "https://services.evrenglobalsolutions.com",
    "https://evrenglobalsolutions.com",
    "https://www.evrenglobalsolutions.com",
    ...String(process.env.FRONTEND_ORIGIN || "").split(","),
  ];
  if (!isProd()) {
    list.push("http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:5174", "http://127.0.0.1:5174");
  }
  return new Set(list.map(norm).filter((o) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(o)));
}

const ORIGINS = allowedOrigins();
const isAllowedOrigin = (origin) => ORIGINS.has(norm(origin));

const ALLOWED_HEADERS = "Content-Type, X-Requested-With, X-File-Name";
const ALLOWED_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";

/** Strict CORS: only listed origins get credentials; nothing is reflected blindly */
function cors(req, res, next) {
  const origin = req.headers.origin;
  res.setHeader("Vary", "Origin");
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
    res.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS);
    res.setHeader("Access-Control-Max-Age", "600");
  }
  if (req.method === "OPTIONS") return res.status(origin && isAllowedOrigin(origin) ? 204 : 403).end();
  next();
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF protection (OWASP "verify origin" + custom header + JSON content type):
 *  - state-changing requests must come from an allowed Origin (or Referer),
 *  - must carry X-Requested-With (a header other sites cannot send without CORS approval),
 *  - must send JSON when they have a body (HTML forms cannot).
 */
function csrfGuard(req, res, next) {
  if (!UNSAFE.has(req.method)) return next();

  const origin = req.headers.origin || (() => {
    try {
      return new URL(req.headers.referer || "").origin;
    } catch {
      return "";
    }
  })();
  if (!origin || !isAllowedOrigin(origin)) {
    return res.status(403).json({ success: false, message: "Request blocked" });
  }
  if (req.headers["x-requested-with"] !== "XMLHttpRequest") {
    return res.status(403).json({ success: false, message: "Request blocked" });
  }
  const hasBody = Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  const type = String(req.headers["content-type"] || "").toLowerCase();
  // file bytes are accepted only on the upload route (octet-stream always needs a CORS preflight)
  const isUpload = req.path === "/api/uploads" && type.startsWith("application/octet-stream");
  if (hasBody && !type.startsWith("application/json") && !isUpload) {
    return res.status(415).json({ success: false, message: "Unsupported content type" });
  }
  next();
}

/** API security headers (the API only ever returns JSON) */
const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: "same-site" },
  crossOriginOpenerPolicy: { policy: "same-origin" },
  referrerPolicy: { policy: "no-referrer" },
  hsts: isProd() ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  frameguard: { action: "deny" },
});

function noStore(req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
}

/* ---------------- rate limits ---------------- */

const tooMany = (req, res) =>
  res.status(429).json({ success: false, message: "Too many requests. Please try again later." });

const limiter = (windowMs, limit, keyGenerator) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
    ...(keyGenerator ? { keyGenerator } : {}),
  });

const ipKey = (req) => ipKeyGenerator(req.ip || "");
// gmail-style aliases (a.b+x@gmail.com) count as the same mailbox for rate limiting
function canonicalEmail(raw) {
  let [user = "", domain = ""] = String(raw || "").trim().toLowerCase().split("@");
  user = user.split("+")[0];
  if (domain === "gmail.com" || domain === "googlemail.com") {
    user = user.replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${user}@${domain}`;
}
const emailKey = (req) => `email:${sha256(canonicalEmail(req.body?.email))}`;

const limits = {
  global: limiter(15 * 60 * 1000, 600),
  authIp: limiter(15 * 60 * 1000, 30, ipKey),
  otpSendGlobal: limiter(60 * 60 * 1000, 300, () => "otp-global"), // hard cap on emails sent per hour
  otpSendEmail: limiter(60 * 60 * 1000, 5, emailKey), // 5 codes per email per hour
  otpVerifyEmail: limiter(15 * 60 * 1000, 15, emailKey), // each code also allows only 5 tries
  adminLogin: limiter(15 * 60 * 1000, 10, ipKey),
  securityAction: limiter(15 * 60 * 1000, 30, ipKey),
  write: limiter(15 * 60 * 1000, 60, ipKey),
  contact: limiter(60 * 60 * 1000, 5, ipKey),
  publicLookup: limiter(15 * 60 * 1000, 30, ipKey),
  upload: limiter(15 * 60 * 1000, 100, ipKey), // a few applications' worth of documents
};

/* ---------------- errors ---------------- */

function notFound(req, res) {
  res.status(404).json({ success: false, message: "Not found" });
}

// Never send stack traces, SQL or internal messages to clients
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) console.error(`[error] ${req.method} ${req.path}: ${err.name || "Error"} ${err.code || ""}`.trim());
  if (err.type === "entity.too.large") return res.status(413).json({ success: false, message: "Request too large" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ success: false, message: "Invalid JSON" });
  res.status(status).json({ success: false, message: status >= 500 ? "Server error" : err.expose ? err.message : "Bad request" });
}

module.exports = { cors, csrfGuard, securityHeaders, noStore, limits, notFound, errorHandler, isAllowedOrigin };
