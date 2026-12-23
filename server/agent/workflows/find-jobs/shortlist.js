// The job shortlist, kept in code (Dec 15: "can you submit to another
// application" got "tell me the company and link" — find_jobs had ranked
// Via, ParallelPartners, Bounteous… but saving them was left to the model,
// which never did, so the tracker held only Toast).
//
// saveShortlist: find_jobs saves its good fits on the job goal itself.
// nextJobs: the tracked jobs still to apply to, best first.
import { isJobGoal } from "../plan-goal/plan.js";
import { LOG_ID, logGoal } from "../apply/job-log.js";
import { findApplication } from "../../../../public/js/features/goals/model.js";

export const MAX_SAVED = 5;
const GOOD = new Set(["strong", "possible"]);
const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// The goal job searches belong to: one created this turn, else the only job
// goal, else the newest job goal. None → nothing is saved.
export function jobGoal(goals, createdId) {
  const made = createdId && goals.find(g => g.id === createdId);
  if (made) return made;
  const jobs = goals.filter(g => isJobGoal(g.goal) || (g.applications || []).length);
  return [...jobs].sort((a, b) => (b.t || b.created_at || 0) > (a.t || a.created_at || 0) ? 1 : -1)[0] || null;
}

export const goodFits = ranked => (ranked || []).filter(j => GOOD.has(j.verdict) && !j.dealbreakers && !j.closed && j.company && j.role);

// The applications to add: good fits not already on the goal (same company and
// role, or same link), at most MAX_SAVED.
export function toSave(goal, ranked) {
  const have = goal?.applications || [];
  const sameUrl = j => j.url && have.some(a => a.url && n(a.url) === n(j.url));
  return goodFits(ranked).filter(j => !findApplication(have, j.company, j.role) && !sameUrl(j)).slice(0, MAX_SAVED)
    .map(j => ({ company: j.company, role: j.role, status: "saved", url: /^https?:/i.test(j.url || "") ? j.url : "", fit: j.overall ?? undefined, note: `find_jobs: ${j.verdict}${j.overall != null ? ` (${j.overall})` : ""}` }));
}

export async function saveShortlist(ctx, h, ranked) {
  const made = [...(h.turnActions?.() || [])].reverse().find(a => a.tool === "create_goal" && a.goal_id)?.goal_id;
  // With no job goal, in the applications log.
  const all = await ctx.goals(), goal = jobGoal(all.filter(g => !g.log), made) || all.find(g => g.log) || logGoal([]);
  const saved = [];
  for (const app of toSave(goal, ranked)) {
    try { await ctx.repo.updateGoal(goal.id, { application: app }); saved.push(`${app.company} · ${app.role}`); } catch (_) {}
  }
  if (saved.length) ctx.changed?.("plans");
  return { saved, goal_id: goal.id };
}

// Jobs not to suggest again: already sent, or the user isn't interested.
export function alreadyDecided(goals) {
  const done = (goals || []).flatMap(g => g.applications || []).filter(a => !["saved", "drafted"].includes(a.status));
  return p => done.some(a => (a.url && p.url && link(a.url) === link(p.url)) || (n(a.role) && n(a.role) === n(p.title) && (n(p.company).includes(n(a.company)) || n(a.company).includes(n(p.company)))));
}
const link = u => String(u || "").toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");

// Tracked jobs still to apply to: drafted (a tailored résumé exists) before
// saved, then by fit. `skip` is the job the conversation is already on.
export function nextJobs(goals, skip) {
  const all = (goals || []).flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id })));
  const skips = (Array.isArray(skip) ? skip : [skip]).filter(x => x?.company);
  const isSkip = a => skips.some(k => n(a.company) === n(k.company) && (!k.role || !a.role || n(a.role) === n(k.role) || n(a.role).includes(n(k.role)) || n(k.role).includes(n(a.role))));
  const rank = { drafted: 0, saved: 1 };
  return all.filter(a => a.status in rank && !isSkip(a) && !/posting is closed/.test(a.apply?.reason || ""))
    .sort((a, b) => (rank[a.status] - rank[b.status]) || ((b.fit ?? 0) - (a.fit ?? 0)));
}

// "submit another application", "apply to the next one", "a different job".
export const ANOTHER_JOB = /\b(?:another|next|a different|(?:the|some) other|new)\s+(?:one|job|application|posting|role|position|opening)s?\b|\b(?:apply|submit|send)\b[^.?!]{0,30}\b(?:another|the next|a different)\b/i;

// The reply that proposes the next job (code, not the model).
export function proposeNext(list) {
  const label = a => `${a.company} — ${a.role}${a.fit != null ? ` (fit ${a.fit})` : ""}`;
  if (!list.length) return "There's no other job on your tracker to apply to yet. Say “find jobs” and I'll search, score and save the good fits, then we can pick the next one.";
  const [first, ...rest] = list;
  const more = rest.slice(0, 4).map((a, i) => `${i + 2}. ${label(a)}`).join("\n");
  return `Next up: **${label(first)}**${first.status === "drafted" ? ", with a tailored résumé ready" : ""}. Want me to apply to it? I'll ${first.status === "drafted" ? "" : "tailor your résumé, "}open the posting in Chrome and fill the form; nothing is sent until you press Submit now.` +
    (more ? `\n\nOther saved jobs:\n${more}\n\nReply with a number to pick one of these instead.` : "");
}

// "2" (or "#2", "number 2") answering that list → the company on that line.
// The job the last "Next up:" reply proposed, so "another one" after it skips it.
export const proposedIn = text => { const p = String(text || "").match(/Next up: \*\*([^—*]+?) — ([^*(]+?)(?: \(fit \d+\))?\*\*/); return p ? { company: p[1].trim(), role: p[2].trim() } : null; };

export function pickedFromList(message, lastAssistantText) {
  const m = String(message || "").trim().match(/^(?:#|no\.?\s*|number\s+|option\s+)?(\d)\s*[.!]?$/i);
  if (!m) return null;
  const line = String(lastAssistantText || "").split("\n").find(l => new RegExp(`^\\s*${m[1]}\\.\\s+`).test(l));
  if (line) return line.replace(/^\s*\d\.\s+/, "").split(" — ")[0].replace(/\*/g, "").trim();
  // "1" is the job proposed first.
  if (m[1] === "1") { const p = String(lastAssistantText || "").match(/Next up: \*\*([^—*]+?) — /); return p ? p[1].trim() : null; }
  return null;
}
