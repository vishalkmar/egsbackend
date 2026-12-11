const { Op } = require("sequelize");
const { DummyTicket } = require("../../models");

const MAX_TRAVELLERS = 10;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

/**
 * Dummy ticket request (one submission):
 * tripType, destination, departureDate, returnDate (round trip), travellers.
 */
const createDummyTicket = async (req, res) => {
  try {
    const data = req.body || {};
    const tripType = data.tripType === "roundTrip" ? "roundTrip" : "oneWay";
    const travellers = Number(data.travellers);
    const destination = String(data.destination || "").trim();

    const errors = [];
    if (!data.email || !data.mobile) errors.push("Email and mobile are required");
    if (!destination) errors.push("Destination country is required");
    if (!isDay(data.departureDate)) errors.push("Departure date is required");
    if (tripType === "roundTrip") {
      if (!isDay(data.returnDate)) errors.push("Return date is required");
      else if (data.returnDate < data.departureDate) errors.push("Return date cannot be before departure date");
    }
    if (!Number.isInteger(travellers) || travellers < 1 || travellers > MAX_TRAVELLERS) {
      errors.push(`No. of travellers must be between 1 and ${MAX_TRAVELLERS}`);
    }
    if (errors.length) return res.status(400).json({ success: false, message: errors[0], errors });

    const returnDate = tripType === "roundTrip" ? data.returnDate : "";
    const submission = await DummyTicket.create({
      userId: req.user?.id || null,
      name: data.name || "",
      email: data.email,
      mobile: data.mobile,
      destination,
      departureDate: data.departureDate,
      returnDate,
      tripType,
      paxes: [{ tripType, destination, departureDate: data.departureDate, returnDate, travellers }],
      paxCount: travellers,
      amountPerPax: 0,
      totalAmount: 0,
      submittedAt: data.submittedAt ? new Date(data.submittedAt) : new Date(),
      tracking: data.tracking || {},
    });

    return res.json({ success: true, item: submission, message: "Dummy ticket submitted" });
  } catch (err) {
    console.error("Create dummy ticket error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const getAllDummyTickets = async (req, res) => {
  try {
    const q = req.query || {};
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 20));
    const offset = (page - 1) * limit;

    const where = {};
    if (q.status) where.status = q.status;
    if (q.payment) where.payment = q.payment;
    if (q.search) {
      const term = `%${String(q.search).toLowerCase()}%`;
      where[Op.or] = [
        { email: { [Op.like]: term } },
        { name: { [Op.like]: term } },
        { mobile: { [Op.like]: term } },
        { destination: { [Op.like]: term } },
      ];
    }

    const { rows, count } = await DummyTicket.findAndCountAll({
      where,
      order: [["createdAt", "DESC"]],
      limit,
      offset,
    });

    return res.json({
      success: true,
      items: rows,
      pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) },
    });
  } catch (err) {
    console.error("Get dummy tickets error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const updateDummyTicket = async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body || {};
    const item = await DummyTicket.findByPk(id);
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    const ALLOWED = ["status", "payment", "name", "email", "mobile", "destination", "departureDate", "returnDate", "tripType", "paxCount"];
    const safe = {};
    for (const k of ALLOWED) {
      if (Object.prototype.hasOwnProperty.call(updates, k)) safe[k] = updates[k];
    }

    await item.update(safe);
    return res.json({ success: true, item });
  } catch (err) {
    console.error("Update dummy ticket error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const deleteDummyTicket = async (req, res) => {
  try {
    const { id } = req.params;
    const item = await DummyTicket.findByPk(id);
    if (!item) return res.status(404).json({ success: false, message: "Not found" });
    await item.destroy();
    return res.json({ success: true, message: "Deleted" });
  } catch (err) {
    console.error("Delete dummy ticket error:", err?.name || "Error", err?.code || "");
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = { createDummyTicket, getAllDummyTickets, updateDummyTicket, deleteDummyTicket };
