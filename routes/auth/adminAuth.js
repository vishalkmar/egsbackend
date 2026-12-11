const router = require("express").Router();
const { requireAdmin } = require("../../middleware/adminAuth");
const { limits, noStore } = require("../../security/http");
const {
  adminLogin,
  adminVerifyLogin,
  adminResendCode,
  adminRefresh,
  adminLogout,
} = require("../../controllers/AdminAuthController/AdminAuth");

router.use(noStore);

// Step 1: password  ->  Step 2: email code and/or authenticator code
router.post("/login", limits.adminLogin, adminLogin);
router.post("/login/verify", limits.adminLogin, adminVerifyLogin);
router.post("/login/resend", limits.adminLogin, adminResendCode);

router.post("/refresh", limits.authIp, adminRefresh);
router.post("/logout", adminLogout);

router.get("/me", requireAdmin, (req, res) => {
  return res.status(200).json({ success: true, admin: { email: req.admin.email, role: req.admin.role } });
});

module.exports = router;
