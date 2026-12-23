/*
 * The user's résumés in the Library: their own, and the ones tailored for a job
 * ("Résumé — Company · Role").
 */

import { isResumeTitle } from "../../../public/js/features/jobs/tailor.js";
import { looksLikeResume, isTailored, masterResume, rankDocs } from "../../../public/js/features/library/rank.js";

// Every résumé's text, the original ones first (they hold the contact header
// the user wrote), then tailored ones ("Résumé — Company · Role").
export function resumeTexts(docs) {
  const cvs = (docs || []).filter(d => (isResumeTitle(d.title) || looksLikeResume(d)) && d.text);
  return [...cvs.filter(d => !isTailored(d)), ...cvs.filter(isTailored)].map(d => d.text);
}
// The résumé to fill an application from: the one tailored for this job, else
// the newest other résumé in the Library.
export function pickResume(docs, job) {
  const cvs = (docs || []).filter(d => isResumeTitle(d.title) || looksLikeResume(d));
  const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const forJob = job && norm(job.company).length >= 3 ? cvs.filter(d => norm(d.title).includes(norm(job.company))) : [];
  const own = job && tailoredDoc(cvs, job);
  if (own) return own;
  const newest = list => [...list].sort((a, b) => (b.t || b.created_at || 0) > (a.t || a.created_at || 0) ? 1 : -1)[0];
  // Never another job's tailored résumé (Dec 15: Conviva got "Ling Wang
  // Resume - Toast.pdf"): with none for this job, the original résumé.
  return newest(forJob.filter(d => !job.role || !/·/.test(d.title || ""))) || newest(cvs.filter(d => !isTailored(d))) || null;
}
// The résumé already tailored for this job: same company and, when both name a
// role, mostly the same role (two openings at one company need two résumés).
export function tailoredDoc(docs, job) {
  const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""), w = s => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(x => x.length > 1);
  if (n(job?.company).length < 3) return null;
  const sameRole = role => { const a = w(role), b = new Set(w(job.role)); return !a.length || !b.size || n(role) === n(job.role) || a.filter(x => b.has(x)).length / Math.max(a.length, b.size) >= 0.6; };
  return (docs || []).filter(d => { const m = String(d.title || "").match(/^R[ée]sum[ée]\s*[—–]\s*([^·]+?)\s*(?:·\s*(.+))?$/); return m && n(m[1]) === n(job.company) && sameRole(m[2]); })
    .sort((a, b) => ((b.t || b.created_at || 0) > (a.t || a.created_at || 0) ? 1 : -1))[0] || null;
}
// The companies this chat and the tracker are about.
export const tailoredFor = doc => { const m = String(doc?.title || "").match(/^R[ée]sum[ée]\s*[—–]\s*([^·]+?)\s*·\s*(.+)$/); return m ? { company: m[1].trim(), role: m[2].trim() } : null; };
// The user's own résumé from the Library (never one tailored for another job), else the best search match.
export function findResume(docs) {
  const own = masterResume(docs);
  if (own) return own;
  const hit = rankDocs(docs, "résumé resume experience education skills", 1)[0];
  return hit ? docs.find(d => d.id === hit.doc_id) || null : null;
}
