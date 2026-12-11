const { authenticate } = require("../security/sessions");

const adminEmail = () => String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();

/**
 * Super admin only. Access cookie must verify (HS256 + issuer + admin audience, separate key
 * from user tokens) and its session must be live (MFA-completed sessions only).
 */
exports.requireAdmin = async (req, res, next) => {
  try {
    const auth = await authenticate(req, "admin");
    if (!auth || !adminEmail() || auth.sub !== adminEmail()) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    req.admin = { email: auth.sub, role: "super_admin", sid: auth.sid };
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
};
