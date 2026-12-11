const express = require("express");
const dotenv = require("dotenv");
const cookieParser = require("cookie-parser");

dotenv.config({ quiet: true });

const { keyFor } = require("./security/crypto");
const { cors, csrfGuard, securityHeaders, noStore, limits, notFound, errorHandler } = require("./security/http");

// Fail fast on a weak/missing JWT secret (never start with insecure keys)
keyFor("user_access");
if (!/^\$2[aby]\$/.test(process.env.ADMIN_PASSWORD_HASH || "")) {
  console.warn("[security] ADMIN_PASSWORD_HASH (bcrypt) is not set: falling back to plain ADMIN_PASSWORD. Set the hash in production.");
}
if (!process.env.CLOUDINARY_CLOUD_NAME) {
  console.warn("[security] CLOUDINARY_CLOUD_NAME is not set: files from any Cloudinary account are accepted. Set it in production.");
}

const connectDB = require("./config/db");
const routes = require("./routes");

const app = express();

// cPanel/Passenger/Apache proxy in front of Node (one hop): real client IP for rate limits
app.set("trust proxy", process.env.TRUST_PROXY || "loopback"); // only the local Apache/Passenger proxy may set X-Forwarded-For
app.disable("x-powered-by");
app.set("query parser", "simple"); // no nested objects/arrays from query strings
app.set("json spaces", 0);

/* ---------- security first ---------- */
app.use(securityHeaders);
app.use(cors);
app.use(limits.global);
app.use(csrfGuard);

/* ---------- parsing (JSON only, small bodies: files go to Cloudinary, not here) ---------- */
app.use(cookieParser());
app.use(express.json({ limit: "100kb", strict: true, type: "application/json" }));

/* ---------- routes ---------- */
app.get("/", (_req, res) => res.status(200).json({ success: true, message: "OK" }));
app.use("/api", noStore, routes);

/* ---------- errors ---------- */
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

connectDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error("DB connection error:", err.name, err.code || "");
    process.exit(1);
  });

module.exports = app;
