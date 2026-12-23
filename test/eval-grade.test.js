// "Grade new turns" on the Evals page: the server grades real turns in small
// batches that add up to one run. Dec 16: the board was empty because the
// daily GitHub Action skipped itself (no secrets), so nothing was ever graded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeBatch } from "../server/observe/eval-grade.js";
import { dispatch } from "../server/observe/trace.js";

const trace = (id, prompt, tools = []) => ({
  trace: { traceId: id, startedAt: 1000 },
  spans: [
    { name: "agent.turn", traceId: id, startedAt: 1000, attributes: prompt == null ? {} : { "agent.input.text": prompt, "agent.output.text": "Done." } },
    ...tools.map((t, i) => ({ name: "tool." + t, traceId: id, startedAt: 1001 + i, status: "ok", attributes: { "tool.name": t, "tool.input": "{}", "tool.output": "ok" } }))
  ]
});

test("a batch grades ungraded turns, skips ones without a prompt, and reports what's left", async () => {
  const traces = { t1: trace("t1", "find me PM jobs", ["find_jobs"]), t2: trace("t2", "remember I live in Detroit", ["remember"]), t3: trace("t3", null), t4: trace("t4", "hi"), t5: trace("t5", "hello") };
  const saved = [];
  const judged = [];
  const out = await gradeBatch({
    userId: "dev", env: {}, max: 3,
    deps: {
      ids: ["t1", "t2", "t3", "t4", "t5", "t0"], graded: new Set(["t0"]), chat: [],
      load: async id => traces[id],
      judge: async t => { judged.push(t.prompt); return { verdict: t.prompt.includes("jobs") ? "pass" : "fail", scores: { outcome: 4 }, expectedPath: [], summary: "ok", issues: [] }; },
      save: async (run, rows) => saved.push({ run, rows })
    }
  });
  assert.deepEqual(judged.sort(), ["find me PM jobs", "remember I live in Detroit"]);
  assert.deepEqual({ graded: out.graded, passed: out.passed, skipped: out.skipped, remaining: out.remaining, stuck: out.stuck }, { graded: 2, passed: 1, skipped: 1, remaining: 2, stuck: false });
  assert.equal(saved[0].run.tier, "trajectory");
  assert.equal(saved[0].run.source, "app");
  assert.deepEqual(saved[0].rows.map(r => [r.caseId, r.verdict]), [["t1", "pass"], ["t2", "fail"], ["t3", "skipped"]]);

  // The next batch keeps the same run id.
  const next = await gradeBatch({ userId: "dev", env: {}, runId: out.runId, deps: { ids: ["t4"], graded: new Set(), chat: [], load: async id => traces[id], judge: async () => ({ verdict: "pass", scores: {}, expectedPath: [], summary: "", issues: [] }), save: async run => saved.push({ run }) } });
  assert.equal(next.runId, out.runId);
  assert.equal(next.remaining, 0);
});

test("nothing to grade, a judge that's down, and no API key are all reported plainly", async () => {
  const none = await gradeBatch({ userId: "dev", env: {}, deps: { ids: ["a"], graded: new Set(["a"]), judge: async () => ({}) } });
  assert.deepEqual([none.graded, none.remaining], [0, 0]);
  const down = await gradeBatch({ userId: "dev", env: {}, deps: { ids: ["x"], graded: new Set(), chat: [], load: async () => trace("x", "hi"), judge: async () => { throw new Error("429 rate limited"); }, save: async () => {} } });
  assert.equal(down.stuck, true);
  assert.match(down.errors[0], /rate limited/);
  const noKey = await dispatch({ method: "POST", userId: "dev", query: { view: "evals", action: "grade" }, body: {} }, {});
  assert.equal(noKey.status, 503);
  assert.match(noKey.json.error, /OPENAI_API_KEY/);
});
