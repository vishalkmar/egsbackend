const { limits } = require("../../security/http");
const router = require("express").Router();
const { sendContactEmail } = require("../../controllers/contactFormController/sendContactEmaiController");

router.post("/sendcontactemail", limits.contact, sendContactEmail);

module.exports = router;
