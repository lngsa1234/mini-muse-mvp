// "Great choice! … Please hold on while I prepare the document.
//  (Actions taken: tailor_resume: Drafting …)" with no tool called. The model
// copied the history format, which wrote past actions as that text line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessages } from "../server/agent/orchestrator/prompt.js";
import { runLoop, claimsAction } from "../server/agent/orchestrator/loop.js";

const chat = [
  { role: "user", text: "find me jobs" },
  { role: "assistant", text: "Here are 3 fits. Which ones should I apply to?", acts: [{ tool: "find_jobs", label: "Ranked 12 postings" }, { tool: "track_application", label: "Saved ParallelPartners" }] },
  { role: "user", text: "ParallelPartners" }
];

test("past actions reach the model as tool calls, never as copyable text", () => {
  const msgs = buildMessages("sys", chat);
  assert.ok(!JSON.stringify(msgs).includes("Actions taken"));
  const call = msgs.find(m => m.tool_calls);
  assert.deepEqual(call.tool_calls.map(c => c.function.name), ["find_jobs", "track_application"]);
  const results = msgs.filter(m => m.role === "tool");
  assert.deepEqual(results.map(r => r.tool_call_id), call.tool_calls.map(c => c.id));
  assert.equal(results[0].content, "Ranked 12 postings");
  assert.deepEqual(msgs.map(m => m.role), ["system", "user", "assistant", "tool", "tool", "assistant", "user"]);
});

test("an assistant turn with no actions still merges and never leads", () => {
  const msgs = buildMessages("sys", [{ role: "assistant", text: "hi" }, { role: "user", text: "a" }, { role: "assistant", text: "b" }, { role: "assistant", text: "c" }]);
  assert.deepEqual(msgs.map(m => m.role), ["system", "user", "assistant"]);
  assert.equal(msgs[2].content, "b\n\nc");
});

const fakeLlm = replies => {
  const seen = [];
  return { seen, chat: async ({ messages }) => { seen.push(messages.length); const r = replies.shift(); return r.tool ? { text: "", stopReason: "tool_calls", toolUses: [{ id: "t1", name: r.tool, input: {} }], assistantMessage: { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: r.tool, arguments: "{}" } }] } } : { text: r.text, stopReason: "stop", toolUses: [] }; } };
};
const tools = [{ name: "tailor_resume", execute: async () => ({ saved: "Résumé — ParallelPartners" }) }];
const FAKE = "Great choice! I'll draft a tailored résumé for this role. Please hold on for a moment while I prepare the document.\n(Actions taken: tailor_resume: Drafting a tailored résumé)";

test("announcing work without a tool call is sent back once, and the tool then runs", async () => {
  const llm = fakeLlm([{ text: FAKE }, { tool: "tailor_resume" }, { text: "Saved your tailored résumé." }]);
  let ran = 0; const t = [{ ...tools[0], execute: async () => { ran++; return "ok"; } }];
  const out = await runLoop({ llm, messages: [{ role: "system", content: "s" }, { role: "user", content: "ParallelPartners" }], tools: t });
  assert.equal(ran, 1);
  assert.equal(out.text, "Saved your tailored résumé.");
});

test("sent back only once; a copied Actions line never reaches the user", async () => {
  const llm = fakeLlm([{ text: FAKE }, { text: FAKE }]);
  const out = await runLoop({ llm, messages: [{ role: "system", content: "s" }, { role: "user", content: "x" }], tools });
  assert.equal(llm.seen.length, 2);
  assert.ok(!out.text.includes("Actions taken"));
});

test("plain questions and offers are not treated as claims", () => {
  for (const t of ["Which ones should I apply to?", "Want me to tailor a résumé for it?", "Let me know if you want me to search again."]) assert.equal(claimsAction(t), false, t);
});
