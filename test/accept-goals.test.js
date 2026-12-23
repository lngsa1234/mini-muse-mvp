// Acceptance tests: Goals (docs/specs/goals.md), server criteria.
// The database is replaced with an in-memory fake; the model is scripted.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "../testkit/fake-db.js";

const goalsDb = [];
mock.module("../server/platform/data/db.js", { namedExports: { ...fakeDb, createGoal: async (userId, g) => { const goal = { id: "g" + (goalsDb.length + 1), ...g }; goalsDb.push(goal); return goal; } } });
const goalsApi = await import("../server/platform/data/goals.js");
const { setup, call, waitForEvent, waitForCard, toolReply, U } = await import("../testkit/agent.js");
const { answerWait } = await import("../server/agent/orchestrator/turn.js");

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

test("goals AC13: create_goal without plan_context is refused once, with plan_context's facts, and the next call succeeds", async () => {
  const t = setup({ script: [{ tools: [call("create_goal", { goal: "Get fit", steps: plan(3) }, "c1")] }, { tools: [call("create_goal", { goal: "Get fit", steps: plan(3) }, "c2")] }, { text: "ok" }] });
  await t.turn({ text: "go" }); // no goal request, so the runtime gathers nothing: the tool's own fallback
  const first = toolReply(t.llm);
  assert.match(first, /^Error: The plan needs changes before it can be saved:\n- You hadn't called plan_context: its result is below/);
  assert.match(first, /"plan_context":\{"can_do_now"/);
  assert.equal(t.repo.data.goals.length, 1, "saved on the second call, with no separate plan_context call needed");
});

test("goals AC14: plan_context gathers what to plan from: tools available now, apps not connected, the résumé, existing goals", async () => {
  const resume = { id: "d1", title: "Ling_Wang_PM_120426", text: "Ling Wang\nling@lingmail.net\n\nSummary\nProduct manager.\n\nExperience\nFord 2019 - 2025\nAcme 2015 - 2019\n\nEducation\nPhD" };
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
  const readResume = { tools: [call("docs_read", { doc_id: "d1" })] };
  const bad = [
    { text: "Confirm target roles and location", owner: "user", why: "missing_info", done_when: "the user said" },
    { text: "Search Gmail for recruiter replies", owner: "muse", tools: ["mail_search"], done_when: "replies logged" },
    "Apply to jobs"
  ];
  const t = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land an interview"), readResume, { tools: [call("create_goal", { goal: "Land an interview", steps: bad })] }, { text: "ok" }] });
  await t.turn({ text: "make a goal" });
  assert.match(toolReply(t.llm, 3), /not a bare string/);

  const t2 = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land an interview"), readResume, { tools: [call("create_goal", { goal: "Land an interview", steps: bad.slice(0, 2).concat([{ text: "Tailor the résumé", owner: "muse", tools: ["create_goal"], done_when: "drafts saved" }]) })] }, { text: "ok" }] });
  await t2.turn({ text: "make a goal" });
  const reply = toolReply(t2.llm, 3);
  assert.match(reply, /asks the user for their target, but their résumé is in the Library/);
  assert.match(reply, /mail_search needs Gmail, which isn't connected/);
  assert.match(reply, /create_goal plans or records progress/);
  assert.equal(t2.repo.data.goals.length, 0);
});

test("goals AC21: a job plan made without reading the résumé is refused once, with the résumé and every other problem, then saved", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager at Ford, connected vehicle. Experience 2018 - 2024." };
  const askTarget = [{ text: "Confirm target roles and location", owner: "user", tools: [], why: "missing_info", done_when: "told" }, museStep("Find openings", ["find_jobs"]), { text: "Apply", owner: "muse", tools: [], done_when: "applied" }];
  const fixed = [museStep("Set target: Senior PM, connected vehicle or applied AI", ["docs_read"]), museStep("Find openings", ["find_jobs"]), { text: "Approve each submission", owner: "user", tools: [], why: "approve", done_when: "approved" }];
  const t = setup({ repoSeed: { docs: [resume] }, script: [{ tools: [call("create_goal", { goal: "Land an interview in 30 days", steps: askTarget }, "c1")] }, { tools: [call("create_goal", { goal: "Land an interview in 30 days", steps: fixed }, "c2")] }, { text: "ok" }] });
  await t.turn({ text: "go" }); // no goal request, so the runtime gathers nothing: the tool's own fallback
  const first = toolReply(t.llm);
  assert.match(first, /You hadn't called plan_context/);
  assert.match(first, /You hadn't read the résumé: it's below as resume/);
  assert.match(first, /asks the user for their target, but their résumé is in the Library/);
  assert.match(first, /Step 3 .* a Muse step must name the tools/);
  assert.match(first, /"resume":\{"doc_id":"d1"/);
  assert.equal(t.repo.data.goals.length, 1, "one refusal, then saved");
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
  const card = await waitForCard(t.events);
  assert.equal(card.card.heading, "Count this as an interview?");
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied", "not counted before the answer");
  await answerWait(t.store, U, card.id, { answer: true });
  await running;
  assert.equal(t.repo.data.goals[0].applications[0].status, "interview");
});

test("goals AC9: revise_plan shows a before/after card and changes nothing unless approved", async () => {
  const t = setup({ repoSeed: { goals: [jobGoal()] }, script: [planFirst("Land 3 interviews"), { tools: [call("revise_plan", { goal_id: "g1", steps: [museStep("Step 1"), museStep("Step 2"), { text: "Call a recruiter", owner: "user", why: "only_you", done_when: "the call happened" }] })] }, { text: "ok" }] });
  const running = t.turn({ text: "swap the last step for calling a recruiter" });
  const card = await waitForCard(t.events);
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

// score_fit's model reply for a scripted turn: fixed rubric scores and posting facts.
const fitReply = (level, facts = {}) => ({ scores: { role: level, seniority: level, skills: level, domain: level, logistics: level }, reasons: {}, keywords: [], dealbreakers: [], summary: "", facts: { work_model: "remote", closed: false, ...facts } });

test("goals AC17: rank_jobs orders the jobs scored this turn — fits first, a deadline within two weeks first, closed dropped — with a reason each", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager. Experience 2018 - 2024." };
  const posting = "x".repeat(300);
  const jobs = [
    { company: "Chainguard", title: "Senior PM, AI", url: "https://jobs/chainguard", posted: "2026-11-20" },
    { company: "Engine", title: "Senior PM, Applied AI", url: "https://jobs/engine", posted: "2026-11-18" },
    { company: "Gone", title: "Senior PM", url: "https://jobs/gone", posted: "2026-11-01" }
  ];
  const t = setup({ repoSeed: { docs: [resume] }, services: { jobsSearch: async () => ({ status: 200, json: { mode: "discover", total: 3, searched: 6, jobs } }) },
    script: [
      { tools: [call("jobs_search", { keywords: "senior product manager AI", location: "Detroit, MI or remote" })] },
      { tools: [call("score_fit", { company: "Chainguard", role: "Senior PM, AI", url: "https://jobs/chainguard", posting_text: posting }, "c1")] },
      { tools: [call("score_fit", { company: "Engine", role: "Senior PM, Applied AI", url: "https://jobs/engine", posting_text: posting }, "c2")] },
      { tools: [call("score_fit", { company: "Gone", role: "Senior PM", url: "https://jobs/gone", posting_text: posting }, "c3")] },
      { tools: [call("rank_jobs", {})] },
      { text: "ok" }
    ] });
  const replies = [fitReply(5, { salary_min: 205000, salary_max: 231000 }), fitReply(4, { deadline: "2026-12-20", work_model: "hybrid" }), fitReply(5, { closed: true })];
  t.llm.json = async () => replies.shift();
  await t.turn({ text: "find me jobs" }, { now: () => new Date("2026-12-13T16:00:00Z") });
  const out = JSON.parse(toolReply(t.llm, 5));
  assert.deepEqual(out.ranked.map(j => j.company), ["Engine", "Chainguard"]);
  assert.match(out.ranked[0].reason, /closes Dec 20 \(7 days\) · hybrid/);
  assert.deepEqual(out.closed, ["Gone · Senior PM"]);
  assert.match(out.next, /Only 2 good fits\. Refine the search on your own first/);
});

test("goals AC18: score_fit reports the posting's pay, deadline and work model and whether to save; saving a weak or closed job is refused", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager." };
  const t = setup({ repoSeed: { docs: [resume], goals: [jobGoal()] },
    script: [
      { tools: [call("score_fit", { company: "Grafana", role: "Senior PM, o11y", posting_text: "x".repeat(300) })] },
      { tools: [call("track_application", { goal_id: "g1", company: "Grafana", role: "Senior PM, o11y", status: "saved" })] },
      { text: "ok" }
    ] });
  t.llm.json = async () => fitReply(2, { salary_min: 190000, salary_max: 220000 });
  await t.turn({ text: "score this" });
  const fit = JSON.parse(toolReply(t.llm, 1));
  assert.equal(fit.verdict, "weak");
  assert.deepEqual(fit.facts, { salary_min: 190000, salary_max: 220000, salary_text: null, deadline: null, work_model: "remote", closed: false });
  assert.match(fit.save, /^Don't save: weak fit/);
  assert.match(toolReply(t.llm, 2), /^Error: Don't save Grafana · Senior PM, o11y: score_fit rated it weak/);
  assert.equal(t.repo.data.goals[0].applications.length, 0);
});

test("goals AC19: find_jobs searches every theme, scores in parallel, ranks, and counts as proof for saving a good fit", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager. Experience 2018 - 2024." };
  const searches = [];
  const jobsSearch = async q => { searches.push(q.keywords); return { status: 200, json: { mode: "discover", total: 1, searched: 6, jobs: /vehicle/.test(q.keywords)
    ? [{ company: "Rivet", title: "Senior Product Manager, Connected Vehicle", url: "https://jobs/rivet", posted: "2026-12-01", snippet: "connected vehicle telematics" }]
    : [{ company: "Engine", title: "Senior Product Manager, Applied AI", url: "https://jobs/engine", posted: "2026-12-01", snippet: "applied AI agents" }, { company: "Oura", title: "Senior Product Manager, Health", url: "https://jobs/oura", posted: "2026-12-01", snippet: "health" }] } }; };
  let inFlight = 0, most = 0;
  const t = setup({ repoSeed: { docs: [resume], goals: [jobGoal()] }, services: { jobsSearch, webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) },
    script: [
      { tools: [call("find_jobs", { themes: [{ titles: ["Senior Product Manager"], domains: ["applied AI", "agent platform"] }, { titles: ["Senior Product Manager"], domains: ["connected vehicle"] }], location: "Detroit, MI or remote" })] },
      { tools: [call("track_application", { goal_id: "g1", company: "Engine", role: "Senior Product Manager, Applied AI", status: "saved", url: "https://jobs/engine" })] },
      { text: "ok" }
    ] });
  t.llm.json = async () => { inFlight++; most = Math.max(most, inFlight); await new Promise(r => setTimeout(r, 20)); inFlight--; return fitReply(5, { deadline: "2026-12-20" }); };
  await t.turn({ text: "find me jobs" }, { now: () => new Date("2026-12-13T16:00:00Z") });
  const out = JSON.parse(toolReply(t.llm, 1));
  assert.equal(searches.length, 2);
  assert.ok(most >= 2, "postings scored at the same time");
  const names = out.ranked.map(j => j.company);
  assert.ok(names.includes("Engine") && names.includes("Rivet"), names.join(", "));
  assert.match(out.ranked[0].reason, /closes Dec 20 \(7 days\)/);
  assert.equal(out.broadened, false);
  assert.ok(!("scored" in out), "the per-job proof stays out of the model's context");
  assert.equal(t.repo.data.goals[0].applications[0].company, "Engine", "find_jobs' score counts as proof for saving");
});

test("goals AC20: asking for a goal that already exists doesn't create a duplicate", async () => {
  const existing = { id: "g7", goal: "Land 1 interview in 30 days", steps: steps(3).map(text => ({ text, status: "todo" })), applications: [] };
  // No résumé in the Library, so a job goal's step 1 is adding one (Dec 16).
  const plan3 = [{ text: "Add your résumé to the Library", owner: "user", why: "missing_info", done_when: "a résumé is in the Library" }, ...plan(2)];
  const t = setup({ repoSeed: { goals: [existing] }, script: [planFirst("Land at least one interview within 30 days"), { tools: [call("create_goal", { goal: "Land at least one interview within 30 days", steps: plan3 })] }, { text: "ok" }] });
  await t.turn({ text: "please create a goal: Land at least one interview within 30 days" });
  const ctx = JSON.parse(toolReply(t.llm, 1));
  assert.equal(ctx.same_goal_exists.goal_id, "g7");
  assert.equal(ctx.same_goal_exists.old_format_plan, true);
  assert.match(toolReply(t.llm, 2), /^Error: A goal like this already exists: “Land 1 interview in 30 days” \(g7\)\. Don't create a duplicate, and don't tell the user you created one/);
  assert.equal(t.repo.data.goals.length, 1);

  const t2 = setup({ repoSeed: { goals: [existing] }, script: [planFirst("Land at least one interview within 30 days"), { tools: [call("create_goal", { goal: "Land at least one interview within 30 days", steps: plan3, separate_from_existing: true })] }, { text: "ok" }] });
  await t2.turn({ text: "make me a second, separate interview goal" });
  assert.equal(t2.repo.data.goals.length, 2);
});

test("goals AC22: with nothing remembered about direction, Muse is told to ask once; the answer is used that turn and remembered", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager at Ford. Experience 2018 - 2024." };
  const t = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land at least one interview within 30 days"), { text: "Are you targeting roles like your last one at Ford, or moving toward something new?" }] });
  await t.turn({ text: "please create a goal: Land at least one interview within 30 days" });
  assert.match(JSON.parse(toolReply(t.llm)).ask_first, /ask the user one open question and stop/);
  assert.equal(t.repo.data.goals.length, 0);

  t.llm.json = async () => ({ facts: ["Moving toward applied AI and agent platform PM roles"] });
  const t2 = setup({ repoSeed: { docs: [resume] }, script: [planFirst("Land at least one interview within 30 days"), { text: "Planning now." }] });
  await t2.store.saveMessage(U, { id: "a1", role: "assistant", text: "Are you targeting roles like your last one at Ford, or moving toward something new?", t: 1 });
  t2.llm.json = async () => ({ facts: ["Moving toward applied AI and agent platform PM roles"] });
  await t2.turn({ text: "Something new: applied AI and agent platforms" });
  const ctx = JSON.parse(toolReply(t2.llm));
  assert.equal(ctx.ask_first, undefined);
  assert.match(ctx.direction_from_user, /applied AI and agent platforms/);
  assert.deepEqual((await t2.store.getState(U)).memory.map(f => f.fact), ["Moving toward applied AI and agent platform PM roles"]);
});

test("goals AC23: tailor_resume writes a full résumé from the original and marks the saved job drafted; a placeholder résumé is refused", async () => {
  const original = "Ling Wang\nling@lingmail.net · Detroit, MI\n\nSummary\nProduct manager, connected vehicle platforms.\n\nExperience\nProduct Manager — Ford Motor Company, 2018 - 2024\n- Led camera streaming (WebRTC/HLS) and telematics products.\n\nEducation\nPhD Computer Engineering";
  const tailored = "Ling Wang\nling@lingmail.net · Detroit, MI\n\nSummary\nProduct manager who ships AI-powered connected vehicle features.\n\nExperience\nProduct Manager — Ford Motor Company, 2018 - 2024\n- Led AI-assisted camera streaming (WebRTC/HLS) and telematics products.\n\nEducation\nPhD Computer Engineering";
  const goal = { id: "g1", goal: "Land 1 interview", steps: steps(3).map(text => ({ text, status: "todo" })), applications: [{ company: "autointegrate", role: "Senior Product Manager, Intelligence & AI", status: "saved", t: 1 }] };
  const t = setup({ repoSeed: { docs: [{ id: "d1", title: "Ling resume", text: original }], goals: [goal] }, services: { webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) },
    script: [
      { tools: [call("tailor_resume", { company: "Auto Integrate", role: "Senior Product Manager, Intelligence & AI", url: "https://jobs/ai", goal_id: "g1" })] },
      { tools: [call("docs_add", { title: "Tailored Résumé for Tekmetric", text: "(Draft tailored résumé for Senior Product Manager, AI at Tekmetric)" })] },
      { text: "ok" }
    ] });
  t.llm.json = async () => ({ resume: tailored, changes: ["Led with AI"], gaps: ["No dealer-software experience"] });
  await t.turn({ text: "tailor my résumé" });
  const out = JSON.parse(toolReply(t.llm, 1));
  assert.equal(out.title, "Résumé — Auto Integrate · Senior Product Manager, Intelligence & AI");
  assert.deepEqual(out.gaps, ["No dealer-software experience"]);
  assert.equal(out.tracked, "drafted");
  assert.equal(t.repo.data.docs.find(d => d.id === out.doc_id).text, tailored);
  assert.equal(t.repo.data.goals[0].applications[0].status, "drafted", "matched “Auto Integrate” to the board's “autointegrate”");
  assert.match(toolReply(t.llm, 2), /^Error: “Tailored Résumé for Tekmetric” is only \d+ characters: a résumé or cover letter must be the full document/);
  assert.equal(t.repo.data.docs.length, 2);
});

test("goals AC24: tailor_resume refuses to save a résumé that's a stub or invents dates", async () => {
  const original = "Ling Wang\n\nExperience\nProduct Manager — Ford, 2018 - 2024\n- telematics\n".repeat(4);
  const t = setup({ repoSeed: { docs: [{ id: "d1", title: "Ling resume", text: original }] }, services: { webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) },
    script: [{ tools: [call("tailor_resume", { company: "Engine", role: "Senior PM", url: "https://jobs/engine" })] }, { text: "ok" }] });
  const replies = [{ resume: "(Draft tailored résumé for Senior PM at Engine)" }, { resume: original.replace("2018", "2012") }];
  t.llm.json = async () => replies.shift();
  await t.turn({ text: "tailor" });
  assert.match(toolReply(t.llm, 1), /^Error: Couldn't write a usable tailored résumé \(it has dates the original doesn't \(2012\)\)/);
  assert.equal(t.repo.data.docs.length, 1);
});

test("goals AC25: saving jobs in the same step as create_goal (goal_id empty) saves them on the new goal", async () => {
  const resume = { id: "d1", title: "My resume", text: "Product manager. Experience 2018 - 2024." };
  const jobs = [{ company: "c3iot", title: "Senior Product Manager, Agentic AI Platform", url: "https://jobs/c3", posted: "2026-12-01", snippet: "agentic AI platform" }];
  const steps3 = [museStep("Set target: Senior PM, AI platforms", ["docs_read"]), museStep("Find openings", ["find_jobs"]), museStep("Save the best fits", ["track_application", "find_jobs"])];
  const t = setup({ repoSeed: { docs: [resume], goals: [{ id: "g0", goal: "Plan a trip", steps: [], applications: [] }] },
    services: { jobsSearch: async () => ({ status: 200, json: { mode: "discover", total: 1, searched: 6, jobs } }), webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) },
    script: [
      { tools: [call("plan_context", { goal: "Land an interview in 30 days" }, "p"), call("docs_read", { doc_id: "d1" }, "r")] },
      // find_jobs waits for create_goal while a goal is being planned (Dec 16), so it runs in this step.
      { tools: [call("create_goal", { goal: "Land an interview in 30 days", steps: steps3 }, "c"), call("find_jobs", { themes: [{ titles: ["Senior Product Manager"], domains: ["agentic AI"] }], location: "remote" }, "f"), call("track_application", { goal_id: "", company: "C3 AI", role: "Senior Product Manager, Agentic AI Platform", status: "saved" }, "s1")] },
      { tools: [call("update_step", { goal_id: "", step: 2, status: "done", evidence: "find_jobs" }, "u")] },
      { text: "ok" }
    ] });
  t.llm.json = async () => fitReply(5);
  await t.turn({ text: "make a goal" });
  const g = t.repo.data.goals.find(x => x.goal === "Land an interview in 30 days");
  // find_jobs (now after create_goal) also saves its shortlist to the new goal.
  assert.ok(g.applications.some(a => a.company === "C3 AI"), JSON.stringify(g.applications));
  assert.equal(g.steps[1].status, "done");
  assert.deepEqual(t.repo.data.goals.find(x => x.id === "g0").applications, []);
});

test("goals AC26: an unknown goal_id with several goals lists the goals to choose from", async () => {
  const t = setup({ repoSeed: { goals: [jobGoal(), { id: "g2", goal: "Land 2 interviews", steps: [], applications: [] }] },
    script: [{ tools: [call("track_application", { goal_id: "", company: "Acme", role: "PM", status: "saved" })] }, { text: "ok" }] });
  await t.turn({ text: "save Acme" });
  assert.match(toolReply(t.llm), /^Error: goal_id is missing\. Use one of: g1 \(“Land 3 interviews”\), g2 \(“Land 2 interviews”\)/);
});

test("goals AC27: asking for a goal, the runtime gathers plan_context and the résumé before the model plans, so create_goal isn't refused", async () => {
  const resume = { id: "d1", title: "My resume", text: "Ling Wang\nling@lingmail.net\n\nSummary\nPM\n\nExperience\nFord 2018 - 2024\nAcme 2014 - 2018\n\nEducation\nPhD" };
  const steps3 = [museStep("Set target: Senior PM, applied AI or connected vehicle", ["docs_read"]), museStep("Find openings", ["find_jobs"]), { text: "Approve each submission", owner: "user", tools: [], why: "approve", done_when: "approved" }];
  const t = setup({ repoSeed: { docs: [resume] }, data: { memory: [{ id: "m1", fact: "Moving toward applied AI and agent platform PM roles" }] },
    script: [{ tools: [call("create_goal", { goal: "Land at least one interview within 30 days", steps: steps3 })] }, { text: "ok" }] });
  await t.store.patchState(U, { memory: [{ id: "m1", fact: "Moving toward applied AI and agent platform PM roles" }] });
  const msg = await t.turn({ text: "please create a goal: Land at least one interview within 30 days" });
  const injected = t.llm.seen[0].messages.at(-1).content;
  assert.match(injected, /^Muse already gathered the facts for planning the goal “Land at least one interview within 30 days” this turn: plan_context and the résumé ran/);
  assert.match(injected, /"resume":\{"title":"My resume"/);
  assert.deepEqual(msg.acts.map(a => a.tool).slice(0, 3), ["plan_context", "docs_read", "create_goal"]);
  assert.match(toolReply(t.llm), /"goal_id"/, "saved on the first call");
  assert.equal(t.repo.data.goals.length, 1);
});

test("goals AC28: answering Muse's direction question gathers the facts for the goal asked for earlier", async () => {
  const { makeIntents } = await import("../server/agent/orchestrator/turn.js");
  const chat = [{ role: "user", text: "please create a goal: Land at least one interview within 30 days" }, { role: "assistant", text: "Before I create the goal, what kinds of roles do you want next — more connected-vehicle work, or a new field?" }];
  const i = makeIntents(chat);
  assert.deepEqual(i.planningRequest("new fields: AI product manager, agent platforms"), { goal: "Land at least one interview within 30 days", answering: true });
  assert.deepEqual(i.planningRequest("please replan my interview goal"), { goal: "please replan my interview goal" });
  assert.deepEqual(i.planningRequest("New goal: Run a 10k by March. Make a plan for it. Leave every step as todo."), { goal: "Run a 10k by March" });
  assert.equal(makeIntents([]).planningRequest("what's on my calendar?"), null);
});

const ownCv = { id: "own", title: "Avery_Quinn_General_PM", text: "Avery Quinn\navery@quinnmail.net\n\nSUMMARY\nOWN résumé\n\nEXPERIENCE\nAcme 2019 - 2025\nBolt 2015 - 2019\n\nEDUCATION\nPhD", t: 1 };
const otherCv = { id: "toast", title: "Résumé — Toast · Senior PM", text: ownCv.text.replace("OWN", "TOAST"), t: 9 };
const postingText = async () => ({ status: 200, json: { text: "posting ".repeat(60) } });

test("goals AC29: jobs are scored with the user's own résumé, not a newer tailored one", async () => {
  const t = setup({ repoSeed: { docs: [otherCv, ownCv] }, services: { webOpen: postingText }, script: [{ tools: [call("score_fit", { company: "Acme", role: "PM", url: "https://jobs/acme" })] }, { text: "ok" }] });
  const prompts = []; t.llm.json = async p => { prompts.push(p); return fitReply(4); };
  await t.turn({ text: "score this job" });
  assert.equal(JSON.parse(toolReply(t.llm)).resume, "Avery_Quinn_General_PM");
  assert.match(prompts[0], /OWN résumé/);
});

// find_jobs with the themes the model sent on Dec 21.
async function startupSearch(stageOf) {
  const searches = [];
  const jobs = ["bigco", "newco"].map(c => ({ company: c, title: "Senior Product Manager, Agent Platform", url: "https://jobs/" + c, snippet: "" }));
  const t = setup({ repoSeed: { docs: [ownCv] }, services: { webOpen: postingText, jobsSearch: async q => { searches.push(q); return { status: 200, json: { jobs } }; } },
    script: [{ tools: [call("find_jobs", { themes: [{ titles: ["Product Manager"], domains: ["AI", "startup"] }], location: "remote" })] }, { text: "ok" }] });
  t.llm.json = async p => /Choose what to search for/.test(p) ? { themes: [{ titles: ["Senior Product Manager"], domains: ["agent platform"] }] } : fitReply(5, { company_stage: stageOf(p) });
  await t.turn({ text: "can you recommend jobs from AI startup company" });
  return { searches, out: JSON.parse(toolReply(t.llm)) };
}

test("goals AC30: themes too broad to search are replaced from the résumé and the request", async () => {
  const { searches, out } = await startupSearch(() => "startup");
  assert.equal(searches[0].keywords, "Senior Product Manager agent platform");
  assert.match(out.themes_note, /Name them in your reply/);
});

test("goals AC31: asking for startups leaves established companies out", async () => {
  const { searches, out } = await startupSearch(p => /bigco/.test(p) ? "established" : "startup");
  assert.equal(searches[0].company, "startup");
  assert.deepEqual(out.ranked.map(j => j.company), ["newco"]);
});

test("goals AC32: a posting gone from its board is closed, and nothing is tailored for it", async () => {
  const job = { company: "Gone", role: "PM", url: "https://jobs.lever.co/gone/1" };
  const t = setup({ repoSeed: { docs: [ownCv] }, services: { jobPosting: async () => ({ status: 200, json: { closed: true, text: "", facts: { closed: true } } }) },
    script: [{ tools: [call("score_fit", job)] }, { tools: [call("tailor_resume", job)] }, { text: "ok" }] });
  await t.turn({ text: "score this job" });
  assert.equal(JSON.parse(toolReply(t.llm, 1)).facts.closed, true);
  assert.match(toolReply(t.llm, 2), /This posting is closed/);
  assert.equal(t.repo.data.docs.length, 1);
});
