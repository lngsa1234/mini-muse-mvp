/*
 * What the user's answers to application questions leave behind: facts in
 * memory ("Application answer — …"), and blanks in their Application profile.
 */

import { cleanProfile } from "../../../public/js/features/jobs/profile.js";
import { isPlaceholder, DELEGATE, sameQuestion } from "../forms/fields.js";

// Answers to application questions the résumé doesn't hold ("Can you work
// on-site?", "Desired salary?"), kept as memory facts so they show in Settings
// → Memory (where the user can fix or delete them) and are never asked twice:
//   "Application answer — Can you work on-site regularly?: Yes"
export const ANSWER_PREFIX = "Application answer — ";
export const answerFact = (q, a) => `${ANSWER_PREFIX}${String(q).replace(/\s+/g, " ").trim().replace(/[:\s]+$/, "")}: ${String(a).replace(/\s+/g, " ").trim()}`;
export function savedAnswers(memory) {
  return (memory || []).map(f => (typeof f === "string" ? f : f?.fact || "")).filter(f => f.startsWith(ANSWER_PREFIX))
    .map(f => { const body = f.slice(ANSWER_PREFIX.length); const i = body.lastIndexOf(": "); return i > 0 ? { q: body.slice(0, i).trim(), a: body.slice(i + 2).trim(), saved: true } : null; })
    .filter(x => x && x.q && x.a)
    .reverse();  // newest first: a corrected answer wins
}
// The new memory facts for answers the user just gave to Muse's questions
// (numbered ones, expanded with their question by expandAnswers). Bare
// "yes"/"no" without a question, and anything already saved, are skipped.
export function answersToSave(lines, memory) {
  const have = new Set((memory || []).map(f => (typeof f === "string" ? f : f?.fact || "").toLowerCase()));
  const saved = savedAnswers(memory);
  const out = [];
  for (const line of lines || []) {
    const m = String(line).match(/^\s*(.{3,}?\?)\**\s*(?:\(yes\/no\))?\s*:?\s*(\S.*)$/i);
    if (!m) continue;
    const q = m[1].replace(/\*/g, "").trim(), a = m[2].trim();
    if (isPlaceholder(a) || a.length > 300) continue;
    // A checkbox question is this form's own list: not worth remembering.
    if (/^pick any that apply/i.test(q) || DELEGATE.test(a)) continue;
    const fact = answerFact(q, a);
    // The same question answered again with something new replaces nothing
    // here: the newer fact is read first (savedAnswers is newest first).
    if (have.has(fact.toLowerCase()) || saved.some(x => sameQuestion(x.q, q) && x.a.toLowerCase() === a.toLowerCase())) continue;
    have.add(fact.toLowerCase()); out.push(fact);
  }
  return out;
}

// Work authorization and sponsorship: the answer, null (Muse doesn't know: ask),
// or undefined when the field asks something else.
export const ELSEWHERE = /\b(?:canada|uk|united kingdom|ireland|europe|eu|germany|france|india|singapore|australia|mexico|japan|china)\b/i;

// Blank profile fields the user just answered on an application, so the next
// one doesn't ask. Only clear answers, never overwriting what's there.
export function learnProfile(lines, profile) {
  const have = cleanProfile(profile), got = {};
  for (const line of lines || []) {
    const m = String(line).match(/^\s*(.{3,}?\?)\**\s*(\S.*)$/); if (!m) continue;
    const q = m[1], a = m[2].trim();
    if (isPlaceholder(a) || DELEGATE.test(a) || a.length > 80) continue;
    const yes = /^(?:yes|y|yeah|yep)[.!]?$/i.test(a) ? "yes" : /^(?:no|n|nope)[.!]?$/i.test(a) ? "no" : "";
    const set = (k, v) => { if (v && !have[k]) got[k] = v; };
    const other = ELSEWHERE.test(q) || /without\b[^?]{0,40}\bsponsor/i.test(q);
    if (/sponsor/i.test(q)) { if (!other && !/authori[sz]ed/i.test(q)) set("sponsorship", yes); }
    else if (/authori[sz]ed to work|eligib\w* to work|right to work/i.test(q)) { if (!other) set("authorized", yes); }
    else if (/\bsalary\b/i.test(q) && !/current|previous|last/i.test(q)) set("salary", /\d/.test(a) ? a : "");
    else if (/\bnotice period\b/i.test(q)) set("notice", yes ? "" : a);
  }
  return got;
}
