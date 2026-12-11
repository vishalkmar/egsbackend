/**
 * Account deletion (Google Play requires it in the app and on the web).
 *
 * Flow:
 *  1. A logged-in user asks for a code. The code is emailed to their own address.
 *  2. The user sends the code plus the word DELETE. The account is then removed.
 * The code is single use, expires in 10 minutes and allows 5 tries.
 *
 * What is removed: the login account (name, email, phone), all sessions and
 * all login codes.
 * What is kept: applications already submitted. They are unlinked from the
 * account and kept for legal and record-keeping duties, as the privacy policy
 * and the delete-account page explain. Staff can erase them on request.
 */
const { z } = require("zod");
const { User, UserOtp, AuthOtp, SUBMISSION_MODELS, sequelize } = require("../../models");
const { issueCode, consumeCode, maskEmail } = require("../../security/codes");
const { revokeAll, clearAuthCookies } = require("../../security/sessions");
const { isReviewEmail, checkReviewCode } = require("../../security/reviewAccount");

const deleteSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/, "Code must be 6 digits"),
    confirm: z.literal("DELETE", { message: 'Type DELETE to confirm' }),
  })
  .strict();

const subjectOf = (id) => `user:${id}`;
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message });

exports.requestDeleteCode = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id);
    if (!user) return bad(res, "Unauthorized", 401);
    // the review account confirms with its fixed code, so no email is sent
    if (!isReviewEmail(user.email)) {
      await issueCode({ subject: subjectOf(user.id), purpose: "delete_account", sentTo: user.email });
    }
    return res.status(200).json({ success: true, sentTo: maskEmail(user.email), expiresInSec: 600 });
  } catch (err) {
    console.error("[account] delete code failed:", err?.name, err?.code);
    return bad(res, "Server error", 500);
  }
};

exports.deleteAccount = async (req, res) => {
  const parsed = deleteSchema.safeParse(req.body || {});
  if (!parsed.success) return bad(res, parsed.error.issues[0]?.message || "Invalid input");

  try {
    const user = await User.findByPk(req.user.id);
    if (!user) return bad(res, "Unauthorized", 401);

    const ok = isReviewEmail(user.email)
      ? checkReviewCode(parsed.data.code)
      : Boolean(await consumeCode({ subject: subjectOf(user.id), purpose: "delete_account", code: parsed.data.code }));
    if (!ok) return bad(res, "Invalid or expired code. Please request a new code.");

    const userId = user.id;
    const email = user.email;
    await sequelize.transaction(async (transaction) => {
      for (const Model of Object.values(SUBMISSION_MODELS)) {
        await Model.update({ userId: null }, { where: { userId }, transaction });
      }
      await UserOtp.destroy({ where: { email }, transaction });
      await AuthOtp.destroy({ where: { subject: subjectOf(userId) }, transaction });
      await user.destroy({ transaction });
    });
    await revokeAll("user", userId, { reason: "account_deleted" });

    clearAuthCookies(res, "user");
    return res.status(200).json({ success: true, message: "Your account has been deleted." });
  } catch (err) {
    console.error("[account] delete failed:", err?.name, err?.code);
    return bad(res, "Server error", 500);
  }
};
