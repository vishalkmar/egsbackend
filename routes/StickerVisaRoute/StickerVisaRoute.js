const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const { requireAdmin } = require("../../middleware/adminAuth");
const express = require('express')
const {
  createStickerVisa,
  deleteStickerVisaById,
  getAllStickerVisas,
  getStickerVisaById,
  resendStickerVisaEmailsById,
  getMyStickerVisas,
  updateStickerVisaById,
} = require("../../controllers/StickerVisaController/StickerVisaController");

const router = express.Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");

router.post("/sticker-visa/enquiry", limits.write, requireUser, validateSubmission("sticker_visa"), attachUserContact, createStickerVisa);
router.get("/sticker-visa/enquiry", requireAdmin, getAllStickerVisas);
router.get("/sticker-visa/enquiry/my", requireUser, getMyStickerVisas);
router.get("/sticker-visa/enquiry/:id", requireAdmin, getStickerVisaById);
router.patch("/sticker-visa/enquiry/:id", requireAdmin, updateStickerVisaById);
router.delete("/sticker-visa/enquiry/:id", requireAdmin, deleteStickerVisaById);
router.post("/sticker-visa/enquiry/:id/resend-email", requireAdmin, resendStickerVisaEmailsById);

module.exports = router;
