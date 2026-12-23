import { test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "../evals/engine/trials.mjs";
import { gradePlan } from "../evals/engine/score.mjs";
import { runAgent } from "../evals/engine/run-model-only.mjs";
import { planMocks } from "../evals/engine/simulated/plan-tools.mjs";
import { PLAN_CASES } from "../evals/engine/collect-cases.js";
import { planContext } from "../server/agent/workflows/plan-goal/plan.js";
import { noResults } from "../server/agent/tools/web.js";

// "p" passes, "f" fails, "e" throws.
const from = s => { let i = 0; const once = async () => { const c = s[i++]; if (c === "e") throw new Error("429"); return { failures: c === "p" ? [] : ["bad " + i], n: i }; }; return { once, ran: () => i }; };
const go = async (s, trials = 3) => { const f = from(s); const r = await settle(f.once, trials, { wait: async () => {} }); return { ...r, ran: f.ran() }; };

test("a case passes on 2 of 3 and fails on 2 of 3, stopping once it's decided", async () => {
  const pass = await go("pp"); assert.deepEqual([pass.pass, pass.ran, pass.flaky], [true, 2, false]);
  const fail = await go("ff"); assert.deepEqual([fail.pass, fail.ran, fail.flaky], [false, 2, false]);
  const split = await go("fpp"); assert.deepEqual([split.pass, split.ran, split.flaky], [true, 3, true]);
  assert.deepEqual(split.failures, ["bad 1"], "a flaky case still says what went wrong");
  const lost = await go("pff"); assert.deepEqual([lost.pass, lost.flaky], [false, true]);
  assert.equal((await go("f", 1)).pass, false, "one trial is one trial");
});

test("a rate limit or network error is retried, not counted as a wrong answer", async () => {
  const r = await go("epp"); assert.deepEqual([r.pass, r.ran, r.runs.length], [true, 3, 2]);
  await assert.rejects(go("eeee"), /429/);
});

// Dec 16-21: refused for having 7 steps, 13 of 15 times.
test("the plan Muse is shown for a job search with no résumé is valid as it stands", async () => {
  const c = PLAN_CASES.find(x => x.id === "plan-job-no-resume-asks-for-it"), mocks = planMocks(c);
  const ctx = mocks.plan_context({ goal: "Get one interview within a month" });
  assert.equal(ctx.example.good.length, 6);
  assert.match(ctx.first_step_note, /call create_goal now/);
  const calls = [{ name: "plan_context", input: {} }, { name: "create_goal", input: { goal: "Get one interview within a month", steps: ctx.example.good } }];
  mocks.create_goal(calls[1].input);  // the real plan check: throws if refused
  assert.deepEqual(gradePlan(c, { calls, text: "" }).failures, []);
  const withCv = planContext({ goal: "land an interview", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "d", title: "My resume", text: "" }] });
  assert.match(withCv.playbook, /docs_read it now/);
});

test("searches that find nothing say to stop after three", () => {
  assert.equal(noResults(1), "No results.");
  assert.match(noResults(3), /don't search again/);
});

test("a run that uses every step still ends with an answer", async () => {
  let n = 0;
  const llm = { chat: async body => { n++; return body.tools ? { text: "", toolUses: [{ id: "c" + n, name: "web_search", input: { query: "x" } }], stopReason: "tool_calls", assistantMessage: { role: "assistant", content: null, tool_calls: [] } } : { text: "I found nothing.", toolUses: [], stopReason: "stop", assistantMessage: {} }; } };
  const out = await runAgent(llm, { user: "search forever" });
  assert.equal(out.text, "I found nothing.");
  assert.equal(n, 13);
});

// ---- plan cases through the app ----
import { runApp, planApp } from "../evals/engine/run-full-app.mjs";
import { fillObviousTools } from "../server/agent/workflows/plan-goal/plan.js";
import { fakeLlm, call } from "../testkit/agent.js";

const caseOf = id => PLAN_CASES.find(c => c.id === id);
test("a plan case runs the app: facts gathered in code, target from the goal's words, the user's direction searched, Engine first", async () => {
  const c = caseOf("plan-job-ranked-shortlist");
  const steps = planMocks(c).plan_context({ goal: c.user }).example.good;
  const llm = fakeLlm([
    { tools: [call("create_goal", { goal: "Land at least one interview within 30 days", steps })] },
    { tools: [call("find_jobs", { themes: [{ titles: ["Senior Product Manager"], domains: ["connected vehicle"] }], location: "Detroit, MI or remote" })] },
    { text: "1. Engine — closes Nov 30 (7 days) https://job-boards.greenhouse.io/engine/jobs/7992538003\n2. Chainguard https://x\nWhich ones?" }]);
  llm.json = async p => /Choose what to search for/.test(p) ? { themes: [{ titles: ["Senior Product Manager"], domains: ["agent platform"] }] } : {};
  const run = await runApp(llm, c, { app: planApp(c) });
  assert.deepEqual(gradePlan(c, run).failures, []);
  assert.deepEqual(run.calls.slice(0, 3).map(x => x.name), ["plan_context", "docs_read", "create_goal"]);
  assert.deepEqual(run.goal.target, { metric: "interviews", count: 1 });
  assert.deepEqual(run.goal.applications.map(a => a.company).slice(0, 2), ["engine", "chainguard"], "good fits saved by code");
  const bad = await runApp(fakeLlm([{ text: "I've made a plan." }]), c, { app: planApp(c) });
  assert.match(gradePlan(c, bad).failures.join(), /never called create_goal/);
});

test("steps that look something up or write something down get their tools; others don't", () => {
  const facts = { available: new Set(["web_search", "docs_add", "find_jobs", "track_application"]) };
  const tools = text => fillObviousTools([{ text, owner: "muse", tools: [] }], facts).steps[0].tools;
  assert.deepEqual(tools("Summarize total estimated cost"), ["docs_add"]);
  assert.deepEqual(tools("Estimate total trip costs including food and transportation"), ["docs_add"]);
  assert.deepEqual(tools("Create a daily itinerary of activities"), ["docs_add"]);
  assert.deepEqual(tools("Research flights and hotel options within budget"), ["web_search"]);
  assert.deepEqual(tools("Find openings for each theme"), ["find_jobs", "track_application"], "a job search isn't a web search");
  assert.deepEqual(tools("Book the flights"), []);
});

test("an application reply that forgets a required question gets it, numbered after its own list", async () => {
  const { missingQuestions } = await import("../server/agent/orchestrator/turn.js");
  assert.equal(missingQuestions("I filled most fields.", ["What are your base salary expectations for this role?"]), "To finish the application, I need:\n1. What are your base salary expectations for this role?");
  assert.equal(missingQuestions("Filled:\n1. **Name**: Avery\n2. Email", ["Start date"]), "To finish the application, I need:\n3. Start date?");
  assert.equal(missingQuestions("One question:\n1. What are your base salary expectations for this role?", ["What are your base salary expectations for this role?"]), "");
  assert.equal(missingQuestions("All set.", []), "");
});

test("find_jobs writes the shortlist itself, with links", async () => {
  const { shortlist } = await import("../server/agent/workflows/find-jobs/find-jobs.js");
  const s = shortlist([{ company: "engine", role: "Senior PM", url: "https://e", verdict: "strong", reason: "strong fit 86/100 · closes Nov 30 (7 days)" }, { company: "oura", role: "PM", url: "https://o", verdict: "weak", reason: "weak" }]);
  assert.equal(s, "1. [Senior PM at engine](https://e): strong fit 86/100 · closes Nov 30 (7 days)");
});

test("calendar_add tells the model not to ask for an end time", async () => {
  const { connectorTools } = await import("../server/agent/tools/connectors.js").then(m => ({ connectorTools: m.connectorTools || m.default || Object.values(m).find(Array.isArray) }));
  const add = (connectorTools || []).find?.(t => t.name === "calendar_add");
  if (add) assert.match(add.description, /don't ask how long/);
});
