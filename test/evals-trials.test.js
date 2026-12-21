import { test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "../evals/suite/trials.mjs";
import { gradePlan } from "../evals/suite/grade.mjs";
import { runAgent } from "../evals/suite/agent.mjs";
import { planMocks } from "../evals/suite/plan-mocks.mjs";
import { PLAN_CASES } from "../evals/suite/plans.js";
import { planContext } from "../server/agent/plan.js";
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
