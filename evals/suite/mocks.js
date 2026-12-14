// Default tool results for trajectory and judged cases: plausible, empty-ish
// answers so the agent can keep going. A case overrides any of them with its own
// `mocks`. Golden cases don't use these: every tool they call must be mocked.
// Planning runs the real code (plan-mocks.mjs), since plans are what we measure.
import { planMocks } from "./plan-mocks.mjs";
const plan = planMocks();
export const DEFAULT_MOCKS = {
  save_idea: { idea_id: "idea-1" },
  plan_context: plan.plan_context,
  create_goal: (input) => ({ goal_id: "goal-1", steps: (input.steps || []).map((s, i) => `${i + 1}. ${s?.text ?? s}`) }),
  update_step: { ok: true },
  revise_plan: "The user declined. Nothing was changed.",
  track_application: (input) => ({ ok: true, company: input.company, role: input.role, status: input.status }),
  remember: { ok: true },
  forget: { removed: 1 },
  docs_search: "No passages matched. Try other keywords.",
  docs_read: { error: "no document" },
  docs_add: { doc_id: "doc-1" },
  tailor_resume: (input) => ({ doc_id: "doc-tailored-1", title: `Résumé — ${input.company} · ${input.role}`, changes: ["Led with the role's focus"], gaps: [], next: "Tell the user it's in the Library for review." }),
  docs_remove: { error: "no document" },
  web_search: [],
  web_open: { title: "", text: "" },
  browser_open: { ok: true },
  browser_snapshot: { title: "", text: "" },
  browser_fields: [],
  browser_fill: "The user declined. Nothing was changed.",
  browser_click: "The user declined. Nothing was changed.",
  browser_focus: { focused: "https://jobs.example/apply", opened: false },
  browser_attach_resume: { attached: "Resume.pdf", bytes: 48000 },
  jobs_search: [],
  score_fit: { overall: 50, verdict: "possible", criteria: [], dealbreakers: [], facts: { salary_min: null, salary_max: null, salary_text: null, deadline: null, work_model: null, closed: false }, save: "OK to save with track_application (status saved)." },
  rank_jobs: { ranked: [], closed: [], good: 0, next: "Only 0 good fits. Refine the search on your own first." },
  find_jobs: { themes: [], searched: { postings: 0, scored: 0 }, broadened: true, ranked: [], closed: [], good: 0, next: "No good fits even after broadening. Tell the user plainly what you searched and propose different themes." },
  mail_search: [],
  mail_read: { error: "no message" },
  mail_send: "The user declined. Nothing was changed.",
  calendar_list: [],
  calendar_add: { id: "evt-1" },
  calendar_remove: { ok: true },
  contacts_lookup: "No contact found.",
  contacts_add: { ok: true }
};
