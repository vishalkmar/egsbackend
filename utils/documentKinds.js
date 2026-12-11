/**
 * Documents and passport copies share the `documents` table.
 * Passport copies are stored with index >= PASSPORT_INDEX_OFFSET, so no
 * schema change is needed. Document#kind exposes this as "document" | "passport".
 */
const PASSPORT_INDEX_OFFSET = 1000;

const toList = (value) => (Array.isArray(value) ? value.filter((d) => d && d.url) : []);

/** Re-indexes uploaded files on the server (client indexes are not trusted). */
const indexDocuments = (docs) => toList(docs).map((d, i) => ({ ...d, index: i + 1 }));
const indexPassports = (docs) =>
  toList(docs).map((d, i) => ({ ...d, index: PASSPORT_INDEX_OFFSET + i + 1 }));

const docKind = (index) => (Number(index) >= PASSPORT_INDEX_OFFSET ? "passport" : "document");

module.exports = { PASSPORT_INDEX_OFFSET, toList, indexDocuments, indexPassports, docKind };
