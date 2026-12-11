const router = require("express").Router();
const {
  sendUserOtp,
  verifyUserOtp,
  completeProfile,
  refreshUser,
  logoutUser,
  logoutAllUser,
} = require("../../controllers/UserAuthController/UserAuth");
const { requestDeleteCode, deleteAccount } = require("../../controllers/UserAuthController/AccountDeletion");
const { requireUser } = require("../../middleware/userAuth");
const { limits, noStore } = require("../../security/http");
const { User } = require("../../models");

router.use(noStore);

// PUBLIC (rate limited per IP and per email)
router.post("/send-otp", limits.authIp, limits.otpSendEmail, limits.otpSendGlobal, sendUserOtp);
router.post("/verify-otp", limits.authIp, limits.otpVerifyEmail, verifyUserOtp);
router.post("/complete-profile", limits.authIp, completeProfile);
router.post("/refresh", limits.authIp, refreshUser);
router.post("/logout", logoutUser);

// PROTECTED
router.post("/logout-all", requireUser, logoutAllUser);

// ACCOUNT DELETION (code emailed to the account owner, then confirm with DELETE)
router.post("/account/delete-code", limits.securityAction, requireUser, requestDeleteCode);
router.post("/account/delete", limits.securityAction, requireUser, deleteAccount);

router.get("/me", requireUser, async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id);
    if (!user) return res.status(401).json({ success: false, message: "Unauthorized" });
    return res.status(200).json({
      success: true,
      user: { id: user.id, email: user.email, name: user.name || "", phone: user.phone || "" },
    });
  } catch {
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
