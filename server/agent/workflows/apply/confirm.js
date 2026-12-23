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
import { codeIn } from "../../intent/replies.js";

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

// The page after Submit asks for a code the site emailed (Toast does this).
export const CODE_STEP = /\b(?:verification|confirmation|security|one[- ]time|6[- ]digit|access) code\b|\benter (?:the|your) code\b|\bwe(?:'ve| have)? (?:sent|emailed) (?:you )?(?:a|an) (?:\w+ )?code\b|\bcode (?:we|was) (?:sent|emailed)\b|\bverify your email\b/i;
export const isCodeStep = (page, form) => CODE_STEP.test(`${page?.title || ""} ${String(page?.text || "").slice(0, 6000)}`) || !!codeField(form);
export const codeField = form => (form?.fields || []).find(f => !f.sensitive && f.type !== "file" && /\b(?:verification |security |confirmation |one[- ]time |access )?code\b|\botp\b|passcode/i.test(`${f.label} ${f.selector}`) && !/postal|zip|country|area|promo|referral|coupon/i.test(f.label || "")) || null;
// The company's code email, newest first, sent around the submit.
export function findCodeEmail(messages, job, since) {
  const keys = companyKeys(job);
  const after = since ? new Date(since).getTime() - 10 * 60_000 : 0;
  return (messages || []).filter(m => (!after || !m.date || new Date(m.date).getTime() >= after) && named(`${m.from} ${m.subject} ${m.preview}`, keys) && /code/i.test(`${m.subject} ${m.preview}`) && codeIn(`${m.subject} ${m.preview}`))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
}
export const codeQuery = job => `newer_than:1d (${companyKeys(job).map(k => `"${k}"`).join(" OR ") || "application"}) code`;

/* ---------- what Gmail says was already sent ---------- */
export const SENT_QUERY = 'newer_than:90d ("thank you for applying" OR "thanks for applying" OR "received your application" OR "application received" OR "thank you for your application" OR "thank you for your interest")';
const roleWords = t => [...new Set(String(t || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1 && !["at", "of", "the", "and", "for", "in", "remote", "us", "usa"].includes(w)))];
// A posting ({ company, title, url }) against confirmation emails:
// { mail, same } — same: the email names this role; false: another role there,
// or it doesn't say. null: nothing from that company.
export function sentBefore(posting, mails) {
  const keys = companyKeys(posting).filter(k => k.length >= 3); if (!keys.length) return null;
  const named = t => keys.some(k => new RegExp(`(?<![a-z0-9])${[...k].join("[^a-z0-9]*")}(?![a-z0-9])`, "i").test(t));
  const from = (mails || []).filter(m => CONFIRMATION.test(`${m.subject} ${m.preview}`) && named(`${m.from} ${m.subject} ${m.preview}`));
  if (!from.length) return null;
  const want = roleWords(posting.title);
  const same = m => { const has = new Set(roleWords(`${m.subject} ${m.preview}`)); return want.length > 1 && want.filter(w => has.has(w)).length / want.length >= 0.75; };
  const hit = from.find(same);
  return { mail: hit || from[0], same: !!hit };
}
