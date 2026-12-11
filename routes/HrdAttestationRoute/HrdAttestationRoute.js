const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
const router = require("express").Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");

const {
  createHrd,
  deleteHrdById,
  getAllHrds,
  getHrdById,
  resendHrdEmailsById,
  getMyHrds,
  updateHrdById,
} = require("../../controllers/HrdAttestationController/HrdAttestationController");

router.post("/hrd-attestation/enquiry", limits.write, requireUser, validateSubmission("hrd"), attachUserContact, createHrd);
router.get("/hrd-attestation/enquiry", requireAdmin, getAllHrds);
router.get("/hrd-attestation/enquiry/my", requireUser, getMyHrds);
router.get("/hrd-attestation/enquiry/:id", requireAdmin, getHrdById);
router.patch("/hrd-attestation/enquiry/:id", requireAdmin, updateHrdById);
router.delete("/hrd-attestation/enquiry/:id", requireAdmin, deleteHrdById);
router.post("/hrd-attestation/enquiry/:id/resend-email", requireAdmin, resendHrdEmailsById);

module.exports = router;