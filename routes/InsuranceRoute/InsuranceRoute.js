const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
const router = require("express").Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");
const {
  createInsurance,
  getAllInsurance,
  getMyInsurance,
  getInsuranceById,
  updateInsuranceById,
  deleteInsuranceById,
} = require("../../controllers/InsuranceController/InsuranceController");

router.post("/insurance/enquiry", limits.write, requireUser, validateSubmission("insurance"), attachUserContact, createInsurance);
router.post("/enquiry", limits.write, requireUser, validateSubmission("insurance"), attachUserContact, createInsurance);
router.get("/insurance/enquiry", requireAdmin, getAllInsurance);
router.get("/enquiry", requireAdmin, getAllInsurance);
router.get("/insurance/enquiry/my", requireUser, getMyInsurance);
router.get("/enquiry/my", requireUser, getMyInsurance);
router.get("/insurance/enquiry/:id", requireAdmin, getInsuranceById);
router.get("/enquiry/:id", requireAdmin, getInsuranceById);
router.patch("/insurance/enquiry/:id", requireAdmin, updateInsuranceById);
router.patch("/enquiry/:id", requireAdmin, updateInsuranceById);
router.delete("/insurance/enquiry/:id", requireAdmin, deleteInsuranceById);
router.delete("/enquiry/:id", requireAdmin, deleteInsuranceById);

module.exports = router;
