/*
 * Reading and judging an application form: pure helpers, no model, no browser.
 * Used by the apply flow (apply.js) and the turn (orchestrator/turn.js).
 */
import { NEVER_GUESS } from "../../guardrails/never-guess.js";
import { isFollowUp, requiredQuestions, sameQuestion } from "../../context/applicant.js";

// Tool errors carry notes for the model ("Don't retry browser tools this turn…").
// A reply Muse writes itself keeps only the part meant for the user.
export const forUser = message => String(message).replace(/^(?:Uncaught )?Error:\s*/, "").replace(/\s*(?:(?:Don't|Do not) retry|Fill them with browser_|Use a selector from|Tell the user)\b[\s\S]*$/, "").trim().replace(/(?<![.!?])$/, ".");

// This turn filled the form or attached the résumé, didn't click anything that
// sends, and its reply talks about submitting.
export function readyToSubmit(acts, reply) {
  const did = (acts || []).filter(a => !a.error);
  const filled = did.some(a => (a.tool === "browser_fill" && /^filled [1-9]/.test(a.label || "")) || (a.tool === "browser_attach_resume" && /^attached /.test(a.label || "")));
  const clicked = did.some(a => a.tool === "browser_click" && !/^opened the application form/.test(a.label || ""));
  return filled && !clicked && /\bsubmit/i.test(String(reply || ""));
}
// A form that's mostly filled already (so "go" means send it, not fill it):
// at least 3 fields with a value or an attached file.
export function filledEnough(form) {
  const n = (form?.fields || []).filter(f => !f.sensitive && (f.attached || f.checked || String(f.value || "").trim())).length;
  return n >= 3;
}
// Required fields the form still needs (sensitive ones are the user's anyway).
// Required questions Muse can draft an answer to ("What about Motive makes it
// an appealing place to work?"), not facts only the user knows.
// Never a fact Muse mustn't guess, nor a yes/no question: drafted as prose, "Do
// you hold a security clearance?" got an invented "I do not…" (evals, Dec 23).
const YES_NO = /^\s*(?:are|is|do|does|did|have|has|had|will|would|can|could|may|were|was)\b/i;
export const openQuestions = form => requiredQuestions(form).filter(q => !q.group && !isFollowUp(q) && !NEVER_GUESS.test(q.label || "") && !YES_NO.test(q.label || "") && !q.options && (q.type === "textarea" || /\?\s*$/.test(q.label || ""))
  && !/hear about|referr|salary|compensation|pay\b|start date|notice period|available|relocat|visa|sponsor|authori[sz]ed|years of experience|gpa|date of birth|address/i.test(q.label || "")).map(q => q.label);
// A form that asks for the applicant's own details (not a search box or a sign-in).
export const isApplicationForm = form => (form?.fields || []).filter(f => /\b(?:first name|last name|full name|e-?mail|phone|r[ée]sum[ée]|cv)\b/i.test(f.label || "")).length >= 2;
// A form a person can see but Muse can't read: the page's text has a form's
// sections and a Submit, while Muse found no Submit button and no field to type in.
// Then nothing is known to be filled or missing (Dec 28: it was called "ready").
const SECTION = /^(?:personal info(?:rmation)?|contact info(?:rmation)?|fields marked with\b.*|first name|last name|full name|e-?mail(?: address)?|phone(?: number)?|r[ée]sum[ée](?:\s*\/\s*cv)?|cv|cover letter|(?:work )?experience|education|your profiles|message to the hiring team)\s*\*?$/i;
export function unreadableForm(page, form) {
  if (isApplicationForm(form) || form?.page?.password_fields > 0 || submitButton(page)) return false;
  if ((form?.fields || []).some(f => f.type !== "file" && !f.sensitive && !/\bsearch\b/i.test(f.label || ""))) return false;
  const lines = String(page?.text || "").split("\n").map(l => l.trim());
  return new Set(lines.filter(l => SECTION.test(l)).map(l => l.toLowerCase())).size >= 2 && lines.some(l => /^(?:submit(?: (?:my |your )?application)?|next|continue)$/i.test(l));
}
export function requiredEmpty(form) {
  return requiredQuestions(form).map(f => f.label || f.selector);
}
// What the form still needs after Muse filled what it knows, for the model: the
// exact questions, so it asks those (numbered, so "1. yes 2. $200k" can be read
// back) and nothing already answered.
export function stillEmpty(form) {
  const need = requiredEmpty(form);
  if (!form?.fields?.length) return "";
  return need.length
    ? `Required fields still empty: ${need.map((q, i) => `${i + 1}. ${q}`).join(" ")}. Fill the ones the résumé or what you remember answers. Ask the user for the rest in one message, as a numbered list with the form's own question on each line. Every other required field is filled: don't ask about those again.`
    : "Every required field is already filled: don't ask the user for any of them again.";
}
// The required questions a reply doesn't ask yet, as a numbered list to add to
// it (numbered after its own list), or "".
export function missingQuestions(reply, needed) {
  const numbered = String(reply || "").split("\n").map(l => l.match(/^\s*\**\s*(\d+)[.)]\s*(.*)$/)).filter(Boolean);
  const sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const listsGroup = q => /^pick any that apply:/i.test(q) && String(q).replace(/^pick any that apply:/i, "").split(",").filter(o => sq(o) && sq(reply).includes(sq(o))).length >= 2;
  const left = (needed || []).filter(q => !listsGroup(q) && !numbered.some(m => sameQuestion(m[2].replace(/\*/g, ""), q) || m[2].toLowerCase().includes(String(q).toLowerCase().replace(/[?:*\s]+$/, ""))));
  if (!left.length) return "";
  const from = numbered.length ? Math.max(...numbered.map(m => Number(m[1]))) : 0;
  return `To finish the application, I need:\n${left.map((q, i) => `${from + i + 1}. ${String(q).replace(/[\s*:]+$/, "")}${/\?$/.test(String(q).trim()) ? "" : "?"}`).join("\n")}`;
}
// Where a company's job board probably is: Greenhouse, Lever and Ashby use the
// company's name, lower case, without spaces ("Toast" -> greenhouse:toast).
export const boardGuesses = company => { const slug = String(company || "").toLowerCase().replace(/[^a-z0-9]/g, ""); return slug ? ["greenhouse", "lever", "ashby"].map(s => `${s}:${slug}`) : []; };
// Can a résumé go in this upload? Not one for images or a photo (Dec 28: it went
// into "Upload profile image", the only field Muse could read).
export function takesResume(f) {
  const kinds = String(f?.accept || "").split(",").map(x => x.trim()).filter(Boolean);
  if (kinds.length) return !kinds.every(x => /^image\/|^\.(?:bmp|gif|jfif|jpe?g|png|tiff?|webp|heic|svg)$/i.test(x));
  return !/\b(?:photo|image|picture|avatar|headshot)\b/i.test(f?.label || "");
}
// The form's empty résumé/CV upload field, if it has one (not a cover letter).
// One labelled résumé comes before one only its address calls that (SmartRecruiters'
// "Easy Apply" box, which reads a résumé to fill the form in itself).
export function resumeUpload(form) {
  const cv = t => /r[ée]sum[ée]|\bcv\b/i.test(t || "");
  const all = (form?.fields || []).filter(f => f.type === "file" && takesResume(f) && !/cover/i.test(f.label || ""));
  const labelled = all.filter(f => cv(f.label)), these = labelled.length ? labelled : all.filter(f => cv(f.selector));
  return these.find(f => !f.attached) || null;
}
// The form's Submit button from a snapshot: one that sends, preferring "Submit".
export function submitButton(page) {
  const sends = (page?.buttons || []).filter(b => b.submits);
  return sends.find(b => /submit/i.test(b.text)) || (sends.length === 1 ? sends[0] : null);
}
