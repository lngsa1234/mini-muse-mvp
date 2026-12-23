import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPlan, planContext, isJobGoal } from "../server/agent/workflows/plan-goal/plan.js";
import { looksLikeResume, rankDocs } from "../public/js/features/library/rank.js";
import { normPlanStep, revisePlan, goalContext } from "../public/js/features/goals/model.js";
import { planningFromTrajectory } from "../evals/real-conversations/plan-scores.mjs";
import { gradePlan } from "../evals/engine/score.mjs";
import { PLAN_CASES } from "../evals/engine/collect-cases.js";

const facts = (over = {}) => ({
  allTools: new Set(["docs_search", "docs_read", "jobs_search", "score_fit", "track_application", "docs_add", "mail_search", "web_search", "create_goal"]),
  available: new Set(["docs_search", "docs_read", "jobs_search", "score_fit", "track_application", "docs_add", "web_search", "create_goal"]),
  connectorOf: new Map([["mail_search", "Gmail"]]),
  hasResume: true,
  ...over
});
const m = (text, tools) => ({ text, owner: "muse", tools, done_when: "done" });
const good = [m("Set target from the résumé", ["docs_search", "docs_read"]), m("Find openings", ["jobs_search"]), m("Score and save fits", ["score_fit", "track_application"]), { text: "Review drafts", owner: "user", why: "review", done_when: "approved" }];

test("checkPlan: a plan of Muse steps with real tools and user steps with a reason passes", () => {
  assert.deepEqual(checkPlan(good, facts()), []);
});

test("checkPlan: problems are structural and reported together", () => {
  const p = checkPlan([
    { text: "Confirm target roles and location", owner: "user", why: "missing_info", done_when: "told" },
    m("Watch Gmail", ["mail_search"]),
    m("Do magic", ["teleport"]),
    m("Plan it", ["create_goal"]),
    { text: "Find openings", owner: "muse", tools: [] },
    { text: "Decide", owner: "user", done_when: "decided" }
  ], facts());
  const all = p.join("\n");
  assert.match(all, /Step 1 .* résumé is in the Library/);
  assert.match(all, /Step 2 .* mail_search needs Gmail, which isn't connected/);
  assert.match(all, /Step 3 .* no tool called teleport/);
  assert.match(all, /Step 4 .* create_goal plans or records progress/);
  assert.match(all, /Step 5 .* must name the tools/);
  assert.match(all, /Step 5 .* add done_when/);
  assert.match(all, /Step 6 .* needs why/);
});

test("checkPlan: asking for the target is fine with no résumé; bare strings, wrong sizes and all-user plans aren't", () => {
  const ask = [{ text: "Add your résumé or tell me your target roles", owner: "user", why: "missing_info", done_when: "a résumé is in the Library" }, m("Find openings", ["jobs_search"]), m("Score fits", ["score_fit"])];
  assert.deepEqual(checkPlan(ask, facts({ hasResume: false })), []);
  assert.match(checkPlan(["a", "b", "c"], facts()).join(), /not a bare string/);
  assert.match(checkPlan(good.slice(0, 2), facts()).join(), /3 to 6 steps/);
  const users = [1, 2, 3].map(i => ({ text: "Do " + i, owner: "user", why: "only_you", done_when: "x" }));
  assert.match(checkPlan(users, facts()).join(), /Every step is the user's/);
});

test("looksLikeResume finds a résumé that never says 'résumé', and search for 'résumé' returns it", () => {
  const cv = { id: "d1", title: "Ling_Wang_General_Product Manager_120426", text: "Ling Wang\nling@lingmail.net\n\nSUMMARY\nPM\n\nPROFESSIONAL EXPERIENCE\nFord 2019 - 2025\nAcme 2015 - 2019\n\nEDUCATION\nPhD\n\nSKILLS\nSQL" };
  const notes = { id: "d2", title: "Learning circle notes", text: "agents and evals" };
  const trip = { id: "d3", title: "5-Day New York Trip Parameters", text: "Budget 1500. Dates in March." };
  assert.equal(looksLikeResume(cv), true);
  assert.equal(looksLikeResume(notes), false);
  assert.equal(looksLikeResume(trip), false);
  assert.equal(looksLikeResume({ title: "My CV", text: "" }), true);
  const hits = rankDocs([notes, cv, trip], "résumé");
  assert.equal(hits[0].doc_id, "d1");
  assert.equal(hits[0].looks_like, "résumé");
  assert.deepEqual(rankDocs([notes, trip], "résumé"), []);
  assert.equal(rankDocs([notes, cv], "evals")[0].doc_id, "d2", "other searches are unchanged");
});

test("planContext: the job playbook for job goals, available tools without planning tools, unconnected apps, goals by title", () => {
  const tools = [{ name: "docs_read", description: "Read a document. More." }, { name: "create_goal", description: "x" }];
  const all = [{ name: "docs_read", feature: "library" }, { name: "create_goal", feature: "goals" }, { name: "mail_search", feature: "connectors", connector: "mail" }];
  const c = planContext({ goal: "land 2 interviews", tools, all, connectors: { mail: { name: "Gmail" } }, isOn: () => false, docs: [], goals: [{ goal: "Old goal", steps: [{ text: "Confirm target roles", status: "todo" }] }] });
  assert.deepEqual(c.can_do_now, { library: ["docs_read: Read a document."] });
  assert.deepEqual(c.not_connected, ["Gmail (not connected; would add mail_search)"]);
  assert.equal(c.resume_in_library, "none found");
  assert.deepEqual(c.existing_goals, ["Old goal (0/1 done)"], "titles only, so old steps aren't copied");
  assert.match(c.playbook, /^Job-search goal/);
  assert.match(planContext({ goal: "plan a Chicago trip", tools, all, connectors: {}, isOn: () => true }).playbook, /^Before create_goal, look up/);
  assert.equal(isJobGoal("Get 3 interviews"), true);
  assert.equal(isJobGoal("Run a 10k"), false);
});

test("plan steps keep owner, tools and done_when through storage, revision and the prompt", () => {
  assert.deepEqual(normPlanStep({ text: " Find openings ", owner: "muse", tools: ["jobs_search", "jobs_search"], done_when: "5 postings", status: "doing", junk: 1 }),
    { text: "Find openings", status: "doing", owner: "muse", tools: ["jobs_search"], doneWhen: "5 postings" });
  assert.deepEqual(normPlanStep("Old step"), { text: "Old step", status: "todo" });
  const next = revisePlan([{ text: "Find openings", status: "done" }], [m("Find openings", ["jobs_search"]), { text: "Review", owner: "user", why: "review", done_when: "ok" }]);
  assert.equal(next[0].status, "done");
  assert.deepEqual(next[0].tools, ["jobs_search"]);
  assert.equal(next[1].why, "review");
  const text = goalContext({ id: "g1", goal: "G", steps: [{ ...normPlanStep(m("Find openings", ["jobs_search"])) }, { ...normPlanStep({ text: "Review", owner: "user", why: "review", done_when: "ok" }) }] });
  assert.match(text, /1\. \[todo\] Find openings \(Muse: jobs_search\) — done when done/);
  assert.match(text, /2\. \[todo\] Review \(you: review\) — done when ok/);
});

const tool = (name, input, ok = true, output = "") => ({ type: "tool", name, input: JSON.stringify(input), output, ok });

test("planning metrics from a real turn: facts first, first try, Muse's share, started", () => {
  const good = planningFromTrajectory({ steps: [tool("plan_context", {}), tool("docs_read", {}), tool("create_goal", { steps: [m("a", ["x"]), m("b", ["y"]), { text: "c", owner: "user" }] }), tool("jobs_search", {})] });
  assert.deepEqual(good.scores, { gathered_first: 1, first_try: 1, muse_share: 67, started: 1 });
  assert.equal(good.verdict, "pass");
  const dec10 = planningFromTrajectory({ steps: [tool("create_goal", { steps: ["Confirm target roles and location"] }, false, "Error: Step “Confirm target roles and location” asks the user"), tool("create_goal", { steps: ["Read your résumé"] }), tool("docs_search", {})] });
  assert.deepEqual(dec10.scores, { gathered_first: 0, first_try: 0, started: 1 });
  assert.equal(dec10.verdict, "fail");
  assert.match(dec10.summary, /planned before calling plan_context; create_goal refused first/);
  assert.equal(planningFromTrajectory({ steps: [tool("docs_search", {})] }), null);
});

test("gradePlan scores a run against a plan case", () => {
  const c = PLAN_CASES.find(x => x.id === "plan-job-reads-resume");
  const steps = [m("Set target: Senior Product Manager, Detroit or remote", ["docs_search", "docs_read"]), m("Find, score and rank openings", ["find_jobs", "track_application"]), m("Score a posting the user sends", ["score_fit"])];
  const run = { calls: [{ name: "plan_context" }, { name: "docs_read" }, { name: "create_goal", input: { steps, target_metric: "interviews", target_count: 3, days: 30 } }, { name: "update_step" }, { name: "find_jobs" }] };
  const g = gradePlan(c, run);
  assert.deepEqual(g.failures, []);
  assert.deepEqual(g.metrics, { gathered_first: 1, first_try: 1, muse_share: 100, started: 1 });
  const lazy = gradePlan(c, { calls: [{ name: "create_goal", input: { steps: steps.slice(1) }, error: "Call plan_context first" }] });
  assert.ok(lazy.failures.some(f => /never succeeded/.test(f)));
  assert.ok(lazy.failures.some(f => /before calling plan_context/.test(f)));
});

test("job planning asks once about direction when memory doesn't say, and uses the answer the same turn", async () => {
  const { knowsDirection } = await import("../server/agent/workflows/plan-goal/plan.js");
  const base = { goal: "Land at least one interview within 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "d1", title: "My CV", text: "" }], goals: [] };
  const ask = planContext({ ...base, memory: [] });
  assert.match(ask.ask_first, /ask the user one open question and stop/);
  assert.match(ask.ask_first, /name its field from the résumé/);
  const known = planContext({ ...base, memory: [{ fact: "Moving toward applied AI and agent platform PM roles" }] });
  assert.equal(known.ask_first, undefined);
  const answering = planContext({ ...base, memory: [], userText: "Something new: applied AI and agent platforms, also open to automotive AI", lastAssistantText: "Are you targeting roles like your last one at Ford, or moving toward something new?" });
  assert.equal(answering.ask_first, undefined);
  assert.match(answering.direction_from_user, /applied AI and agent platforms/);
  assert.equal(planContext({ ...base, goal: "Plan a trip to Chicago", memory: [] }).ask_first, undefined, "only for job goals");
  assert.equal(knowsDirection([{ fact: "Prefers remote or Detroit-area roles" }]), true);
  assert.equal(knowsDirection([{ fact: "Vegetarian" }, { fact: "Has two cats" }]), false);
});

test("résumé matching understands accents (\\b doesn't), without matching look-alikes", async () => {
  const { RESUME_OR_LETTER, RESUME_WORD } = await import("../public/js/core/words.js");
  for (const s of ["Tailor the résumé for each", "Update résumé.", "Tailored Résumé for Tekmetric", "my resume", "résumés", "my CV", "a cover letter"]) assert.ok(RESUME_OR_LETTER.test(s), s);
  for (const s of ["presumed", "CVS pharmacy", "Land an interview"]) assert.ok(!RESUME_OR_LETTER.test(s), s);
  assert.ok(!RESUME_WORD.test("a cover letter"));
  assert.equal(isJobGoal("Polish my résumé"), true);
});

test("the direction question is open-ended, never asked twice, and a bare 'yes' means plan from the résumé", () => {
  const base = { goal: "Land at least one interview within 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "d1", title: "My CV", text: "" }], goals: [], memory: [] };
  assert.match(planContext(base).ask_first, /not yes or no/);
  const q = "Before I create the goal, are you targeting roles similar to your most recent position, or looking to move into something new?";
  const yes = planContext({ ...base, userText: "yes", lastAssistantText: q });
  assert.equal(yes.ask_first, undefined, "asked once already");
  assert.match(yes.direction_note, /didn't name a direction\. Don't ask again/);
  const real = planContext({ ...base, userText: "AI", lastAssistantText: q });
  assert.equal(real.direction_from_user, "AI", "a one-word real answer counts");
});
