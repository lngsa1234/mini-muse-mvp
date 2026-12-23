/*
 * Which test situations a change needs. Each case costs real model calls, so a
 * push runs only the ones that could be affected:
 *   npm run evals -- --changed <commit> --retry
 * Everything still runs with --suite (by hand, before a model change or a big
 * release). Judged cases never fail a run, so a push doesn't run them.
 */
import applyToJobs from "../test-situations/apply-to-jobs.cases.js";
import findJobs from "../test-situations/find-jobs.cases.js";
import planGoals from "../test-situations/plan-goals.cases.js";
import emailAndCalendar from "../test-situations/email-and-calendar.cases.js";
import memoryAndChat from "../test-situations/memory-and-chat.cases.js";

const AREAS = { apply: applyToJobs, jobs: findJobs, goals: planGoals, mail: emailAndCalendar, memory: memoryAndChat };
const RULES = [
  [/^server\/agent\/workflows\/apply\/|^server\/agent\/context\/applicant\.js$|^server\/agent\/intent\/|^server\/agent\/tools\/browser\.js$|^server\/platform\/documents\/resume-pdf\.js$|^public\/js\/features\/jobs\/(?:tailor|profile)\.js$|^public\/js\/agent\/(?:jobpage|intent)\.js$|apply-to-jobs\.cases/, "apply"],
  [/^server\/agent\/workflows\/find-jobs\/|^server\/agent\/tools\/jobs\.js$|^server\/platform\/job-boards\.js$|^public\/js\/features\/jobs\/fit\.js$|find-jobs\.cases/, "jobs"],
  [/^server\/agent\/workflows\/plan-goal\/|^server\/agent\/tools\/goals\.js$|^public\/js\/features\/goals\/model\.js$|plan-goals\.cases/, "goals"],
  [/^server\/agent\/workflows\/apply\/confirm\.js$|^server\/agent\/tools\/connectors\.js$|email-and-calendar\.cases/, "mail"],
  [/^server\/agent\/context\/automemory\.js$|^server\/agent\/tools\/(?:memory|library|ideas|web)\.js$|^public\/js\/features\/library\/rank\.js$|memory-and-chat\.cases/, "memory"],
  // Every turn goes through these.
  [/^server\/agent\/(?:orchestrator|model|guardrails)\/|^server\/agent\/context\/prompt\.js$|^server\/agent\/tools\/(?:index|schema)\.js$|^public\/js\/agent\/policy\.js$|^evals\/engine\/(?:run-full-app|run-model-only|score|simulated\/.*)/, "golden"]
];

// files (repo paths) -> { areas, ids }: the case ids to run.
export function pickCases(files) {
  const areas = new Set();
  for (const f of files) for (const [re, area] of RULES) if (re.test(f)) areas.add(area);
  const all = Object.values(AREAS).flat(), ids = new Set();
  for (const a of areas) for (const c of a === "golden" ? all.filter(x => x.type === "golden") : AREAS[a]) if (c.type !== "judged") ids.add(c.id);
  return { areas: [...areas], ids };
}
