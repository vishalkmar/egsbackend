const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
const express = require('express')
const { createPccLegalization, deletePccLegalizationById, getAllPccLegalizations, getPccLegalizationById, resendPccLegalizationEmailsById, getMyPccLegalizations, updatePccLegalizationById } = require("../../controllers/PccLegalizationController/PccLegalizationController");

const router = express.Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");

// create + auto email user+admin (require login)
router.post("/pcc-legalization/enquiry", limits.write, requireUser, validateSubmission("pcc"), attachUserContact, createPccLegalization);

// get all
router.get("/pcc-legalization/enquiry", requireAdmin, getAllPccLegalizations);

// get current user's enquiries (requires auth)
router.get("/pcc-legalization/enquiry/my", requireUser, getMyPccLegalizations);

// get by id
router.get("/pcc-legalization/enquiry/:id", requireAdmin, getPccLegalizationById);

// update status & payment by id
router.patch("/pcc-legalization/enquiry/:id", requireAdmin, updatePccLegalizationById);

// delete by id
router.delete("/pcc-legalization/enquiry/:id", requireAdmin, deletePccLegalizationById);

// manual resend email
router.post("/pcc-legalization/enquiry/:id/resend-email", requireAdmin, resendPccLegalizationEmailsById);

module.exports = router;
