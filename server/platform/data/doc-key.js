/*
 * What makes two Library documents "the same". Each document gets one key, and
 * the database keeps keys unique per user (documents_user_key).
 *   - Saved text: a fingerprint (SHA-256) of its words. The title isn't part of
 *     it, so a renamed copy is still a copy, and a new version of a file with
 *     the same name isn't one.
 *   - A résumé tailored for a job: its "Résumé — Company · Role" title, so each
 *     job has one and a rewrite replaces it.
 */
import { createHash } from "node:crypto";

// Spacing, capitals and how a character is encoded don't make it a new document.
const clean = s => String(s || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

export const textKey = text => "text:" + createHash("sha256").update(clean(text)).digest("hex");
export const tailoredKey = title => "tailored:" + clean(title).normalize("NFD").replace(/[^\p{L}\p{N}]+/gu, "");

// The key for a document saved before keys existed.
const TAILORED = /^\s*r[ée]sum[ée]\s*[—–][^·]+·\s*\S/i;
export const keyFor = doc => TAILORED.test(String(doc?.title || "").normalize("NFC")) ? tailoredKey(doc.title) : textKey(doc?.text);
