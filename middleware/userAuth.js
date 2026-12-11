const { authenticate } = require("../security/sessions");
const { User } = require("../models");

/**
 * Logged-in user only. Reads the httpOnly access cookie (no Bearer / localStorage tokens),
 * verifies the JWT (HS256, issuer, audience, expiry) AND that its session is still live,
 * and that the account still exists. req.user.id always comes from the server, never the client.
 */
exports.requireUser = async (req, res, next) => {
  try {
    const auth = await authenticate(req, "user");
    if (!auth) return res.status(401).json({ success: false, message: "Unauthorized" });
    const user = await User.findByPk(auth.sub, { attributes: ["id", "email"] });
    if (!user) return res.status(401).json({ success: false, message: "Unauthorized" });
    req.user = { id: user.id, email: user.email, role: "user", sid: auth.sid };
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
};
