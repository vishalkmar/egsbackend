const nodemailer = require("nodemailer");

/*
 * nodemailer 7.x is used because the hosting runs Node 18 (nodemailer 10 needs Node 20+).
 * 7.x has known advisories. They are triggered by unusual address syntax (comments,
 * quotes, groups, ";", IDN tricks, nested arrays) or by features we never use
 * (raw messages, envelope.size, List-* headers, DKIM, OAuth2, jsonTransport).
 * The guard below lets only plain user@domain.tld addresses and plain strings reach
 * nodemailer, so none of those code paths can be hit.
 * Move back to nodemailer 10 once the server has Node 20+.
 */
const PLAIN_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;
const ADDRESS_FIELDS = ["from", "to", "cc", "bcc", "replyTo", "sender"];
const BLOCKED_FIELDS = ["raw", "envelope", "list", "dkim", "headers", "attachments", "alternatives", "icalEvent", "amp"];

const DISPLAY_NAME = /^[A-Za-z0-9 .&'-]{1,60}$/;

/**
 * Accepts "user@domain.tld" or, for the sender only, "Display Name <user@domain.tld>".
 * Returns {name, address} objects, which nodemailer uses as-is (its address-string
 * parser, where the 7.x advisories live, is never run on them).
 */
function plainAddressList(value, field) {
  const list = Array.isArray(value) ? value : String(value).split(",");
  if (list.length > 10) throw new Error(`mail: too many ${field} addresses`);
  return list.map((v) => {
    if (typeof v !== "string") throw new Error(`mail: ${field} must be plain text`);
    let raw = v.trim();
    let name = "";
    const named = raw.match(/^(.*)<([^<>]+)>$/);
    if (named && (field === "from" || field === "sender")) {
      name = named[1].trim().replace(/^"(.*)"$/, "$1");
      raw = named[2].trim();
      if (name && !DISPLAY_NAME.test(name)) throw new Error(`mail: blocked ${field} name`);
    }
    if (raw.length > 254 || !PLAIN_EMAIL.test(raw)) throw new Error(`mail: blocked ${field} address`);
    return { name, address: raw };
  });
}

function safeMessage(msg) {
  const out = { ...msg };
  for (const f of BLOCKED_FIELDS) if (out[f] !== undefined) throw new Error(`mail: ${f} is not allowed`);
  for (const f of ADDRESS_FIELDS) {
    if (out[f] === undefined || out[f] === null || out[f] === "") delete out[f];
    else {
      const list = plainAddressList(out[f], f);
      out[f] = f === "from" || f === "sender" ? list[0] : list;
    }
  }
  if (!out.to) throw new Error("mail: no recipient");
  out.subject = String(out.subject || "").replace(/[\r\n\t]+/g, " ").slice(0, 200);
  if (out.text !== undefined) out.text = String(out.text);
  if (out.html !== undefined) out.html = String(out.html);
  return out;
}

// Explicit SMTP config (more reliable on shared hosting than `service: "gmail"`).
// Port 465 + secure:true tends to work even when 587 STARTTLS is filtered.
const getTransporter = () => {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || "true") === "true",
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
    // never let message content read local files or fetch URLs (SSRF / file read)
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const send = transporter.sendMail.bind(transporter);
  transporter.sendMail = (msg) => send(safeMessage(msg)); // every email passes the guard
  return transporter;
};

const sendOtpEmail = async ({ to, otp }) => {
  const transporter = getTransporter();
  const from = process.env.EMAIL_FROM || process.env.EMAIL_USER;

  await transporter.sendMail({
    from,
    to,
    subject: "Your EGS Group verification code",
    text: `Your verification code is ${otp}. It expires in 10 minutes. Never share it with anyone.`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height:1.6">
        <h2>Your verification code</h2>
        <p>Your code is:</p>
        <div style="font-size:24px; font-weight:700; letter-spacing:3px">${otp}</div>
        <p>This code expires in 10 minutes. EGS Group will never ask you for it. If you did not request it, ignore this email.</p>
      </div>
    `,
  });
};

/** Generic security code email (admin login, security changes) */
const sendCodeEmail = async ({ to, code, purposeText, warning }) => {
  const transporter = getTransporter();
  const from = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const safePurpose = String(purposeText || "verification").replace(/[<>&"']/g, "");
  const warn = String(warning || "If this was not you, change the admin password immediately.").replace(/[<>&"']/g, "");
  await transporter.sendMail({
    from,
    to,
    subject: `EGS Group security code (${safePurpose})`,
    text: `Your security code for ${safePurpose} is ${code}. It expires in 10 minutes. ${warn}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height:1.6">
        <h2>Security code</h2>
        <p>Requested for: <b>${safePurpose}</b></p>
        <div style="font-size:24px; font-weight:700; letter-spacing:3px">${code}</div>
        <p>This code expires in 10 minutes. ${warn}</p>
      </div>
    `,
  });
};

module.exports = { sendOtpEmail, sendCodeEmail, getTransporter };
