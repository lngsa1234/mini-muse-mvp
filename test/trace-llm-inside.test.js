// Model calls made inside tools (scoring a job, writing a résumé) are on the
// trace, under the tool that made them. Before Dec 21 find_jobs was one long
// span: its scoring calls, their cost and what they answered were invisible.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call } from "../testkit/agent.js";
import { makeLlm } from "../server/agent/model/llm.js";
import { withTrace, activeContext } from "../server/observe/trace-node.js";
import { toTurn } from "../server/observe/trace-turns.js";
import { toTrajectory, toolPath } from "../evals/real-conversations/read-trace.mjs";
import { judgePrompt } from "../evals/real-conversations/ai-judge.mjs";

const CV = "Avery Quinn\navery@quinnmail.net\n\nSUMMARY\nPM\n\nEXPERIENCE\nAcme 2019 - 2025\nBolt 2015 - 2019\n\nEDUCATION\nPhD";
const answer = { scores: { role: 4, seniority: 4, skills: 4, domain: 4, logistics: 4 }, reasons: {}, keywords: [], dealbreakers: [], summary: "Good match.", facts: {} };
// The real model client over a fake OpenAI.
const openai = reply => async (_, init) => {
  const text = reply(JSON.parse(init.body).messages[0].content);
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 3000, completion_tokens: 200, total_tokens: 3200 } }) };
};

async function traced(turn, { env = {}, reply = () => JSON.stringify(answer), ...opts }) {
  const t = setup({ repoSeed: { docs: [{ id: "cv", title: "Avery_General_PM", text: CV, t: 1 }] }, ...opts });
  t.llm.json = makeLlm({ env: { OPENAI_API_KEY: "k" }, fetchImpl: openai(reply) }).json;
  let spans = [];
  await withTrace("agent.turn", async () => {
    await t.turn({ text: turn });
    const c = activeContext(); spans = [...c.collector.spans, c.span.span];
    return { status: 200 };
  }, { env: { OBS_ENABLED: "true", ...env } })({ method: "POST", headers: {} });
  return spans;
}
const jobs = ["one", "two", "three"].map(c => ({ company: c, title: "Senior Product Manager, Agents", url: "https://jobs/" + c, snippet: "" }));
const search = {
  services: { jobsSearch: async () => ({ status: 200, json: { jobs } }), webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) },
  script: [{ tools: [call("find_jobs", { themes: [{ titles: ["Senior Product Manager"], domains: ["agents"] }], location: "remote" })] }, { text: "Here they are." }]
};

test("each scoring call find_jobs makes is recorded under find_jobs, with what it asked, read and answered", async () => {
  const spans = await traced("find me agents jobs", search);
  const tool = spans.find(s => s.name === "tool.find_jobs"), calls = spans.filter(s => s.name === "gen_ai.json" && s.parent_span_id === tool.span_id);
  assert.equal(calls.length, 3);
  const a = calls[0].attributes;
  assert.equal(a["gen_ai.purpose"], "Score fit");
  assert.match(a["gen_ai.about"], /^(one|two|three) · Senior Product Manager, Agents$/);
  assert.equal(a["gen_ai.using"], "Avery_General_PM", "which résumé was scored");
  assert.equal(a["gen_ai.request.model"], "gpt-4o");
  assert.equal(a["gen_ai.usage.input_tokens"], 3000);
  assert.match(a["gen_ai.prompt"], /Rate each criterion/);
  assert.match(a["gen_ai.response.content"], /Good match/);
  assert.ok(calls.every(c => c.kind === "llm" && c.status === "ok" && c.trace_id === tool.trace_id));
});

test("an answer that isn't valid JSON is recorded as failed, with the answer", async () => {
  const spans = await traced("find me agents jobs", { ...search, reply: () => "Sorry, I can't." });
  const c = spans.find(s => s.name === "gen_ai.json" && s.attributes["gen_ai.purpose"] === "Score fit");
  assert.equal(c.status, "error");
  assert.equal(c.attributes["gen_ai.response.content"], "Sorry, I can't.");
});

test("with content capture off, only sizes are kept", async () => {
  const spans = await traced("find me agents jobs", { ...search, env: { OBS_CAPTURE_CONTENT: "false" } });
  const a = spans.find(s => s.name === "gen_ai.json").attributes;
  for (const k of ["gen_ai.prompt", "gen_ai.response.content", "gen_ai.about", "gen_ai.using"]) assert.equal(a[k].redacted, true, k);
  assert.equal(a["gen_ai.usage.total_tokens"], 3200, "cost is still known");
});

test("json works the same with no trace active", async () => {
  const llm = makeLlm({ env: { OPENAI_API_KEY: "k" }, fetchImpl: openai(() => '```json\n{"a":1}\n```') });
  assert.deepEqual(await llm.json("x"), { a: 1 });
});

test("the turn table counts them, and the trajectory and its judge see them without counting them as steps", async () => {
  const spans = (await traced("find me agents jobs", search)).map(s => ({ ...s, spanId: s.span_id, parentSpanId: s.parent_span_id || null, startedAt: s.started_at }));
  const t = toTrajectory({ trace: { traceId: "t" }, spans });
  assert.deepEqual(toolPath(t), ["find_jobs"]);
  const step = t.steps.find(s => s.name === "find_jobs");
  assert.equal(step.llm.length, 3);
  assert.equal(step.llm[0].using, "Avery_General_PM");
  assert.match(judgePrompt(t), /model calls inside: Score fit \(using “Avery_General_PM”\) ×3/);
  const row = toTurn({ traceId: "t", name: "agent.turn", rootAttributes: {}, tools: [{ name: "find_jobs", status: "ok", llm: "3" }, { name: "mail_search", status: "ok", llm: 0 }] });
  assert.deepEqual(row.tools, [{ name: "find_jobs", ok: true, llm: 3 }, { name: "mail_search", ok: true }]);
});
