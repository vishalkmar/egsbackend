/**
 * Strict input validation for every user submission (zod).
 *  - Unknown fields are dropped (no mass assignment: userId, status, payment... can't be sent).
 *  - Text is length-limited and stripped of control characters.
 *  - Files must be https URLs on our Cloudinary account, allowed types only, max 5 MB,
 *    and are re-indexed on the server (clients can't fake "passport" files).
 *  - submittedAt / enquiryDate are always set by the server.
 */
const { z } = require("zod");

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DOCS = 20;
const MAX_TRAVELLERS = 10;
const MIME = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];

const cloudName = () => String(process.env.CLOUDINARY_CLOUD_NAME || "").trim();
function isOurCloudinaryUrl(u) {
  let url;
  try {
    url = new URL(String(u));
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com" || url.username || url.password || url.port) return false;
  const [, account, resource, kind] = url.pathname.split("/");
  // portal uploads (incl. PDFs) are "image" resources; raw/video uploads are not accepted
  if (resource !== "image" || kind !== "upload") return false;
  return cloudName() ? account === cloudName() : /^[a-z0-9_-]{2,64}$/i.test(account || "");
}

// letters, digits, punctuation commonly used in names/places; no <, >, control chars
const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();
const text = (min, max) => z.string().transform(clean).pipe(z.string().min(min).max(max));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date").refine((v) => !Number.isNaN(new Date(v).getTime()), "Invalid date");
const count = (max) => z.coerce.number().int().min(1).max(max);

const fileSchema = z
  .object({
    url: z.string().max(1000).refine(isOurCloudinaryUrl, "File must be uploaded through the portal"),
    originalName: z
      .string()
      .max(255)
      .transform((n) => clean(n).replace(/[\\/:*?"|]/g, "_").slice(0, 200) || "file"),
    mimeType: z.string().toLowerCase().refine((m) => MIME.includes(m), "Only PDF, JPG, PNG or WEBP files are allowed"),
    size: z.coerce.number().int().min(1).max(MAX_FILE_BYTES, "Each file must be 5 MB or smaller"),
  })
  .passthrough()
  .transform(({ url, originalName, mimeType, size }) => ({ url, originalName, mimeType, size }));

const files = (min, max) => z.array(fileSchema).min(min).max(max);
const reindex = (list) => (list || []).map((d, i) => ({ ...d, index: i + 1 }));

const tracking = z
  .object({ pageUrl: z.string().max(500).optional(), userAgent: z.string().max(300).optional() })
  .partial()
  .optional()
  .transform((t) => ({ pageUrl: clean(t?.pageUrl || "").slice(0, 500), userAgent: clean(t?.userAgent || "").slice(0, 300) }));

const nowFields = () => {
  const now = new Date();
  return { submittedAt: now.toISOString(), enquiryDate: now.toISOString().slice(0, 10) };
};

const schemas = {
  mea: z
    .object({
      paxes: z
        .array(
          z.object({
            paxNo: z.any().optional(),
            country: text(2, 80),
            docCategory: text(2, 120),
            docType: text(2, 120),
            noOfDocuments: count(MAX_DOCS),
            documents: files(1, MAX_DOCS),
            passports: files(1, MAX_DOCS),
          })
        )
        .length(1),
      tracking,
    })
    .transform((b) => ({
      ...b,
      paxes: b.paxes.map(({ paxNo, ...p }) => ({ ...p, documents: reindex(p.documents), passports: p.passports })),
      ...nowFields(),
    })),

  pcc: z
    .object({
      paxes: z
        .array(
          z.object({
            paxNo: z.any().optional(),
            country: text(2, 80),
            noOfDocuments: count(MAX_DOCS),
            documents: files(1, MAX_DOCS),
            passports: files(0, MAX_DOCS).optional().default([]),
          })
        )
        .length(1),
      tracking,
    })
    .transform((b) => ({ ...b, paxes: b.paxes.map(({ paxNo, ...p }) => ({ ...p, documents: reindex(p.documents) })), ...nowFields() })),

  hrd: z
    .object({
      paxes: z
        .array(z.object({ paxNo: z.any().optional(), state: text(2, 80), docCount: count(MAX_DOCS), documents: files(1, MAX_DOCS) }))
        .length(1),
      tracking,
    })
    .transform((b) => ({ ...b, paxes: b.paxes.map(({ paxNo, ...p }) => ({ ...p, documents: reindex(p.documents) })), ...nowFields() })),

  translation: z
    .object({
      sourceLanguage: text(2, 80),
      targetLanguage: text(2, 80),
      selectedDocType: text(2, 120),
      noOfDocuments: count(MAX_DOCS),
      documents: files(1, MAX_DOCS),
      requests: z.any().optional(),
      enquiryDate: z.any().optional(),
      submittedAt: z.any().optional(),
      tracking,
    })
    .transform(({ requests, ...b }) => ({ ...b, documents: reindex(b.documents), ...nowFields() })),

  sticker_visa: z
    .object({
      country: text(2, 80).optional(),
      visaType: text(2, 120),
      noOfDays: z.coerce.number().int().min(1).max(3650),
      documents: files(0, MAX_DOCS).optional().default([]),
      enquiryDate: z.any().optional(),
      submittedAt: z.any().optional(),
      tracking,
    })
    .transform((b) => ({ ...b, documents: reindex(b.documents), ...nowFields() })),

  insurance: z
    .object({
      destination: text(2, 80),
      travelDate: day,
      returnDate: day,
      travellers: count(MAX_TRAVELLERS),
      passports: files(1, MAX_TRAVELLERS),
      submittedAt: z.any().optional(),
      tracking,
    })
    .transform((b) => ({ ...b, ...nowFields() })),

  dummy_ticket: z
    .object({
      tripType: z.enum(["oneWay", "roundTrip"]),
      destination: text(2, 80),
      departureDate: day,
      returnDate: z.union([day, z.literal("")]).optional().default(""),
      travellers: count(MAX_TRAVELLERS),
      submittedAt: z.any().optional(),
      tracking,
    })
    .transform((b) => ({ ...b, ...nowFields() })),
};

/** Express middleware: validates + replaces req.body with the clean version */
const validateSubmission = (type) => (req, res, next) => {
  const r = schemas[type].safeParse(req.body || {});
  if (!r.success) {
    const issue = r.error.issues[0];
    return res.status(400).json({ success: false, message: issue?.message && !/^(Invalid input|Expected)/.test(issue.message) ? issue.message : "Please check the form and try again." });
  }
  req.body = r.data;
  next();
};

module.exports = { validateSubmission, isOurCloudinaryUrl, schemas };
