/*
 * Reading and judging an application form: pure helpers, no model, no browser.
 * Used by the apply flow (apply.js) and the turn (orchestrator/turn.js).
 */
import { isResumeTitle } from "../../../../public/js/features/jobs/tailor.js";
import { looksLikeResume, isTailored } from "../../../../public/js/features/library/rank.js";
import { NEVER_GUESS, isFollowUp } from "./estimates.js";
import { requiredQuestions, sameQuestion, expandAnswers } from "../../context/applicant.js";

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
const ORDINAL = { first: 1, top: 1, second: 2, third: 3, fourth: 4, fifth: 5, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5 };
export function nthPosting(message, assistantText) {
  const m = String(message || "").match(/\b(?:apply(?: to| for)?|go with|let'?s do|start (?:with|on)|(?:proceed|continue|move forward|go ahead) with)\s+(?:to\s+)?(?:the\s+)?(?:job\s+)?(?:#|no\.?\s*|number\s+)?(first|top|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\b(?:\s+(?:one|1|job|posting))?/i);
  if (!m || /\?\s*$/.test(String(message))) return null;
  const n = ORDINAL[m[1].toLowerCase()] || parseInt(m[1], 10);
  const line = String(assistantText || "").split("\n").find(l => new RegExp(`^\\s*\\**${n}[.)]\\s`).test(l));
  return line?.match(/\]\((https?:\/\/[^)\s]+)\)/)?.[1] || null;
}
// "Career growth, Remote work, Culture" right under Muse's list of a form's
// options: every item the user named is one Muse listed (Motive, Dec 21).
export function picksFromList(message, assistantText) {
  const m = String(message || "").trim(), sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!m || m.length > 200 || /\?/.test(m)) return false;
  const items = m.split(/,|\band\b|\n|;/i).map(s => s.trim()).filter(Boolean);
  const listed = String(assistantText || "").split("\n").filter(l => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)).map(sq);
  return items.length > 0 && items.every(i => sq(i).length >= 3 && listed.some(l => l.includes(sq(i))));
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
// Every résumé's text, the original ones first (they hold the contact header
// the user wrote), then tailored ones ("Résumé — Company · Role").
export function resumeTexts(docs) {
  const cvs = (docs || []).filter(d => (isResumeTitle(d.title) || looksLikeResume(d)) && d.text);
  return [...cvs.filter(d => !isTailored(d)), ...cvs.filter(isTailored)].map(d => d.text);
}
// "can you submit now", "please submit", "submit": send the form being worked on.
export const SUBMIT_NOW = /(?:^|[.!,;]\s*|\b(?:please|now|and|then|(?:can|could) you|go ahead and)\s+)submit(?:\s+(?:it|now|please|again|for me))*\s*[.!?]*\s*$/i;
export const ASKING = /^\s*(?:when|why|how|what|did|should)\b/i;
// "can you double check", "please double check the email": look again.
export const DOUBLE_CHECK = /\b(?:double|re)[- ]?check(?:\s+(?:it|that|this|again|please|for me|(?:the|my) (?:application|submission|confirmation|e-?mails?|inbox|gmail)))*\s*(?:[.!?,]|$)/i;
// "are you sure?", "are you sure that you are getting the most recent emails",
// right after Muse said what it found in Gmail: look again. The model answered
// without searching 2 times in 5 (golden eval, Dec 22).
export const DOUBTS_MAIL = /^\s*(?:are you sure|really)\b(?:\s*[?!.]*\s*$|[^.?!]*\b(?:e-?mails?|gmail|inbox|confirmation)\b)/i;
export const SAID_ABOUT_MAIL = /\b(?:e-?mails?|gmail|inbox)\b/i;
export const CONTINUE = /^\s*(?:please\s+|ok(?:ay)?[,\s]+|can you\s+)?(?:try (?:it )?again|retry|again|continue|carry on|keep going|go on|resume|done|finished|i(?:'ve| have)? (?:just )?(?:done|attached|filled|fixed|opened|checked|ticked) (?:it|that|them)|it'?s (?:done|open|there))\b[\s\S]{0,60}$/i;
// Word stems, no trailing \b: "résumé" ends in a non-ASCII letter (\b fails
// after it), and "attached", "submitting" are what Muse actually writes.
export const APPLICATION_TALK = /\b(?:applic|apply|r[ée]sum|upload|attach|submit|form\b|chrome|tab\b|browser bridge)/i;
// Where a company's job board probably is: Greenhouse, Lever and Ashby use the
// company's name, lower case, without spaces ("Toast" -> greenhouse:toast).
export const boardGuesses = company => { const slug = String(company || "").toLowerCase().replace(/[^a-z0-9]/g, ""); return slug ? ["greenhouse", "lever", "ashby"].map(s => `${s}:${slug}`) : []; };
// Does this page name the company (title, address or the start of its text)?
export const mentions = (page, company) => {
  const name = String(company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (name.length < 3) return true;
  return `${page?.title || ""} ${page?.url || ""} ${String(page?.text || "").slice(0, 3000)}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(name);
};
// The form's empty résumé/CV upload field, if it has one (not a cover letter).
export function resumeUpload(form) {
  return (form?.fields || []).find(f => f.type === "file" && !f.attached && /r[ée]sum[ée]|\bcv\b/i.test(`${f.label} ${f.selector}`) && !/cover/i.test(f.label || "")) || null;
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
// "use my original résumé", after Muse couldn't tailor one.
export const USE_ORIGINAL = /\b(?:original|untailored|master|regular|existing)\b[^.?!]{0,20}\b(?:r[ée]sum[ée]|cv|one)|\bas[- ]is\b/i;
// The user's plain reply to the one question an application is waiting on
// ("around 200k, and can you continue" after "Desired salary?"), as
// "Desired salary? around 200k", or "". Only when the reply clearly fits the
// question; anything else goes to the model as before.
export function waitingAnswer(message, prev) {
  const at = prev?.applyingTo?.progress, q = String(at?.waiting?.[0] || ""), sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (at?.step !== "needs_answers" || at.waiting?.length !== 1 || !sq(q) || !sq(prev.text).includes(sq(q))) return "";
  const m = String(message || "").trim();
  if (!m || m.length > 120 || /^\s*\d{1,2}[.):]\s/.test(m)) return "";
  const a = m.replace(/[\s,.;]*\b(?:and |then |so )*(?:(?:can|could|would) you |please |you can )*(?:continue|go on|carry on|keep going|proceed|go ahead)\b[\s\S]*$/i, "").trim();
  if (!a || /\?/.test(a)) return "";
  const fits = /\bsalary|compensation\b/i.test(q) ? /\d/.test(a) && !/\b(?:job|apply|find)\b/i.test(a)
    : /notice period|start date|when (?:can|could) you start/i.test(q) ? /\d|\bimmediate|\bweeks?\b|\bmonths?\b/i.test(a)
    : /\bhear (?:about|of)\b|\bfind (?:out about|this)|\blearn about\b/i.test(q) ? a.split(/\s+/).length <= 5 && !/^(?:skip|later|no|yes|ok|thanks|idk)\b/i.test(a) && !/\b(?:job|apply|submit|find|search|sure|know)\b/i.test(a)
    : /^\s*(?:are|do|does|will|would|can|have|is)\b/i.test(q) ? /^(?:yes|no|yep|yeah|nope)\b[\s.!]*$/i.test(a) : false;
  return fits ? `${q.replace(/[\s*:?]+$/, "")}? ${a.replace(/[.!]+$/, "")}` : "";
}
// The form's Submit button from a snapshot: one that sends, preferring "Submit".
export function submitButton(page) {
  const sends = (page?.buttons || []).filter(b => b.submits);
  return sends.find(b => /submit/i.test(b.text)) || (sends.length === 1 ? sends[0] : null);
}

// What the user said, numbered answers expanded with Muse's questions
// ("7. yes" → "Are you legally authorized to work…? yes"), oldest first.
export function saidWithAnswers(chatBefore, text) {
  const msgs = [...chatBefore.slice(-60), { role: "user", text }];
  const out = [];
  msgs.forEach((m, i) => {
    if (m.role !== "user" || !m.text) return;
    const asked = [...msgs.slice(0, i)].reverse().find(x => x.role === "assistant" && x.text)?.text || "";
    out.push(m.text, ...expandAnswers(m.text, asked));
    const plain = waitingAnswer(m.text, [...msgs.slice(0, i)].reverse().find(x => x.role === "assistant" && x.text));
    if (plain) out.push(plain);
    // Boxes picked by name under Muse's list stay answered on later turns
    // (Motive: picked Dec 21, asked for again Dec 22).
    if (picksFromList(m.text, asked)) out.push(`Pick any that apply: ${asked.split("\n").filter(l => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)).join(", ").replace(/[?*]/g, "")}? ${m.text.replace(/\s+/g, " ")}`);
  });
  return out.slice(-40);
}

// Same posting: the link without its query (?jr_id=…, ?gh_jid=…) and trailing slash.
export const sameUrl = (a, b) => { const k = u => String(u || "").toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(?:www\.)?/, ""); return !!k(a) && k(a) === k(b); };
