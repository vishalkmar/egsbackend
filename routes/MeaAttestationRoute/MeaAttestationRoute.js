const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
  
const express = require('express')
const { createMeaEnquiry,deleteMeaEnquiryById,getAllMeaEnquiries,getMeaEnquiryById,resendMeaEnquiryEmailsById,getMyMeaEnquiries,updateMeaEnquiryById } = require("../../controllers/MeaEnquiryController/MeaEnquiryController");

const router = express.Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");

// create + auto email user+admin (require login)
router.post("/mea-attestation/enquiry", limits.write, requireUser, validateSubmission("mea"), attachUserContact, createMeaEnquiry);

// get all
router.get("/mea-attestation/enquiry", requireAdmin, getAllMeaEnquiries);

// get current user's enquiries (requires auth)
router.get("/mea-attestation/enquiry/my", requireUser, getMyMeaEnquiries);

// get by id
router.get("/mea-attestation/enquiry/:id", requireAdmin, getMeaEnquiryById);

// update status & payment by id
router.patch("/mea-attestation/enquiry/:id", requireAdmin, updateMeaEnquiryById);

// delete by id
router.delete("/mea-attestation/enquiry/:id", requireAdmin, deleteMeaEnquiryById);

// manual resend email
router.post("/mea-attestation/enquiry/:id/resend-email", requireAdmin, resendMeaEnquiryEmailsById);

module.exports = router;
