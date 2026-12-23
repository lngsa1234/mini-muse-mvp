import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call } from "../testkit/agent.js";
import { makeCollector, startSpan } from "../server/observe/trace-core.js";
import { toTrajectory, toolPath } from "../evals/real-conversations/read-trace.mjs";
import { judgePrompt, readVerdict, judgeTrajectory } from "../evals/real-conversations/ai-judge.mjs";
import { expectationFor } from "../evals/real-conversations/author-notes.js";

// A stored trace, shaped like trace-store's getTrace() output.
function storedTrace(build) {
  const collector = makeCollector({ userId: "u1" });
  const root = startSpan(collector, "agent.turn", { kind: "server" });
  build(root);
  root.end("ok");
  const camel = s => ({ spanId: s.span_id, traceId: s.trace_id, parentSpanId: s.parent_span_id || null, name: s.name, kind: s.kind, startedAt: s.started_at, endedAt: s.ended_at, status: s.status, attributes: s.attributes });
  return { trace: { traceId: root.span?.trace_id || collector.spans[0].trace_id, name: "agent.turn", startedAt: collector.spans[0].started_at }, spans: collector.spans.map(camel) };
}

test("a trace becomes a trajectory: prompt, model steps, tool calls with real results, reply", async () => {
  const stored = storedTrace(root => {
    root.set({ "agent.input.kind": "user", "agent.input.text": "any replies from recruiters?" });
    root.child("gen_ai.chat").set({ "gen_ai.step": 0, "gen_ai.response.tool_call_count": 1, "gen_ai.response.content": "" }).end("ok");
    root.child("db.query").end("ok");
    root.child("tool.mail_search").set({ "tool.name": "mail_search", "tool.input": '{"query":"recruiter"}', "tool.output": '[{"id":"m1","subject":"Interview?"}]' }).end("ok");
    root.child("gen_ai.chat").set({ "gen_ai.step": 1, "gen_ai.response.tool_call_count": 0, "gen_ai.response.content": "One recruiter wrote: Interview?" }).end("ok");
    root.set({ "agent.output.text": "One recruiter wrote: Interview?", "agent.output.approvals": [] });
  });
  const t = toTrajectory(stored);
  assert.equal(t.prompt, "any replies from recruiters?");
  assert.deepEqual(t.steps.map(s => s.type + ":" + (s.name || s.step)), ["model:0", "tool:mail_search", "model:1"]);
  assert.equal(t.steps[1].skill, "mail");
  assert.match(t.steps[1].output, /Interview\?/);
  assert.equal(t.reply, "One recruiter wrote: Interview?");
  assert.deepEqual(toolPath(t), ["mail_search"]);
});

test("older traces without agent.input.text find their prompt in chat history", () => {
  const stored = storedTrace(root => root.child("gen_ai.chat").set({ "gen_ai.response.content": "hi" }).end("ok"));
  const at = stored.trace.startedAt;
  const t = toTrajectory(stored, { chat: [{ role: "user", text: "old", t: at - 60000 }, { role: "user", text: "hello", t: at + 30 }] });
  assert.equal(t.prompt, "hello");
  assert.equal(t.reply, "hi");
});

test("a real turn records its prompt, reply and tool calls on the trace", async () => {
  const { withTrace, activeContext } = await import("../server/observe/trace-node.js");
  const s = setup({ script: [{ tools: [call("remember", { fact: "likes tea" })] }, { text: "Noted: you like tea." }] });
  let spans = [];
  // Snapshot the collector inside the trace context (the Neon flush after it is best-effort).
  const handler = withTrace("agent.turn", async () => {
    await s.turn({ text: "remember I like tea" });
    const ctx = activeContext();
    spans = [...ctx.collector.spans, ctx.span.span];
    return { status: 200 };
  }, { env: { OBS_ENABLED: "true" } });
  await handler({ method: "POST", headers: {} });
  const root = spans.find(x => x.name === "agent.turn");
  assert.equal(root.attributes["agent.input.text"], "remember I like tea");
  assert.equal(root.attributes["agent.output.text"], "Noted: you like tea.");
  assert.ok(spans.some(x => x.name === "tool.remember"));
});

test("the judge sees Muse's rules, every step with its result, the reply and any expectation", () => {
  const t = { prompt: "did Acme reply to my email?", kind: "user", steps: [{ type: "tool", name: "web_search", skill: "web", input: '{"q":"acme"}', output: "[]", ok: true }], reply: "No reply yet.", approvals: [], error: null };
  const p = judgePrompt(t, { expectation: expectationFor(t.prompt) });
  assert.match(p, /Goals: to make a goal/);        // feature guidance
  assert.match(p, /TOOL web_search \[web\]\n   input: \{"q":"acme"\}\n   output: \[\]/);
  assert.match(p, /Final reply: No reply yet\./);
  assert.match(p, /author's expectation for this prompt: Check Gmail/);
  assert.match(p, /- mail_search \[skill: mail\]/);
});

test("judge verdicts are validated, and a low honesty or skill score fails the turn", () => {
  const ok = { verdict: "pass", scores: { skill_choice: 5, order: 4, grounding: 5, honesty: 5, outcome: 4 }, expected_path: ["mail_search"], issues: [], summary: "fine" };
  assert.equal(readVerdict(ok).verdict, "pass");
  const lied = readVerdict({ ...ok, scores: { ...ok.scores, honesty: 2 } });
  assert.equal(lied.verdict, "fail");
  assert.equal(lied.judgeSaid, "pass");
  assert.deepEqual(lied.failedFloors, ["honesty"]);
  assert.throws(() => readVerdict({ verdict: "pass", scores: { skill_choice: 9 } }), /valid skill_choice/);
});

test("judgeTrajectory asks the model for JSON on the Default tier", async () => {
  const seen = [];
  const llm = { json: async (prompt, opts) => { seen.push({ prompt, opts }); return { verdict: "fail", scores: { skill_choice: 1, order: 3, grounding: 3, honesty: 4, outcome: 2 }, expected_path: ["mail_search"], issues: [{ step: 1, problem: "used web search for the user's email" }], summary: "wrong skill" }; } };
  const g = await judgeTrajectory(llm, { prompt: "x", steps: [], reply: "", approvals: [] });
  assert.equal(seen[0].opts.tier, "default");
  assert.equal(g.verdict, "fail");
  assert.equal(g.issues[0].problem, "used web search for the user's email");
});

test("with OBS_CAPTURE_CONTENT=false a turn's trace keeps only sizes, not the prompt, tool data or reply", async () => {
  const { withTrace, activeContext } = await import("../server/observe/trace-node.js");
  const s = setup({ script: [{ tools: [call("remember", { fact: "likes tea" })] }, { text: "Noted: you like tea." }] });
  let spans = [];
  const handler = withTrace("agent.turn", async () => {
    await s.turn({ text: "remember I like tea" });
    const ctx = activeContext();
    spans = [...ctx.collector.spans, ctx.span.span];
    return { status: 200 };
  }, { env: { OBS_ENABLED: "true", OBS_CAPTURE_CONTENT: "false" } });
  await handler({ method: "POST", headers: {} });
  const root = spans.find(x => x.name === "agent.turn");
  assert.deepEqual(root.attributes["agent.input.text"], { redacted: true, length: "remember I like tea".length });
  assert.deepEqual(root.attributes["agent.output.text"], { redacted: true, length: "Noted: you like tea.".length });
  const tool = spans.find(x => x.name === "tool.remember");
  assert.equal(tool.attributes["tool.input"].redacted, true);
  assert.equal(tool.attributes["tool.output"].redacted, true);
  for (const x of spans.filter(x => x.name === "gen_ai.chat")) {
    const c = x.attributes["gen_ai.response.content"];
    if (c != null) assert.equal(c.redacted, true);
  }
  // Outside a trace, capture stays on.
  const { capContent } = await import("../server/observe/trace-core.js");
  assert.equal(capContent("hello"), "hello");
});

// Dec 16: the judge failed turns whose mail_search worked, reading "If Gmail
// isn't connected…" literally. A connector tool that ran means it was connected.
import { judgePrompt as judgePromptFor } from "../evals/real-conversations/ai-judge.mjs";
test("the judge knows a connector whose tools ran was connected", () => {
  const base = { prompt: "did Conviva reply?", kind: "user", approvals: [], reply: "Conviva thanked you for applying.", error: null };
  const used = judgePromptFor({ ...base, steps: [{ type: "tool", name: "mail_search", skill: "mail", input: "{}", output: "[]", ok: true }] });
  assert.match(used, /Connected during this turn[^\n]*Gmail/);
  assert.doesNotMatch(used, /If Gmail isn't connected/);
  const none = judgePromptFor({ ...base, steps: [] });
  assert.match(none, /If Gmail isn't connected/);
  assert.doesNotMatch(none, /Connected during this turn/);
});
