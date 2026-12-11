const nodemailer = require("nodemailer");

// Explicit SMTP config (more reliable on shared hosting than `service: "gmail"`).
// Port 465 + secure:true tends to work even when 587 STARTTLS is filtered.
const getTransporter = () => {
  return nodemailer.createTransport({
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
