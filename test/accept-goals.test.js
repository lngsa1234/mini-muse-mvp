// Acceptance tests: Goals (docs/specs/goals.md), server criteria.
// The database is replaced with an in-memory fake; the model is scripted.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "../testkit/fake-db.js";

const goalsDb = [];
mock.module("../server/db.js", { namedExports: { ...fakeDb, createGoal: async (userId, g) => { const goal = { id: "g" + (goalsDb.length + 1), ...g }; goalsDb.push(goal); return goal; } } });
const goalsApi = await import("../server/goals.js");
const { setup, call, waitForEvent, toolReply, U } = await import("../testkit/agent.js");
const { answerWait } = await import("../server/agent/runtime.js");

const steps = n => Array.from({ length: n }, (_, i) => `Step ${i + 1}`);
// A structured plan step, as create_goal and revise_plan take them.
const museStep = (text, tools = ["docs_search"]) => ({ text, owner: "muse", tools, done_when: "it's done" });
const plan = n => steps(n).map(t => museStep(t));
const planFirst = goal => ({ tools: [call("plan_context", { goal })] });
const jobGoal = (applications = []) => ({ id: "g1", goal: "Land 3 interviews", steps: steps(3).map(text => ({ text, status: "todo" })), applications });

test("goals AC2: create_goal with fewer than 3 or more than 6 steps is refused", async () => {
  for (const n of [0, 2, 7]) {
    const t = setup({ script: [planFirst("Get fit"), { tools: [call("create_goal", { goal: "Get fit", steps: plan(n) })] }, { text: "ok" }] });
    await t.turn({ text: "make a goal" });
    assert.match(toolReply(t.llm, 2), /A plan needs 3 to 6 steps/);
    assert.equal(t.repo.data.goals.length, 0);
  }
  for (const n of [3, 6]) {
    const t = setup({ script: [planFirst("Get fit"), { tools: [call("create_goal", { goal: "Get fit", steps: plan(n) })] }, { text: "ok" }] });
    await t.turn({ text: "make a goal" });
    assert.equal(t.repo.data.goals[0].steps.length, n);
    assert.deepEqual(t.repo.data.goals[0].steps[0], { text: "Step 1", status: "todo", owner: "muse", tools: ["docs_search"], doneWhen: "it's done" });
  }
});

test("goals AC13: create_goal without plan_context earlier in the turn is refused", async () => {
  const t = setup({ script: [{ tools: [call("create_goal", { goal: "Get fit", steps: plan(3) })] }, { text: "ok" }] });
  await t.turn({ text: "make a goal" });
  assert.match(toolReply(t.llm), /^Error: Call plan_context first/);
  assert.equal(t.repo.data.goals.length, 0);
});

test("goals AC14: plan_context gathers what to plan from: tools available now, apps not connected, the résumé, existing goals", async () => {
  const resume = { id: "d1", title: "Ling_Wang_PM_120426", text: "Ling Wang\nling@example.com\n\nSummary\nProduct manager.\n\nExperience\nFord 2019 - 2025\nAcme 2015 - 2019\n\nEducation\nPhD" };
  const t = setup({ repoSeed: { docs: [resume], goals: [jobGoal()] }, script: [planFirst("Land 3 interviews in 30 days"), { text: "ok" }] });
  await t.turn({ text: "make a goal" });
  const out = JSON.parse(toolReply(t.llm));
  assert.deepEqual(out.resume_in_library, [{ doc_id: "d1", title: "Ling_Wang_PM_120426" }]);
  assert.ok(Object.values(out.can_do_now).flat().some(l => l.startsWith("docs_read:")));
  assert.ok(!Object.values(out.can_do_now).flat().some(l => l.startsWith("create_goal:")), "planning tools aren't work");
  assert.deepEqual(out.existing_goals, ["Land 3 interviews (0/3 done)"]);
  assert.match(out.playbook, /^Job-search goal/);
  assert.ok(out.example.good.length && out.example.bad.length);
});

test("goals AC15: a plan whose steps don't say who does them, or ask the user what the résumé says, is refused with every problem at once", async () => {
  const resume = { id: "d1", title: "My resume", text: "..." };
  const bad = [
    { text: "Confirm target roles and location", owner: "user", why: "missing_info", done_when: "the user said" },
    { text: "Search Gmail for recruiter replies", owner: "muse", tools: ["mail_search"], done_when: "replies logged" },
    "Apply to jobs"
  ];
  const t = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land an interview"), { tools: [call("create_goal", { goal: "Land an interview", steps: bad })] }, { text: "ok" }] });
  await t.turn({ text: "make a goal" });
  assert.match(toolReply(t.llm, 2), /not a bare string/);

  const t2 = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land an interview"), { tools: [call("create_goal", { goal: "Land an interview", steps: bad.slice(0, 2).concat([{ text: "Tailor the résumé", owner: "muse", tools: ["create_goal"], done_when: "drafts saved" }]) })] }, { text: "ok" }] });
  await t2.turn({ text: "make a goal" });
  const reply = toolReply(t2.llm, 2);
  assert.match(reply, /asks the user for their target, but their résumé is in the Library/);
  assert.match(reply, /mail_search needs Gmail, which isn't connected/);
  assert.match(reply, /create_goal plans or records progress/);
  assert.equal(t2.repo.data.goals.length, 0);
});

test("goals AC16: a structured step is only marked done by one of its own tools", async () => {
  const goal = { id: "g1", goal: "Plan a trip", steps: [museStep("Find hotels", ["web_search"]), museStep("Read my notes", ["docs_search"]), museStep("Book", ["web_search"])].map(s => ({ ...s, doneWhen: s.done_when, done_when: undefined, status: "todo" })), applications: [] };
  const t = setup({ repoSeed: { goals: [goal], docs: [{ id: "d1", title: "trip notes", text: "hotel ideas" }] },
    script: [{ tools: [call("docs_search", { query: "hotel" })] }, { tools: [call("update_step", { goal_id: "g1", step: 1, status: "done", evidence: "docs_search" })] }, { tools: [call("update_step", { goal_id: "g1", step: 2, status: "done", evidence: "docs_search" })] }, { text: "ok" }] });
  await t.turn({ text: "work on my trip" });
  assert.match(toolReply(t.llm, 2), /its tools \(web_search\) haven't run this turn/);
  assert.equal(t.repo.data.goals[0].steps[0].status, "todo");
  assert.equal(t.repo.data.goals[0].steps[1].status, "done");
});

test("goals AC4: marking a step done citing a tool that didn't run is refused, naming the tools that did", async () => {
  const goal = { id: "g1", goal: "Find a PM role", steps: steps(3).map(text => ({ text, status: "todo" })), applications: [] };
  const t = setup({ repoSeed: { goals: [goal] }, services: { webSearch: async () => ({ status: 200, json: { results: [] } }) },
    script: [{ tools: [call("web_search", { query: "PM roles Detroit" })] }, { tools: [call("update_step", { goal_id: "g1", step: 2, status: "done", evidence: "jobs_search" })] }, { text: "ok" }] });
  await t.turn({ text: "work on my goal" });
  assert.match(toolReply(t.llm, 2), /Tools used this turn: web_search/);
  assert.equal(t.repo.data.goals[0].steps[1].status, "todo");
});

test("goals AC5: jobs_search with neither keywords nor boards is refused", async () => {
  let searched = false;
  const t = setup({ services: { jobsSearch: async () => { searched = true; return { status: 200, json: { jobs: [] } }; } }, script: [{ tools: [call("jobs_search", {})] }, { text: "ok" }] });
  await t.turn({ text: "find jobs" });
  assert.match(toolReply(t.llm), /give keywords \(the job title\)/);
  assert.equal(searched, false);
});

test("goals AC6: score_fit without a résumé in the Library asks the user to add one", async () => {
  const t = setup({ script: [{ tools: [call("score_fit", { company: "Acme", role: "PM", posting_text: "x".repeat(300) })] }, { text: "ok" }] });
  await t.turn({ text: "score this job" });
  assert.match(toolReply(t.llm), /No résumé in the Library\. Ask the user to add their résumé/);
});

test("goals AC7: marking a job applied with no proof and no word from the user is refused", async () => {
  const t = setup({ repoSeed: { goals: [jobGoal([{ company: "Acme", role: "PM", status: "drafted" }])] },
    script: [{ tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "applied" })] }, { text: "ok" }] });
  await t.turn({ text: "how is Acme going?" });
  assert.match(toolReply(t.llm), /^Error: Cannot mark Acme · PM as applied/);
  assert.equal(t.repo.data.goals[0].applications[0].status, "drafted");
});

test("goals AC8: counting an interview from an employer's email asks the user to confirm", async () => {
  const google = async action => action === "mail/search" ? { messages: [{ id: "m1", subject: "Interview with Acme" }] } : {};
  const t = setup({ google, repoSeed: { goals: [jobGoal([{ company: "Acme", role: "PM", status: "applied" }])] },
    script: [{ tools: [call("mail_search", { query: "Acme" })] }, { tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "interview" })] }, { text: "ok" }] });
  const running = t.turn({ text: "did Acme reply?" });
  const msg = await waitForEvent(t.events, "msg", 5);
  const card = msg.acts.find(a => a.approval === "pending");
  assert.equal(card.card.heading, "Count this as an interview?");
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied", "not counted before the answer");
  await answerWait(t.store, U, card.id, { answer: true });
  await running;
  assert.equal(t.repo.data.goals[0].applications[0].status, "interview");
});

test("goals AC9: revise_plan shows a before/after card and changes nothing unless approved", async () => {
  const t = setup({ repoSeed: { goals: [jobGoal()] }, script: [planFirst("Land 3 interviews"), { tools: [call("revise_plan", { goal_id: "g1", steps: [museStep("Step 1"), museStep("Step 2"), { text: "Call a recruiter", owner: "user", why: "only_you", done_when: "the call happened" }] })] }, { text: "ok" }] });
  const running = t.turn({ text: "swap the last step for calling a recruiter" });
  const msg = await waitForEvent(t.events, "msg", 4);
  const card = msg.acts.find(a => a.approval === "pending");
  assert.match(card.card.heading, /^Change the plan for/);
  assert.ok(card.card.rows.length > 0);
  await answerWait(t.store, U, card.id, { answer: false });
  await running;
  assert.deepEqual(t.repo.data.goals[0].steps.map(s => s.text), steps(3));
});

test("goals AC10: revise_plan with fewer than 3 or more than 6 steps is refused", async () => {
  for (const n of [2, 7]) {
    const t = setup({ repoSeed: { goals: [jobGoal()] }, script: [planFirst("Land 3 interviews"), { tools: [call("revise_plan", { goal_id: "g1", steps: plan(n) })] }, { text: "ok" }] });
    await t.turn({ text: "change the plan" });
    assert.match(toolReply(t.llm, 2), /A plan needs 3 to 6 steps/);
  }
});

test("goals AC11: when the user says they applied, Muse can mark the job applied", async () => {
  const t = setup({ repoSeed: { goals: [jobGoal([{ company: "Acme", role: "PM", status: "drafted" }])] },
    script: [{ tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "applied" })] }, { text: "Marked it applied." }] });
  await t.turn({ text: "I applied to the Acme PM job this morning" });
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
  // Saying you haven't applied is not the same.
  const no = setup({ repoSeed: { goals: [jobGoal([{ company: "Acme", role: "PM", status: "drafted" }])] },
    script: [{ tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "applied" })] }, { text: "ok" }] });
  await no.turn({ text: "I haven't applied to Acme yet" });
  assert.equal(no.repo.data.goals[0].applications[0].status, "drafted");
});

test("goals AC12: the goals API refuses a goal with fewer than 3 or more than 6 steps", async () => {
  for (const n of [1, 7]) {
    const out = await goalsApi.handleCreate("u1", { goal: "Get fit", steps: steps(n) });
    assert.deepEqual([out.status, out.json.error], [400, "a goal needs 3 to 6 steps"]);
  }
  assert.equal((await goalsApi.handleCreate("u1", { goal: "Get fit", steps: steps(4) })).status, 201);
});

test("goals: the target step needs the résumé opened with docs_read, not just found", async () => {
  const docs = [{ id: "d_cv", title: "Ling résumé", text: "Senior Product Manager, Ford. Detroit, MI. Résumé experience skills.", t: 1 }];
  const goal = () => ({ id: "g1", goal: "Land 1 interview", steps: ["Read your résumé and set target roles and location", "Find openings", "Apply"].map(text => ({ text, status: "todo" })), applications: [] });
  const found = setup({ repoSeed: { goals: [goal()], docs }, script: [{ tools: [call("docs_search", { query: "résumé" })] }, { tools: [call("update_step", { goal_id: "g1", step: 1, status: "done", evidence: "docs_search" })] }, { text: "ok" }] });
  await found.turn({ text: "work on my goal" });
  assert.match(toolReply(found.llm, 2), /open the résumé with docs_read/);
  assert.equal(found.repo.data.goals[0].steps[0].status, "todo");
  const read = setup({ repoSeed: { goals: [goal()], docs }, script: [{ tools: [call("docs_search", { query: "résumé" })] }, { tools: [call("docs_read", { doc_id: "d_cv" })] }, { tools: [call("update_step", { goal_id: "g1", step: 1, status: "done", evidence: "docs_read" })] }, { text: "ok" }] });
  await read.turn({ text: "work on my goal" });
  assert.equal(read.repo.data.goals[0].steps[0].status, "done");
});

test("goals: a new job is saved only after score_fit, unless the user asked to save it", async () => {
  const unscored = setup({ repoSeed: { goals: [jobGoal()] }, script: [{ tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "saved" })] }, { text: "ok" }] });
  await unscored.turn({ text: "find me jobs" });
  assert.match(toolReply(unscored.llm), /^Error: Cannot save Acme · PM: score it with score_fit first/);
  assert.equal(unscored.repo.data.goals[0].applications.length, 0);
  const asked = setup({ repoSeed: { goals: [jobGoal()] }, script: [{ tools: [call("track_application", { goal_id: "g1", company: "Acme", role: "PM", status: "saved" })] }, { text: "ok" }] });
  await asked.turn({ text: "please save the Acme PM job" });
  assert.equal(asked.repo.data.goals[0].applications[0].status, "saved");
});
