// Acceptance tests: Agent chat (docs/specs/agent-chat.md), server criteria.
// The model is scripted; the store and repo are in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";

test("agent-chat AC9: an apply request removes mail_search and mail_send from the turn's tools", async () => {
  const t = setup({ google: async () => ({ messages: [] }), script: [{ text: "I filled what I could." }] });
  const running = t.turn({ text: "apply for this job for me" });
  // The runtime reads the open application page first through the browser bridge.
  for (let n = 1; n <= 3; n++) {
    const req = await waitForEvent(t.events, "client_tool", n);
    await answerWait(t.store, U, req.waitId, { result: req.name === "browser_fields" ? { fields: [] } : { title: "Apply", url: "https://jobs.example/apply", text: "Form" } });
    if (req.name === "browser_fields") break;
  }
  await running;
  const offered = t.llm.seen[0].tools.map(x => x.function.name);
  assert.ok(!offered.includes("mail_search"));
  assert.ok(!offered.includes("mail_send"));

  // A normal turn with Google connected still offers them.
  const other = setup({ google: async () => ({ messages: [] }), script: [{ text: "ok" }] });
  await other.turn({ text: "what's new" });
  assert.ok(other.llm.seen[0].tools.some(x => x.function.name === "mail_send"));
});

test("agent-chat AC10: a reply stopped by the token limit says it was cut short", async () => {
  const t = setup({ script: [{ text: "Here is the first part of a very long", stop: "length" }] });
  const msg = await t.turn({ text: "write me everything" });
  assert.equal(msg.error, "The reply was cut short. Ask for less at once.");
  assert.match(msg.text, /first part/);
});

test("agent-chat AC3: tool calls run on the server and feed back until the model answers, at most 12 steps", async () => {
  const { MAX_STEPS } = await import("../server/agent/orchestrator/loop.js");
  assert.equal(MAX_STEPS, 12);
  const t = setup({ script: [{ tools: [call("remember", { fact: "Likes tea" })] }, { text: "Saved." }] });
  const msg = await t.turn({ text: "remember I like tea" });
  assert.equal(msg.text, "Saved.");
  assert.equal(t.llm.seen.length, 2);
  assert.match(t.llm.seen[1].messages.at(-1).content, /Saved to memory/);
  // A model that never stops calling tools is cut off after 12 model calls,
  // then answers once without tools, so the user never gets an empty reply.
  const loop = setup({ script: Array.from({ length: 20 }, (_, i) => (i === 12 ? { text: "Here's where I got to." } : { tools: [call("remember", { fact: "fact " + i }, "c" + i)] })) });
  const out = await loop.turn({ text: "go" });
  assert.equal(loop.llm.seen.length, 13);
  assert.ok(!loop.llm.seen[12].tools, "no tools on the last call");
  assert.equal(out.text, "Here's where I got to.");
});

test("agent-chat AC4: with no OPENAI_API_KEY the server answers 503 no_api_key", async () => {
  const { buildUpstreamRequest } = await import("../server/agent/model/proxy.js");
  const out = buildUpstreamRequest({ tier: "quick", messages: [] }, {});
  assert.deepEqual([out.error.status, out.error.body.code], [503, "no_api_key"]);
});
