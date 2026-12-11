/** HTML escaping for anything user-controlled that goes into email HTML */
const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const isSafeHttpUrl = (u) => /^https:\/\/[^\s"'<>]+$/i.test(String(u || ""));

/**
 * Returns a plain copy of a submission where every string is HTML-escaped.
 * `email` is kept as-is (it is validated and used as the recipient address);
 * document URLs that are not plain https links are replaced with "#".
 */
function safeEnquiry(raw) {
  const src = raw && typeof raw.toJSON === "function" ? raw.toJSON() : raw || {};
  const walk = (v, key) => {
    if (v === null || v === undefined) return v;
    if (v instanceof Date) return v;
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val, k);
      return out;
    }
    if (typeof v === "string") {
      if (key === "email") return v;
      if (key === "url") return isSafeHttpUrl(v) ? escapeHtml(v) : "#";
      return escapeHtml(v);
    }
    return v;
  };
  return walk(src);
}

module.exports = { escapeHtml, safeEnquiry, isSafeHttpUrl };
