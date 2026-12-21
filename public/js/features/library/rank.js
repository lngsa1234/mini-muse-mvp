// Document search ranking (simple RAG: paragraph chunks ranked by TF-IDF keyword
// overlap). Pure: takes the documents as an argument, so the server agent
// (server/agent/tools/library.js) and the browser share it.
// A good place to experiment: embeddings, better chunking, citations.
import { toks } from "../../core/format.js";

function chunks(docs) {
  const out = [];
  for (const d of docs || []) {
    const paras = String(d.text || "").split(/\n\s*\n/); let buf = "";
    for (const p of paras) { if ((buf + p).length > 600 && buf) { out.push({ doc: d, text: buf.trim() }); buf = ""; } buf += p + "\n\n"; }
    if (buf.trim()) out.push({ doc: d, text: buf.trim() });
  }
  return out;
}

// Does this document look like a résumé? Real résumés rarely contain the word
// "résumé", so a keyword search for it misses them. Signals: the word in the
// title, or at least three résumé section headings plus contact details or
// dated roles. Pure and cheap: used by docs_search and plan_context.
const RESUME_WORDS = new Set(["resume", "cv", "curriculum", "vitae"]);
const SECTIONS = /^\s*(?:professional\s+)?(?:experience|work\s+(?:experience|history)|employment(?:\s+history)?|education|skills|technical\s+skills|summary|profile|objective|certifications?|projects|publications|awards|leadership)\s*:?\s*$/gim;
export function looksLikeResume(doc) {
  if (!doc) return false;
  if (toks(doc.title || "").some(w => RESUME_WORDS.has(w))) return true;
  const text = String(doc.text || "").slice(0, 20000);
  const sections = new Set((text.match(SECTIONS) || []).map(s => s.trim().toLowerCase().replace(/:$/, "")));
  const contact = /[\w.+-]+@[\w-]+\.[\w.]+/.test(text) || /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(text) || /linkedin\.com\//i.test(text);
  const dated = (text.match(/\b(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:(?:19|20)\d{2}|present|current|now)\b/gi) || []).length >= 2;
  return sections.size >= 3 && (contact || dated);
}

// "Résumé — Toast · Senior PM": written by tailor_resume for one job.
export const isTailored = doc => /^\s*r[ée]sum[ée]\s*[—–]/i.test(String(doc?.title || ""));

// The user's own résumé: the newest document that looks like one and wasn't
// tailored to a job. Dec 21: "Ling_Wang_General_Product Manager" has no word
// "résumé" in its title, so every job was scored against the newest file that
// did, a résumé tailored for Toast. A tailored one is used only when it's all there is.
export function masterResume(docs) {
  const cvs = (docs || []).filter(d => looksLikeResume(d) && !/cover\s*letter/i.test(d.title || ""));
  const newest = list => [...list].sort((a, b) => (Number(b.t) || 0) - (Number(a.t) || 0))[0] || null;
  return newest(cvs.filter(d => !isTailored(d))) || newest(cvs);
}

// Returns the top k passages: [{ doc_id, title, score, passage }]
// A query for "résumé" / "resume" / "CV" also finds documents that look like a
// résumé, with their first passage, even when the word never appears.
export function rankDocs(docs, query, k = 3) {
  const cs = chunks(docs), q = [...new Set(toks(query))];
  if (!cs.length || !q.length) return [];
  if (q.some(w => RESUME_WORDS.has(w))) {
    const found = rankWords(cs, q, k);
    const have = new Set(found.map(r => r.doc_id));
    const resumes = (docs || []).filter(d => !have.has(d.id) && looksLikeResume(d));
    const first = resumes.map(d => cs.find(c => c.doc === d)).filter(Boolean)
      .map(c => ({ doc_id: c.doc.id, title: c.doc.title, score: 1, passage: c.text, looks_like: "résumé" }));
    return [...first, ...found].slice(0, k);
  }
  return rankWords(cs, q, k);
}

function rankWords(cs, q, k) {
  const df = {}; const tf = cs.map(c => { const m = {}; for (const w of toks(c.doc.title + " " + c.text)) m[w] = (m[w] || 0) + 1; return m; });
  for (const w of q) df[w] = tf.filter(m => m[w]).length;
  return cs.map((c, i) => ({ c, score: q.reduce((s, w) => s + (tf[i][w] ? (1 + Math.log(tf[i][w])) * Math.log(1 + cs.length / df[w]) : 0), 0) }))
    .filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, k)
    .map(r => ({ doc_id: r.c.doc.id, title: r.c.doc.title, score: +r.score.toFixed(2), passage: r.c.text }));
}
