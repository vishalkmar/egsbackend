const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
const express = require('express')
const {
  createTranslation,
  deleteTranslationById,
  getAllTranslations,
  getTranslationById,
  resendTranslationEmailsById,
  getMyTranslations,
  updateTranslationById,
} = require("../../controllers/TranslationController/TranslationController");

const router = express.Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");

router.post("/translation/enquiry", limits.write, requireUser, validateSubmission("translation"), attachUserContact, createTranslation);
router.get("/translation/enquiry", requireAdmin, getAllTranslations);
router.get("/translation/enquiry/my", requireUser, getMyTranslations);
router.get("/translation/enquiry/:id", requireAdmin, getTranslationById);
router.patch("/translation/enquiry/:id", requireAdmin, updateTranslationById);
router.delete("/translation/enquiry/:id", requireAdmin, deleteTranslationById);
router.post("/translation/enquiry/:id/resend-email", requireAdmin, resendTranslationEmailsById);

module.exports = router;
