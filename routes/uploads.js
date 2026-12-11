/**
 * File uploads go through our server, so Cloudinary settings never reach the browser.
 *
 *   POST /api/uploads
 *   Content-Type: application/octet-stream   (the file's bytes)
 *   X-File-Name: <encodeURIComponent(name)>
 *
 * Rules:
 *  - Logged-in users only, with its own rate limit.
 *  - Max 5 MB per file.
 *  - The real file type is read from the file's own bytes (the browser's label is not
 *    trusted). Allowed: PDF, JPEG, PNG, WEBP.
 *  - Stored on our Cloudinary account with a SIGNED upload: CLOUDINARY_CLOUD_NAME,
 *    CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in the backend env. The secret never
 *    leaves the server, and no public upload preset is needed.
 *    Fallback: an unsigned CLOUDINARY_UPLOAD_PRESET, if no key/secret is set.
 */
const crypto = require("crypto");
const express = require("express");
const router = express.Router();
const { requireUser } = require("../middleware/userAuth");
const { limits } = require("../security/http");

const MAX_BYTES = 5 * 1024 * 1024;
const FOLDER = "egs-documents";

/** Cloudinary signature: sha1 of the sorted params + API secret */
function sign(params, secret) {
  const base = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  return crypto.createHash("sha1").update(base + secret).digest("hex");
}

function sniff(buf) {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

function cleanName(raw, ext) {
  let name = "";
  try {
    name = decodeURIComponent(String(raw || ""));
  } catch {
    name = "";
  }
  name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) name = `document.${ext}`;
  return name;
}

router.post(
  "/",
  limits.upload,
  requireUser,
  express.raw({ type: "application/octet-stream", limit: MAX_BYTES }),
  async (req, res) => {
    const cloud = String(process.env.CLOUDINARY_CLOUD_NAME || "").trim();
    const apiKey = String(process.env.CLOUDINARY_API_KEY || "").trim();
    const apiSecret = String(process.env.CLOUDINARY_API_SECRET || "").trim();
    const preset = String(process.env.CLOUDINARY_UPLOAD_PRESET || "").trim();
    const signed = Boolean(apiKey && apiSecret);
    if (!cloud || (!signed && !preset)) {
      console.error("[upload] Cloudinary is not configured on the server");
      return res.status(503).json({ success: false, message: "File upload is not available right now. Please try again later." });
    }

    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return res.status(400).json({ success: false, message: "Please choose a file." });
    const kind = sniff(buf);
    if (!kind) return res.status(415).json({ success: false, message: "Only PDF, JPG, PNG or WEBP files are allowed." });
    const originalName = cleanName(req.get("x-file-name"), kind.ext);

    try {
      const form = new FormData();
      form.append("file", new Blob([buf], { type: kind.mime }), originalName);
      if (signed) {
        const params = { folder: FOLDER, timestamp: Math.floor(Date.now() / 1000) };
        form.append("folder", params.folder);
        form.append("timestamp", String(params.timestamp));
        form.append("api_key", apiKey);
        form.append("signature", sign(params, apiSecret));
      } else {
        form.append("upload_preset", preset);
      }
      const r = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/image/upload`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      const data = await r.json().catch(() => ({}));
      const url = String(data?.secure_url || "");
      if (!r.ok || !url.startsWith(`https://res.cloudinary.com/${cloud}/image/upload/`)) {
        console.error("[upload] cloudinary rejected the file:", r.status, String(data?.error?.message || "").slice(0, 120));
        return res.status(502).json({ success: false, message: "Upload failed. Please try again." });
      }
      return res.status(201).json({ success: true, file: { url, originalName, mimeType: kind.mime, size: buf.length } });
    } catch (err) {
      console.error("[upload] failed:", err?.name, err?.code);
      return res.status(502).json({ success: false, message: "Upload failed. Please try again." });
    }
  }
);

// body too large / wrong type from express.raw
router.use((err, req, res, next) => {
  if (err?.type === "entity.too.large") return res.status(413).json({ success: false, message: "File is too large (max 5 MB)." });
  return next(err);
});

module.exports = router;
