/*
 * Applications Muse tracks without a goal (user_state.jobs).
 *
 * They used to live only on a job goal: with no goal nothing was tracked, and
 * deleting the goal erased what was already sent, so find_jobs recommended a
 * job the user had applied to the day before (Motive, Dec 23). The log looks
 * like a goal to the code that reads applications ({ id: "jobs", log: true }),
 * and comes after the real ones.
 */
import { normApplication, upsertApplication, findApplication, APP_STATUSES } from "../../../../public/js/features/goals/model.js";
import { companyKeys, CONFIRMATION } from "./confirm.js";

export const LOG_ID = "jobs";
export const logGoal = jobs => ({ id: LOG_ID, goal: "Job applications", log: true, steps: [], applications: jobs || [], target: null, deadline: null, t: 0 });
export const withLog = (goals, jobs) => (jobs?.length ? [...goals, logGoal(jobs)] : goals);
export const addToLog = (jobs, applications) => (applications || []).reduce((list, a) => { try { return upsertApplication(list, normApplication(a, a.t || Date.now())); } catch { return list; } }, jobs || []);

// A deleted goal's applications, kept. One the log already has further along stays as it is.
export const keepApplications = (jobs, applications) => addToLog(jobs, (applications || []).filter(a => {
  const have = findApplication(jobs || [], a.company, a.role);
  return !have || APP_STATUSES.indexOf(a.status) >= APP_STATUSES.indexOf(have.status);
}));

// A repo whose goal "jobs" is the log. data: the turn's user_state; save(jobs) stores it.
export const repoWithLog = (repo, data, save) => ({
  ...repo,
  updateGoal: async (id, body) => {
    if (id !== LOG_ID) return repo.updateGoal(id, body);
    if (!body?.application) throw new Error("Job applications isn't a goal: it has no plan to change.");
    const jobs = addToLog(data.jobs, [normApplication(body.application)]);
    await save(jobs);
    return logGoal(jobs);
  }
});

/* ---------- what Gmail says was already sent ---------- */
export const SENT_QUERY = 'newer_than:90d ("thank you for applying" OR "thanks for applying" OR "received your application" OR "application received" OR "thank you for your application" OR "thank you for your interest")';
const words = t => [...new Set(String(t || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1 && !["at", "of", "the", "and", "for", "in", "remote", "us", "usa"].includes(w)))];
// A posting ({ company, title, url }) against confirmation emails:
// { mail, same } — same: the email names this role; false: another role there,
// or it doesn't say. null: nothing from that company.
export function sentBefore(posting, mails) {
  const keys = companyKeys(posting).filter(k => k.length >= 3); if (!keys.length) return null;
  const named = t => keys.some(k => new RegExp(`(?<![a-z0-9])${[...k].join("[^a-z0-9]*")}(?![a-z0-9])`, "i").test(t));
  const from = (mails || []).filter(m => CONFIRMATION.test(`${m.subject} ${m.preview}`) && named(`${m.from} ${m.subject} ${m.preview}`));
  if (!from.length) return null;
  const want = words(posting.title);
  const same = m => { const has = new Set(words(`${m.subject} ${m.preview}`)); return want.length > 1 && want.filter(w => has.has(w)).length / want.length >= 0.75; };
  const hit = from.find(same);
  return { mail: hit || from[0], same: !!hit };
}
