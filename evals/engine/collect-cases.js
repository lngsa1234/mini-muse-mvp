// Every test situation (evals/test-situations/*.cases.js), split by its type.
import applyToJobs from "../test-situations/apply-to-jobs.cases.js";
import findJobs from "../test-situations/find-jobs.cases.js";
import planGoals from "../test-situations/plan-goals.cases.js";
import emailAndCalendar from "../test-situations/email-and-calendar.cases.js";
import memoryAndChat from "../test-situations/memory-and-chat.cases.js";

export const ALL_CASES = [...applyToJobs, ...findJobs, ...planGoals, ...emailAndCalendar, ...memoryAndChat];
const ofType = type => ALL_CASES.filter(c => c.type === type);
export const GOLDEN_CASES = ofType("golden");
export const SMOKE_CASES = ofType("smoke");
export const PLAN_CASES = ofType("plan");
export const JUDGED_CASES = ofType("judged");
