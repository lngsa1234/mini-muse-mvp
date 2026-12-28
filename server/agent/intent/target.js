/*
 * Which one the user means: the company and job, and the posting's link.
 * The only place this is decided. A company Muse doesn't know has no target;
 * another application is never used in its place.
 */

import { jobFromPage } from "../../../public/js/agent/jobpage.js";
import { pickedFromList, nthPosting } from "./replies.js";
import { offersToApply } from "../../../public/js/agent/intent.js";
import { knownCompanies, withoutRejected, unknownCompany } from "./company-names.js";
import { tailoredFor } from "../applicant/resume.js";
import { saysApplied, APPLY_TO } from "./request.js";

// Same posting: the link without its query (?jr_id=…, ?gh_jid=…) and trailing slash.
export const sameUrl = (a, b) => { const k = u => String(u || "").toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(?:www\.)?/, ""); return !!k(a) && k(a) === k(b); };
// The form this chat already opened for the job, or "". Its address isn't the
// posting's, so looking for the posting opened a new tab each time and left the
// form behind (SmartRecruiters, Dec 28). Not when the user gives a link.
export function savedForm(job, prev, text = "") {
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  if (!job?.company || !prev?.url || prev.submitted_at || /https?:\/\//i.test(text) || !same(job.company, prev.company)) return "";
  if (!["form_open", "needs_answers", "ready", "blocked"].includes(prev.progress?.step) || sameUrl(prev.url, job.url)) return "";
  return !job.role || !prev.role || same(job.role, prev.role) ? prev.url : "";
}
// Does this page name the company (title, address or the start of its text)?
export const mentions = (page, company) => {
  const name = String(company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (name.length < 3) return true;
  return `${page?.title || ""} ${page?.url || ""} ${String(page?.text || "").slice(0, 3000)}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(name);
};
// Applications saved before the page's title was read for the company have none.
export const withCompany = job => {
  if (!job || job.company) return job;
  const from = jobFromPage({ title: job.role, url: job.url });
  return from.company ? { ...job, company: from.company, role: from.role || job.role } : job;
};

// The tracked job behind a link.
export const trackedAt = (goals, url) => (goals || []).flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id }))).find(a => sameUrl(a.url, url)) || null;

export function makeTarget(chatBefore, goals = []) {
  // The newest assistant message with text (the one a short "yes" answers).
  const lastAssistantText = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text)?.text || "";
  const lastMsg = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text), progress = lastMsg?.applyingTo?.progress;
  // "2" answering Muse's "Other saved jobs" list picks that job.
  const pickedJob = message => offersToApply(lastAssistantText) ? pickedFromList(message, lastAssistantText) : null;
  // "Please apply the first 1", "apply to #2" right after a numbered list of
  // postings with links: that posting (Dec 21: no rule matched it, and the
  // model sometimes searched for jobs again instead).
  // Not only right after the list: "proceed with 2" also came after an answer
  // about something else (Tekmetric, Dec 23). The newest numbered list counts.
  const lastList = [...chatBefore].reverse().filter(m => m.role === "assistant" && m.text).slice(0, 8).find(m => (m.text.match(/^\s*\**\d+[.)]\s/gm) || []).length >= 2)?.text || "";
  let companies = knownCompanies(chatBefore, goals);
  const pickedPosting = message => nthPosting(message, lastAssistantText) || nthPosting(message, lastList);
  // The tracked job the user means: one named in their message or Muse's last
  // message, else the only one being worked on (drafted, then saved).
  // Jobs Muse tailored a résumé for ("Résumé — Toast · Senior Principal PM…"),
  // tracked or not: the user may name one that was never saved as an application.
  let tailoredJobs = [];
  const setTailoredJobs = docs => { tailoredJobs = (docs || []).map(tailoredFor).filter(Boolean); companies = knownCompanies(chatBefore, goals, docs); };
  // The posting Muse gave for a company the user names, from this chat: an
  // application it went to, else a link in a list ("[Senior PM at Samsara](…)").
  // Untracked jobs had no link, so "apply to Samsara" went nowhere (Dec 23).
  function jobInChat(text, link) {
    const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""), said = c => n(c).length >= 3 && n(text).includes(n(c));
    const muse = [...chatBefore].reverse().filter(m => m.role === "assistant");
    for (const m of muse) for (const [, label, url] of String(m.text || "").matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
      const [, role, company] = label.match(/^(.+)\s+(?:at|@)\s+(.+)$/) || [];
      if (company && (link ? sameUrl(url, link) : said(company))) return { company: company.trim(), role: role.replace(/\s+[-–—(]\s*(?:remote|hybrid|on-?site)\b.*$/i, "").trim(), url, status: "saved", untracked: true };
    }
    const at = muse.map(m => m.applyingTo).find(a => a?.url && a.company && (link ? sameUrl(a.url, link) : said(a.company)));
    return at ? { company: at.company, role: at.role || "", url: at.url, status: "saved", untracked: true } : null;
  }
  function trackedJob(text, goals) {
    text = pickedJob(text) || text;
    // "…to Samsara, not Tekmetric": Tekmetric is out. A company Muse doesn't
    // know is never answered with another application.
    text = withoutRejected(text, companies);
    if (unknownCompany(text, companies)) return null;
    const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const all = (goals || []).flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id }))).filter(a => a.company)
      .map(a => ({ ...a, url: /^https?:/i.test(a.url || "") ? a.url : "" }));
    const apps = all.filter(a => ["saved", "drafted"].includes(a.status));
    // A company the user names is found whatever its status ("submit the Toast
    // application" after Toast was marked applied); this message first, then
    // Muse's last one, open jobs before ones already sent.
    const has = (s, a) => norm(a.company).length >= 3 && norm(s).includes(norm(a.company));
    const open = a => ["saved", "drafted"].includes(a.status) ? 0 : 1;
    // Named after "to" ("submit the application to Samsara") before merely named.
    const aimed = c => new RegExp(`\\b(?:to|at|with|for)\\s+(?:the\\s+)?${String(c).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) ? 0 : 1;
    const named = all.filter(a => has(text, a)).sort((x, y) => aimed(x.company) - aimed(y.company) || open(x) - open(y));
    if (named.length && aimed(named[0].company)) {
      const listed = jobInChat(text);
      if (listed && !aimed(listed.company)) return listed;
    }
    if (!named.length) {
      const fromCv = tailoredJobs.find(j => norm(j.company).length >= 3 && norm(text).includes(norm(j.company)));
      const listed = jobInChat(text);
      if (listed) return listed;
      if (fromCv) return { ...fromCv, url: "", status: "drafted", untracked: true };
    }
    if (named.length) return /\breapply\b|\bapply again\b|didn'?t go through/i.test(text) ? { ...named[0], status: "drafted" } : named[0];
    // Several named ("Next up: Via… Other saved jobs: 2. ParallelPartners…"):
    // the one named first is the one a "yes" answers.
    const at = a => norm(lastAssistantText).indexOf(norm(a.company));
    const earlier = progress ? [] : apps.filter(a => has(lastAssistantText, a)).sort((x, y) => at(x) - at(y));
    if (earlier.length) return earlier[0];
    // The application this conversation was working on (saved on Muse's
    // message when it went to that job), at any status: "try again" means it.
    let recent = [...chatBefore].reverse().slice(0, 12).find(m => m.role === "assistant" && m.applyingTo)?.applyingTo;
    recent = withCompany(recent);
    // The user named another company after that: theirs is the one they mean.
    const since = [...chatBefore].reverse(), end = since.findIndex(m => m.role === "assistant" && m.applyingTo);
    for (const m of end < 0 ? since.slice(0, 12) : since.slice(0, end)) {
      if (m.role !== "user" || !m.text || norm(withoutRejected(m.text, companies)).includes(norm(recent?.company) || "\0")) continue;
      const said = withoutRejected(m.text, companies);
      const hit = all.find(a => has(said, a)) || jobInChat(said);
      if (hit && (APPLY_TO.test(said) || saysApplied(said))) return hit;
    }
    if (recent) {
      const same = (recent.company && (all.find(a => norm(a.company) === norm(recent.company) && (!recent.role || norm(a.role) === norm(recent.role))) || all.find(a => norm(a.company) === norm(recent.company)))) || (recent.url && all.find(a => sameUrl(a.url, recent.url)));
      if (same) return { ...same, url: same.url || recent.url || "", submitted_at: same.submitted_at || recent.submitted_at, viaConversation: true };
      // Not a tracked job (Toast never was): the conversation still knows its link.
      if (recent.url) return { company: recent.company || "", role: recent.role || "", url: recent.url, status: "drafted", goal_id: recent.goal_id, submitted_at: recent.submitted_at, viaConversation: true, untracked: true };
    }
    const drafted = apps.filter(a => a.status === "drafted");
    return drafted.length === 1 ? drafted[0] : apps.length === 1 ? apps[0] : null;
  }

  // The job a page is for, among those with a tailored résumé.
  const tailoredForPage = page => tailoredJobs.find(j => { const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); return n(j.role).length > 8 && (n(page?.title).includes(n(j.role)) || n(j.role).includes(n(page?.title).slice(0, 40))); }) || null;

  return { lastAssistantText, pickedJob, pickedPosting, trackedJob, jobInChat, setTailoredJobs, tailoredFor: tailoredForPage, companies: () => companies };
}
