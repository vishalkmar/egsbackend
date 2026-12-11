const { Insurance } = require("../../models");
const {
  createSubmission,
  listSubmissions,
  getSubmissionById,
  updateSubmissionStatus,
  updateSubmissionFields,
  deleteSubmission,
} = require("../../utils/submissionService");
const { toList, indexPassports } = require("../../utils/documentKinds");

const SUBMISSION_TYPE = "insurance";

const MAX_TRAVELLERS = 10;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1;

/**
 * Travel insurance request (one submission):
 * destination, travelDate (start), returnDate (end), travellers,
 * passports[] — one passport copy per traveller (mandatory).
 */
const createInsurance = async (req, res) => {
  try {
    const data = req.body || {};
    const travellers = Number(data.travellers);
    const passports = toList(data.passports);

    const errors = [];
    if (!data.email || !data.phone) errors.push("Email and phone are required");
    if (!String(data.destination || "").trim()) errors.push("Destination country is required");
    if (!isDay(data.travelDate)) errors.push("Start date is required");
    if (!isDay(data.returnDate)) errors.push("End date is required");
    if (isDay(data.travelDate) && isDay(data.returnDate) && data.returnDate < data.travelDate) {
      errors.push("End date cannot be before start date");
    }
    if (!Number.isInteger(travellers) || travellers < 1 || travellers > MAX_TRAVELLERS) {
      errors.push(`No. of travellers must be between 1 and ${MAX_TRAVELLERS}`);
    }
    if (passports.length !== travellers) errors.push("Upload one passport copy for each traveller");
    if (errors.length) return res.status(400).json({ success: false, message: errors[0], errors });

    const payload = {
      userId: req.user?.id || null,
      name: data.name || "",
      email: data.email,
      phone: data.phone,
      insuranceType: "Travel Insurance",
      travelDate: data.travelDate,
      returnDate: data.returnDate,
      tripDuration: String(daysBetween(data.travelDate, data.returnDate)),
      destination: String(data.destination).trim(),
      specialRequirements: "",
      enquiryDate: new Date().toISOString().split("T")[0],
      submittedAt: data.submittedAt ? new Date(data.submittedAt) : new Date(),
      tracking: { ...(data.tracking || {}), travellers },
    };

    const submission = await createSubmission({
      Model: Insurance,
      submissionType: SUBMISSION_TYPE,
      payload,
      documentsInput: indexPassports(passports),
      actor: { role: req.user ? "user" : "system", email: data.email },
    });

    const item = await getSubmissionById({ Model: Insurance, id: submission.id });
    return res.json({ success: true, item, items: [item], message: "Insurance enquiry received" });
  } catch (err) {
    console.error("Create insurance error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const getAllInsurance = async (req, res) => {
  try {
    const result = await listSubmissions({
      Model: Insurance,
      req,
      includeDocs: true,
      searchFields: ["email", "name", "phone", "destination", "insurance_type"],
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error("Get insurance error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const getMyInsurance = async (req, res) => {
  try {
    const result = await listSubmissions({
      Model: Insurance,
      req,
      userId: req.user?.id,
      includeDocs: true,
      searchFields: ["email", "name", "phone", "destination"],
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error("Get my insurance error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const getInsuranceById = async (req, res) => {
  try {
    const item = await getSubmissionById({ Model: Insurance, id: req.params.id, withHistory: true });
    if (!item) return res.status(404).json({ success: false, message: "Not found" });
    return res.json({ success: true, item });
  } catch (err) {
    console.error("Get insurance by id error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const updateInsuranceById = async (req, res) => {
  try {
    const updates = req.body || {};
    if (updates.status) {
      const updatedStatus = await updateSubmissionStatus({
        Model: Insurance,
        submissionType: SUBMISSION_TYPE,
        id: req.params.id,
        newStatus: updates.status,
        note: updates.note,
        actor: { role: req.admin ? "admin" : "user", email: req.admin?.email || req.user?.email },
      });
      if (!updatedStatus) return res.status(404).json({ success: false, message: "Not found" });
    }
    const updated = await updateSubmissionFields({ Model: Insurance, id: req.params.id, updates });
    if (!updated) return res.status(404).json({ success: false, message: "Not found" });
    const hydrated = await getSubmissionById({ Model: Insurance, id: req.params.id, withHistory: true });
    return res.json({ success: true, item: hydrated });
  } catch (err) {
    console.error("Update insurance error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const deleteInsuranceById = async (req, res) => {
  try {
    const ok = await deleteSubmission({ Model: Insurance, submissionType: SUBMISSION_TYPE, id: req.params.id });
    if (!ok) return res.status(404).json({ success: false, message: "Not found" });
    return res.json({ success: true, message: "Deleted" });
  } catch (err) {
    console.error("Delete insurance error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  createInsurance,
  getAllInsurance,
  getMyInsurance,
  getInsuranceById,
  updateInsuranceById,
  deleteInsuranceById,
};
