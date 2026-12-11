const { User } = require("../models");

// Takes the logged-in user's name, email and phone from their account.
// Forms no longer send these fields; if they do, the account values still win.
exports.attachUserContact = async (req, res, next) => {
  try {
    if (!req.user?.id) return res.status(401).json({ success: false, message: "Unauthorized" });

    const user = await User.findByPk(req.user.id);
    if (!user) return res.status(401).json({ success: false, message: "User not found" });

    const name = String(user.name || "").trim();
    const email = String(user.email || req.user.email || "").trim();
    const phone = String(user.phone || "").trim();

    if (!email || !phone) {
      return res.status(400).json({
        success: false,
        message: "Please complete your profile (name and phone) before submitting.",
      });
    }

    req.body = {
      ...(req.body || {}),
      name,
      fullName: name,
      email,
      contact: phone,
      phone,
      mobile: phone,
    };
    delete req.body.firstName;
    delete req.body.lastName;

    next();
  } catch (err) {
    console.error("attachUserContact error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};
