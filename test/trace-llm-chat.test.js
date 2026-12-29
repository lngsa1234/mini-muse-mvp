// Muse's own chat steps record what the model was sent and which tools it picked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeLlm } from "../server/agent/model/llm.js";
import { withTrace, activeContext } from "../server/observe/trace-node.js";

const sse = evts => (async function* () { for (const e of evts) yield `data: ${JSON.stringify(e)}\n\n`; })();
const fetchImpl = async () => ({ ok: true, status: 200, body: sse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "1", function: { name: "mail_search", arguments: "{}" } }] }, finish_reason: "tool_calls" }] },
  { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }]) });
async function chatSpan(env) {
  let span;
  await withTrace("agent.turn", async () => {
    await makeLlm({ env: { OPENAI_API_KEY: "k" }, fetchImpl }).chat({ tier: "quick", messages: [{ role: "system", content: "You are Muse" }, { role: "user", content: "any replies?" }] });
    span = activeContext().collector.spans.find(s => s.name === "gen_ai.chat");
    return { status: 200 };
  }, { env: { OBS_ENABLED: "true", ...env } })({ method: "POST", headers: {} });
  return span.attributes;
}

test("a chat step records its prompt and the tools it called", async () => {
  const a = await chatSpan({});
  assert.equal(a["gen_ai.prompt"], "[system]\nYou are Muse\n\n[user]\nany replies?");
  assert.deepEqual(a["gen_ai.response.tool_calls"], ["mail_search"]);
});

test("with content capture off, a chat step keeps only the prompt's size", async () => {
  assert.equal((await chatSpan({ OBS_CAPTURE_CONTENT: "false" }))["gen_ai.prompt"].redacted, true);
});
