const { validateSubmission } = require("../../security/validate");
const { limits } = require("../../security/http");
const router = require("express").Router();
const { requireUser } = require("../../middleware/userAuth");
const { attachUserContact } = require("../../middleware/attachUserContact");
const { requireAdmin } = require("../../middleware/adminAuth");
const {
  createDummyTicket,
  getAllDummyTickets,
  updateDummyTicket,
  deleteDummyTicket,
} = require("../../controllers/DummyTicketController/DummyTicketController");

router.post("/create", limits.write, requireUser, validateSubmission("dummy_ticket"), attachUserContact, createDummyTicket);
router.get("/", requireAdmin, getAllDummyTickets);
router.patch("/:id", requireAdmin, updateDummyTicket);
router.delete("/:id", requireAdmin, deleteDummyTicket);

module.exports = router;
