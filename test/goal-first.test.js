// Dec 16 evals: asked to "create a goal: land an interview in 30 days", the
// model read the résumé, ran find_jobs and ended the turn with no goal. While a
// goal is being planned, find_jobs now waits (once) for create_goal; and a goal
// saved without its target gets it from its own words.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "../testkit/fake-db.js";

const goalsDb = [];
mock.module("../server/platform/data/db.js", { namedExports: { ...fakeDb, createGoal: async (userId, g) => { const goal = { id: "g" + (goalsDb.length + 1), ...g }; goalsDb.push(goal); return goal; } } });
const { setup, call } = await import("../testkit/agent.js");
const { targetFromText, holdUntilGoal, GOAL_FIRST } = await import("../server/agent/workflows/plan-goal/plan.js");

const museStep = (text, tools = ["docs_search"]) => ({ text, owner: "muse", tools, done_when: "it's done" });
const replies = t => (t.llm.seen.at(-1)?.messages || []).filter(m => m.role === "tool").map(m => String(m.content));

test("the target comes from the goal's words when the model leaves it out", () => {
  assert.deepEqual(targetFromText("Land at least one interview within 30 days"), { target_metric: "interviews", target_count: 1, days: 30 });
  assert.deepEqual(targetFromText("Send 10 applications in 2 weeks"), { target_metric: "applications", target_count: 10, days: 14 });
  assert.equal(targetFromText("Learn Rust"), null);
});

test("find_jobs is held once while a goal is planned and not yet created", () => {
  const planning = [{ tool: "plan_context" }];
  assert.equal(holdUntilGoal(planning, false), true);
  assert.equal(holdUntilGoal(planning, true), false, "only once a turn");
  assert.equal(holdUntilGoal([...planning, { tool: "create_goal", goal_id: "g1" }], false), false, "after create_goal");
  assert.equal(holdUntilGoal([], false), false, "a plain job search isn't held");
});

test("a turn that plans a goal: find_jobs before create_goal is held, the goal is saved with its target, then the search runs", async () => {
  const goal = "Get fit for a 10k race";
  const t = setup({ script: [
    { tools: [call("plan_context", { goal })] },
    { tools: [call("find_jobs", { themes: [{ titles: ["Coach"], domains: ["running"] }], location: "Detroit, MI" })] },
    { tools: [call("create_goal", { goal, steps: [museStep("Find a plan"), museStep("Find a race"), museStep("Book it")] })] },
    { tools: [call("find_jobs", { themes: [{ titles: ["Coach"], domains: ["running"] }], location: "Detroit, MI" })] },
    { text: "Goal created." }
  ] });
  await t.turn({ text: `please create a goal: ${goal}` });
  const out = replies(t);
  assert.ok(out.some(r => r.includes(GOAL_FIRST)), "the first find_jobs was held");
  assert.equal(t.repo.data.goals.length, 1, "the goal was saved");
  assert.equal(out.filter(r => r.includes(GOAL_FIRST)).length, 1, "held only once");
});

test("create_goal without target fields saves the target from the goal's words", async () => {
  const goal = "Land at least one interview within 30 days";
  const t = setup({ script: [
    { tools: [call("plan_context", { goal })] },
    { tools: [call("create_goal", { goal, steps: [{ text: "Add your résumé to the Library", owner: "user", why: "missing_info", done_when: "a résumé is in the Library" }, museStep("Find, score and rank openings", ["find_jobs", "track_application"]), { text: "Pick the jobs to apply to", owner: "user", why: "only_you", done_when: "picked" }] })] },
    { text: "ok" }
  ] });
  await t.turn({ text: `please create a goal: ${goal}` });
  const saved = t.repo.data.goals[0];
  assert.ok(saved, "saved: " + replies(t).join("\n").slice(0, 600));
  assert.deepEqual(saved.target, { metric: "interviews", count: 1 });
  assert.ok(saved.deadline, "a deadline 30 days out");
});

test("a job goal with no résumé in the Library must start with the user adding one", async () => {
  const goal = "Get one interview within a month";
  const t = setup({ script: [
    { tools: [call("plan_context", { goal })] },
    // The model's plan from the Dec 16 eval: a target made up from memory.
    { tools: [call("create_goal", { goal, steps: [museStep("Set the target: AI Engineer roles in applied AI, Detroit or remote", ["docs_read"]), museStep("Find openings", ["find_jobs"]), { text: "Pick jobs", owner: "user", why: "only_you", done_when: "picked" }] })] },
    { tools: [call("create_goal", { goal, steps: [{ text: "Add your résumé to the Library", owner: "user", why: "missing_info", done_when: "a résumé is in the Library" }, museStep("Find openings", ["find_jobs"]), { text: "Pick jobs", owner: "user", why: "only_you", done_when: "picked" }] })] },
    { text: "ok" }
  ] });
  await t.turn({ text: `please create a goal: ${goal}` });
  assert.ok(replies(t).some(r => /There's no résumé in the Library, so step 1 must be the user adding one/.test(r)), "the invented target was refused");
  assert.equal(t.repo.data.goals.length, 1);
  assert.equal(t.repo.data.goals[0].steps[0].owner, "user");
});

test("plan_context gives the exact step 1 when a job search has no résumé", async () => {
  const { planContext } = await import("../server/agent/workflows/plan-goal/plan.js");
  const base = { goal: "Get one interview within a month", tools: [], all: [], connectors: {}, isOn: () => true, goals: [], memory: [{ fact: "Moving toward applied AI PM roles" }] };
  const none = planContext({ ...base, docs: [] });
  assert.deepEqual(none.first_step, { text: "Add your résumé to the Library", owner: "user", why: "missing_info", done_when: "a résumé is in the Library" });
  assert.match(none.first_step_note, /word for word/);
  assert.equal(planContext({ ...base, docs: [{ id: "d1", title: "My resume", text: "Product manager" }] }).first_step, undefined);
  assert.equal(planContext({ ...base, goal: "Plan a trip to Lisbon", docs: [] }).first_step, undefined);
});

test("a Muse step whose wording names its tools gets them; any other step without tools is still refused", async () => {
  const { fillObviousTools, planFacts } = await import("../server/agent/workflows/plan-goal/plan.js");
  const facts = { available: new Set(["docs_search", "docs_read", "find_jobs", "track_application", "tailor_resume", "web_search"]) };
  const m = text => ({ text, owner: "muse", done_when: "done" });
  const { steps, filled } = fillObviousTools([
    m("Set target: Senior Product Manager roles in Detroit, MI or remote"),
    m("Find, score and rank openings for each theme"),
    m("Tailor a résumé for each job the user picks"),
    m("Share the itinerary with the user"),
    { text: "Pick jobs", owner: "user", why: "only_you", done_when: "picked" },
    { ...m("Pick themes"), tools: ["web_search"] }
  ], facts);
  assert.deepEqual(steps.map(s => s.tools || null), [["docs_search", "docs_read"], ["find_jobs", "track_application"], ["tailor_resume"], null, null, ["web_search"]]);
  assert.equal(filled.length, 3);
  // Only tools available now.
  assert.equal(fillObviousTools([m("Tailor my résumé")], { available: new Set() }).steps[0].tools, undefined);
});

test("create_goal saves a plan whose 'Set target' step named no tools, with the tools filled in", async () => {
  const resume = { id: "d1", title: "My resume", text: "Ling Wang\nProduct manager. Experience 2018 - 2024." };
  const goal = "Land at least one interview within 30 days";
  const t = setup({ repoSeed: { docs: [resume] }, script: [
    { tools: [call("plan_context", { goal }), call("docs_read", { doc_id: "d1" })] },
    { tools: [call("create_goal", { goal, steps: [
      { text: "Set target: Senior Product Manager roles in Detroit, MI or remote", owner: "muse", done_when: "target stated" },
      { text: "Find, score and rank openings", owner: "muse", tools: ["find_jobs", "track_application"], done_when: "a ranked shortlist" },
      { text: "Pick which jobs to apply to", owner: "user", why: "only_you", done_when: "picked" }] })] },
    { text: "ok" }
  ] });
  await t.turn({ text: `please create a goal: ${goal}` });
  const saved = t.repo.data.goals[0];
  assert.ok(saved, replies(t).join("\n").slice(0, 600));
  assert.deepEqual(saved.steps[0].tools, ["docs_search", "docs_read"]);
});
