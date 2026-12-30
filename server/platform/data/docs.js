/*
 * Document request handlers, shared by the local Express server
 * (server/index.js) and the Vercel Node functions (api/docs/*). Each handler
 * is framework-agnostic: it takes a userId plus already-parsed input and
 * returns { status, json }.
 *
 * A document is either pasted text ({ title, text }) or an uploaded file
 * ({ title?, filename, contentType, dataBase64 }). For uploaded files we
 * extract the text and store only that in Postgres for search; the original
 * file is not retained.
 */
import { listDocs, createDoc, saveTailoredDoc, deleteDoc } from "./db.js";
import { extractText } from "../documents/extract.js";

// Base64 inflates ~33%; keep files well under Vercel's ~4.5MB request limit.
const MAX_BYTES = 3 * 1024 * 1024;
const TEXT_CAP = 60000;

// 201 with the new document, or 200 with the one that already has this text.
const saved = ({ existing, ...doc }) => existing ? { status: 200, json: { doc, existing: true } } : { status: 201, json: { doc } };

const err = (status, message) => ({ status, json: { error: message } });

export async function handleList(userId) {
  return { status: 200, json: { docs: await listDocs(userId) } };
}

// db is injectable so the browser-test server can store into its in-memory repo.
export async function handleCreate(userId, body, db = { createDoc }) {
  body = body || {};
  const title = String(body.title || "").trim();

  // Pasted text document (no file attached).
  if (body.dataBase64 == null) {
    const text = String(body.text || "").trim();
    if (!title) return err(400, "title is required");
    if (!text) return err(400, "text is required");
    const doc = await db.createDoc(userId, { title, text: text.slice(0, TEXT_CAP) });
    return saved(doc);
  }

  // Uploaded file.
  let buffer;
  try { buffer = Buffer.from(String(body.dataBase64), "base64"); }
  catch { return err(400, "file could not be decoded"); }
  if (!buffer.length) return err(400, "file is empty");
  if (buffer.length > MAX_BYTES) return err(413, "file is too large (max 3MB)");

  const filename = String(body.filename || "upload");
  const contentType = String(body.contentType || "application/octet-stream");
  const fileTitle = title || filename.replace(/\.[^.]+$/, "") || filename;

  // We keep only the extracted text, so a file we can't read is of no use.
  const text = await extractText(buffer, contentType, filename);
  if (!text.trim()) return err(422, "no readable text could be extracted from this file");

  const doc = await db.createDoc(userId, {
    title: fileTitle,
    text,
    contentType,
    size: buffer.length
  });
  return saved(doc);
}

// The résumé written for one job (tailor_resume): replaces that job's last one.
export async function handleSaveTailored(userId, { title, text }) {
  return { status: 200, json: { doc: await saveTailoredDoc(userId, { title, text: String(text).slice(0, TEXT_CAP) }) } };
}

export async function handleDelete(userId, id) {
  const removed = await deleteDoc(userId, String(id));
  if (!removed) return err(404, "no such document");
  return { status: 200, json: { removed: removed.title } };
}
