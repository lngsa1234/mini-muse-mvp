/*
 * Planning: gather facts first, then a plan whose every step says who does it.
 * ---------------------------------------------------------------------------
 * Goal planning used to be one long paragraph in the goals guidance, sent on
 * every turn, with the plan written before Muse looked anything up and step
 * wording checked by a regex. Now:
 *
 *   1. plan_context (tools/goals.js) gathers the facts before any plan exists:
 *      what Muse can do right now (from the tool registry, so it can't go
 *      stale), which apps are off, whether the Library holds a résumé, the
 *      existing goals by title only (so old steps aren't copied), and the
 *      playbook for this kind of goal with a good and a bad example. The
 *      playbook is only sent when Muse is planning.
 *   2. create_goal and revise_plan take structured steps
 *        { text, owner: "muse"|"user", tools?, done_when, why? }
 *      and checkPlan() validates the structure, not the wording: a Muse step
 *      names real, available tools; a user step says why only the user can do
 *      it; every step says what "done" means. A user step asking for something
 *      the résumé already answers fails however it's worded.
 *   3. update_step checks a structured step's own tools as its evidence.
 *
 * Pure apart from planContext's ctx reads; tested in test/plan.test.js and
 * measured by the plan evals (evals/suite/plans.js).
 */
import { PLAN_OWNERS, USER_STEP_WHY, normPlanStep } from "../../public/js/features/goals/model.js";
import { looksLikeResume } from "../../public/js/features/library/rank.js";
import { MIN_STEPS, MAX_STEPS } from "../goals.js";

// Tools that only plan or record progress: they can't prove a step's work
// (update_step's evidence rule). track_application may still appear in a
// step's tools next to the tool that does the work (score, then save).
export const PLANNING_TOOLS = new Set(["plan_context", "create_goal", "update_step", "revise_plan", "track_application"]);
// Tools that can never be a step's tools: they make or change the plan itself.
const PLAN_ONLY = new Set(["plan_context", "create_goal", "update_step", "revise_plan"]);

// A job-search goal (interviews, applications, offers, a new role).
export const isJobGoal = text => /\b(?:interviews?|jobs?|roles?|positions?|apply|applications?|offers?|hired|hiring|career|résumé|resume|recruiters?)\b/i.test(String(text || ""));

// A user step that asks for the job target (roles, titles, level, location).
const ASKS_TARGET = /\b(?:target|roles?|titles?|positions?|location|level|seniority|job\s+(?:types?|preferences?))\b/i;

/*
 * Validate a plan. Returns a list of problems (empty when the plan is good), all
 * at once so one retry can fix everything.
 *   steps      what the model passed (objects; bare strings are refused)
 *   facts      { allTools: Set, available: Set, connectorOf: Map(tool -> name),
 *                hasResume: boolean }
 */
export function checkPlan(steps, facts) {
  const list = Array.isArray(steps) ? steps : [];
  const problems = [];
  if (list.length < MIN_STEPS || list.length > MAX_STEPS) problems.push(`A plan needs ${MIN_STEPS} to ${MAX_STEPS} steps; this one has ${list.length}.`);
  if (list.some(s => typeof s === "string")) {
    problems.push(`Each step must be an object { text, owner, tools, done_when, why }, not a bare string. Call plan_context for the format and an example.`);
    return problems;
  }
  const seen = new Set();
  list.forEach((raw, i) => {
    const n = `Step ${i + 1}`;
    const s = normPlanStep(raw || {});
    const label = s.text ? `${n} (“${s.text}”)` : n;
    if (!s.text) { problems.push(`${n} has no text.`); return; }
    const key = s.text.toLowerCase();
    if (seen.has(key)) problems.push(`${label} repeats an earlier step.`);
    seen.add(key);
    if (!PLAN_OWNERS.includes(raw?.owner)) problems.push(`${label}: owner must be "muse" or "user".`);
    if (!s.doneWhen) problems.push(`${label}: add done_when — what has to be true for this step to count as done.`);
    if (s.owner === "muse") {
      if (!s.tools?.length) problems.push(`${label}: a Muse step must name the tools that do it.`);
      else if (s.tools.every(t => PLANNING_TOOLS.has(t)) && !s.tools.some(t => PLAN_ONLY.has(t))) problems.push(`${label}: ${s.tools.join(", ")} only records progress; name the tool that does the work too.`);
      for (const t of s.tools || []) {
        if (!facts.allTools.has(t)) problems.push(`${label}: there is no tool called ${t}.`);
        else if (PLAN_ONLY.has(t)) problems.push(`${label}: ${t} plans or records progress; name the tool that does the work.`);
        else if (!facts.available.has(t)) problems.push(`${label}: ${t} needs ${facts.connectorOf.get(t) || "a connection"}, which isn't connected. Make connecting it a user step, or plan without it.`);
      }
    }
    if (s.owner === "user") {
      if (!USER_STEP_WHY.includes(raw?.why)) problems.push(`${label}: a user step needs why — approve, review, only_you or missing_info.`);
      if (facts.hasResume && (raw?.why === "missing_info" || raw?.why === "only_you") && ASKS_TARGET.test(s.text))
        problems.push(`${label} asks the user for their target, but their résumé is in the Library. Read it with docs_read and set the target yourself (a Muse step with tools docs_search, docs_read).`);
    }
  });
  if (list.length && !list.some(s => s?.owner === "muse")) problems.push("Every step is the user's. Plan the steps Muse's tools can do itself.");
  return problems;
}

// The facts checkPlan needs, from the turn's context.
// tools: activeTools(ctx); all: allTools(); connectors: CONNECTORS.
export function planFacts({ tools, all, connectors, docs }) {
  const connectorOf = new Map(all.filter(t => t.connector).map(t => [t.name, connectors[t.connector]?.name || t.connector]));
  return {
    allTools: new Set(all.map(t => t.name)),
    available: new Set(tools.map(t => t.name)),
    connectorOf,
    hasResume: (docs || []).some(looksLikeResume)
  };
}

const firstSentence = s => String(s || "").split(/(?<=\.)\s/)[0].slice(0, 160);

// What plan_context returns: everything to plan from, before writing a step.
export function planContext({ goal, tools, all, connectors, isOn, docs, goals }) {
  const job = isJobGoal(goal);
  const byFeature = new Map();
  for (const t of tools) {
    if (PLAN_ONLY.has(t.name)) continue;
    const f = all.find(a => a.name === t.name);
    const k = f?.connector || f?.feature || "other";
    if (!byFeature.has(k)) byFeature.set(k, []);
    byFeature.get(k).push(`${t.name}: ${firstSentence(t.description)}`);
  }
  const off = Object.entries(connectors).filter(([k]) => !isOn(k))
    .map(([k, c]) => `${c.name} (not connected; would add ${all.filter(t => t.connector === k).map(t => t.name).join(", ") || "its tools"})`);
  const resumes = (docs || []).filter(looksLikeResume).map(d => ({ doc_id: d.id, title: d.title }));
  return {
    can_do_now: Object.fromEntries(byFeature),
    not_connected: off,
    resume_in_library: resumes.length ? resumes : "none found",
    existing_goals: (goals || []).map(g => `${g.goal} (${g.steps.filter(s => s.status === "done").length}/${g.steps.length} done)`),
    playbook: job ? JOB_PLAYBOOK : GENERAL_PLAYBOOK,
    step_format: STEP_FORMAT,
    example: job ? JOB_EXAMPLE : GENERAL_EXAMPLE,
    checklist: CHECKLIST
  };
}

const STEP_FORMAT = `Each step: { "text": short imperative, "owner": "muse" | "user", "tools": [tools that do it] (Muse steps), "done_when": what must be true, "why": "approve" | "review" | "only_you" | "missing_info" (user steps) }. ${MIN_STEPS}-${MAX_STEPS} steps, in the order they happen.`;

const CHECKLIST = [
  "Facts first: anything a tool can look up (the résumé, the calendar, an email) is looked up before you write the plan, not made into a step that asks the user.",
  "Every Muse step names tools from can_do_now. Nothing from not_connected (make connecting it a user step instead).",
  "User steps are only what needs the user: approving, reviewing, something only they can do, or information no tool can find.",
  "Step 1 can start right now, this turn.",
  "Every step has a done_when you could check.",
  "Plan fresh: existing_goals are for avoiding duplicates, never a template to copy steps from."
];

const JOB_PLAYBOOK = `Job-search goal. Before create_goal:
1. If resume_in_library lists a résumé, docs_read it now. Take 1-3 job titles at the level of the most recent role and the location in its header (plus "remote"). Unless the user already named roles and location, this is the target; don't ask them to confirm it.
2. If there's no résumé, step 1 is a user step (why missing_info): add a résumé to the Library. Never invent a target.
Then plan in this shape, keeping only steps whose tools are in can_do_now:
- Set the target from the résumé (muse; docs_search, docs_read) — mark it done right after create_goal, since docs_read already ran, and state the target in one line inviting changes.
- Find openings on employers' hiring sites (muse; jobs_search). Muse can't search general job boards like Indeed or LinkedIn.
- Score the best matches and save only strong or possible fits, at most 5 (muse; score_fit, track_application).
- Tailor the résumé for each saved job (muse; docs_add) — the user reviews the drafts (user, why review).
- Apply (muse; browser_fill, browser_click — only if the Chrome extension is connected) — the user approves Submit (user, why approve).
- Watch Gmail for replies and log them (muse; mail_search, mail_read, track_application — only if Gmail is connected).
For "land N interviews in D days", also pass target_metric "interviews", target_count N and days D.
After create_goal, keep working through the Muse steps this turn; stop only where the user is needed.`;

const GENERAL_PLAYBOOK = `Before create_goal, look up what the plan depends on (web_search for facts, docs_search for the user's notes, calendar_list for their time) so the steps are concrete. Then write ${MIN_STEPS}-${MAX_STEPS} steps that Muse's tools can do, with user steps only where the user must decide, approve or act. After create_goal, start on step 1 this turn.`;

const JOB_EXAMPLE = {
  good: [
    { text: "Set target: Senior Product Manager or Product Lead, Detroit MI or remote", owner: "muse", tools: ["docs_search", "docs_read"], done_when: "1-3 titles and a location are stated from the résumé" },
    { text: "Find openings on employers' hiring sites", owner: "muse", tools: ["jobs_search"], done_when: "at least 5 current postings that match the target" },
    { text: "Score matches and save the best fits", owner: "muse", tools: ["score_fit", "track_application"], done_when: "up to 5 strong or possible fits are saved on the tracker" },
    { text: "Tailor the résumé for each saved job", owner: "muse", tools: ["docs_add"], done_when: "a tailored draft is in the Library for each saved job" },
    { text: "Review the tailored drafts", owner: "user", why: "review", done_when: "the user approved or edited each draft" }
  ],
  bad: [
    { text: "Confirm target roles and location", owner: "user", why: "missing_info", problem: "the résumé answers this — read it instead of asking" },
    { text: "Identify job boards", owner: "muse", tools: ["web_search"], problem: "not a step toward an interview, and Muse can't search job boards" },
    { text: "Apply to jobs", owner: "muse", tools: ["browser_fill"], problem: "browser_fill needs the Chrome extension; if it's not connected this can't run" }
  ]
};

const GENERAL_EXAMPLE = {
  good: [
    { text: "Research flights and two-night hotel options in budget", owner: "muse", tools: ["web_search"], done_when: "3 options each with price and link" },
    { text: "Pick the flight and hotel", owner: "user", why: "only_you", done_when: "the user chose one of each" }
  ],
  bad: [
    { text: "Think about the budget", owner: "user", why: "only_you", problem: "vague; say what decision, or have Muse research it" }
  ]
};
