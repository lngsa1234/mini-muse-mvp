/*
 * Did an application go through? Muse checks itself instead of telling the
 * user to look: the site's page right after Submit, then Gmail for the
 * company's confirmation email, then again on later turns until it arrives.
 *
 * Dec 15 (Toast): the click returned "submitted: unconfirmed", the model said
 * "successfully submitted" and told the user to check their email, and the job
 * stayed "drafted". Gmail was connected the whole time.
 */

import { boardSlug } from "../../../../public/js/agent/jobpage.js";

const squash = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// What a confirmation email says.
export const CONFIRMATION = /thank(?:s| you) for (?:applying|your (?:application|interest))|application (?:has been |was )?(?:received|submitted)|(?:received|got) your application|we(?:'ve| have) received|application confirmation|your application (?:to|for|at|with)|thanks for applying/i;

// Names the company goes by in email: "Toast", and its site's name ("toasttab").
export function companyKeys(job) {
  const keys = new Set();
  if (squash(job?.company).length >= 3) keys.add(squash(job.company));
  try {
    const host = new URL(String(job?.url || "")).hostname.replace(/^(?:www|careers|jobs|apply|boards|job-boards)\./, "");
    const name = host.split(".")[0];
    if (name.length >= 3 && !/greenhouse|lever|ashbyhq|myworkdayjobs|workday|smartrecruiters|icims|jobvite|workable/.test(name)) keys.add(squash(name));
  } catch {}
  // "gomotive" in job-boards.greenhouse.io/gomotive is often its email domain too.
  if (squash(boardSlug(job?.url)).length >= 3) keys.add(squash(boardSlug(job.url)));
  return [...keys];
}

// Is the company named here, from the start of a word? "motive" is in
// "Motive" and "motive.com", not in "automotive".
const named = (text, keys) => keys.some(k => new RegExp(`(?<![a-z0-9])${[...k].join("[^a-z0-9]*")}`, "i").test(String(text || "")));

// The company's confirmation among Gmail messages, sent since the submit.
export function findConfirmation(messages, job, since) {
  const keys = companyKeys(job);
  const after = since ? new Date(since).getTime() - 5 * 60_000 : 0;
  return (messages || []).find(m => {
    if (after && m.date && new Date(m.date).getTime() < after) return false;
    return named(`${m.from} ${m.subject} ${m.preview}`, keys) && CONFIRMATION.test(`${m.subject} ${m.preview}`);
  }) || null;
}

// The Gmail query for it: recent mail naming the company.
// Since the submit (a day of slack), else the last two weeks: a check days
// later still finds it (the 2-day window missed Toast's Dec 14 email).
export const mailWindow = (job, now = Date.now()) => {
  const at = job?.submitted_at ? new Date(job.submitted_at).getTime() : NaN;
  const days = Number.isFinite(at) ? Math.ceil((now - at) / 86_400_000) + 1 : 14;
  return `newer_than:${Math.min(60, Math.max(2, days))}d`;
};
export const confirmationQuery = job => `${mailWindow(job)} (${companyKeys(job).map(k => `"${k}"`).join(" OR ") || "application"})`;

// Sentences a reply must not contain when nothing confirmed the submit, and the
// ones that hand the checking to the user.
const CLAIMS = /[^.!?\n]*(?:successfully (?:submitted|processed|sent|completed)|has been (?:successfully )?(?:submitted|processed|sent|completed)|was (?:successfully )?(?:submitted|processed)|(?:submitted|processed|completed) successfully|application is (?:now )?(?:submitted|complete))[^.!?\n]*[.!?]?/gi;
const CHECK_YOURSELF = /[^.!?\n]*\bcheck (?:your |the )?(?:browser |application )?(?:email|e-mail|inbox|gmail|tab|page|browser)[^.!?\n]*[.!?]?/gi;
export const withoutClaims = text => String(text || "").replace(CLAIMS, "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();
export const withoutCheckYourself = text => String(text || "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();

// The page after Submit asks for a code the site emailed (Toast does this).
export const CODE_STEP = /\b(?:verification|confirmation|security|one[- ]time|6[- ]digit|access) code\b|\benter (?:the|your) code\b|\bwe(?:'ve| have)? (?:sent|emailed) (?:you )?(?:a|an) (?:\w+ )?code\b|\bcode (?:we|was) (?:sent|emailed)\b|\bverify your email\b/i;
export const isCodeStep = (page, form) => CODE_STEP.test(`${page?.title || ""} ${String(page?.text || "").slice(0, 6000)}`) || !!codeField(form);
export const codeField = form => (form?.fields || []).find(f => !f.sensitive && f.type !== "file" && /\b(?:verification |security |confirmation |one[- ]time |access )?code\b|\botp\b|passcode/i.test(`${f.label} ${f.selector}`) && !/postal|zip|country|area|promo|referral|coupon/i.test(f.label || "")) || null;
// The code in an email or a user's message: 4–8 digits, or 6–8 letters and digits with at least one digit.
// Toast's email: "Here is the code required to complete your form on the
// Toast careers website. GKB35" — 5 letters and digits, a sentence after "code".
export function codeIn(text) {
  const t = String(text || "");
  const isCode = w => /^\d{4,8}$/.test(w) || (/^[A-Z0-9]{4,8}$/.test(w) && /\d/.test(w) && /[A-Z]/.test(w));
  const after = t.search(/\bcode\b/i);
  const words = (after >= 0 ? t.slice(after) : t).split(/[^A-Za-z0-9]+/);
  return words.find(isCode) || (after >= 0 ? t.split(/[^A-Za-z0-9]+/).find(isCode) : "") || "";
}
// The company's code email, newest first, sent around the submit.
export function findCodeEmail(messages, job, since) {
  const keys = companyKeys(job);
  const after = since ? new Date(since).getTime() - 10 * 60_000 : 0;
  return (messages || []).filter(m => (!after || !m.date || new Date(m.date).getTime() >= after) && named(`${m.from} ${m.subject} ${m.preview}`, keys) && /code/i.test(`${m.subject} ${m.preview}`) && codeIn(`${m.subject} ${m.preview}`))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
}
export const codeQuery = job => `newer_than:1d (${companyKeys(job).map(k => `"${k}"`).join(" OR ") || "application"}) code`;

// Sentences claiming Gmail/email isn't connected or should be (re)connected, or
// telling the user to look through their own email. When Gmail works they're
// false; the model copies them from older messages (14:36: it searched Gmail,
// got 8 messages, then wrote "Gmail is still not connected").
const NOT_CONNECTED = /[^.!?\n]*(?:\b(?:gmail|e-?mail|inbox|google)\b[^.!?\n]*\b(?:(?:is|was|still|isn'?t|wasn'?t|not)\s+(?:still\s+)?(?:not\s+)?connected|disconnected|re-?connect\w*|connect(?:ing|ed)?\s+(?:it|gmail|google)?\s*(?:on|in|from)\s+the\s+connectors?)|\b(?:re-?connect\w*|connect\w*)\s+(?:gmail|google|your (?:e-?mail|inbox))|\bconnect(?:ing)? (?:it|them) (?:on|in|from) the connectors?\b|\blog (?:in|into) your (?:e-?mail|gmail|inbox)\b|\bmanual(?:ly)? check\b)[^.!?\n]*[.!?]?/gi;
// "I can't check your email right now" after a search that worked (Dec 15, 22:57).
const CANT_CHECK = /[^.!?\n]*\b(?:can'?t|cannot|unable to|not able to)\s+(?:check|access|search|read|look (?:at|in|through))\s+(?:your\s+)?(?:e-?mails?|gmail|inbox|messages)\b[^.!?\n]*[.!?]?/gi;
// A list item emptied by that ("2. **Gmail**:") goes too, but only one this
// emptied: it used to drop every all-bold item, so with Gmail connected a job
// shortlist lost its "1. **[Senior PM at Engine](link)**" lines (Dec 21 evals).
const EMPTY_ITEM = /^\s*(?:\d+\.|[-*])\s*(?:\*\*[^*]*\*\*:?)?\s*$/;
export const withoutNotConnected = text => String(text || "").split("\n").map(line => {
  const left = line.replace(NOT_CONNECTED, "").replace(CANT_CHECK, "");
  return left !== line && EMPTY_ITEM.test(left) ? "" : left;
}).join("\n").replace(/\n{3,}/g, "\n\n").trim();
