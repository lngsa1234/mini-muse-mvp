/*
 * Applications Muse tracks without a goal (user_state.jobs).
 *
 * They used to live only on a job goal: with no goal nothing was tracked, and
 * deleting the goal erased what was already sent, so find_jobs recommended a
 * job the user had applied to the day before (Motive, Dec 23). The log looks
 * like a goal to the code that reads applications ({ id: "jobs", log: true }),
 * and comes after the real ones.
 */
import { normApplication, upsertApplication, findApplication, APP_STATUSES } from "../../../public/js/features/goals/model.js";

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
