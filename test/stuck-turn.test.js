// "Muse is still working on another message" after the platform had already
// stopped that turn: Stop didn't clear it, and it blocked the chat for 10 min.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U } from "../testkit/agent.js";
import { cancelTurn, BUSY_WINDOW_MS } from "../server/agent/orchestrator/waits.js";

const dead = { id: "m9", role: "assistant", text: "", live: true, status: "Waiting for your approval…", t: 1, updatedAt: Date.now() - 60_000,
  acts: [{ id: "a1", tool: "browser_click", approval: "pending", card: { summary: "Submit the application" } }] };

test("Stop frees the chat even when the turn was already stopped by the platform", async () => {
  const t = setup({ script: [{ text: "Hi again." }] });
  await t.store.saveMessage(U, { id: "u1", role: "user", text: "submit it", t: 0 });
  await t.store.saveMessage(U, { ...dead });
  assert.equal(await t.turn({ text: "hello?" }), null, "busy before Stop");
  await cancelTurn(t.store, U, "m9");
  const m = await t.store.getMessage(U, "m9");
  assert.deepEqual([m.live, m.text, m.acts[0].approval], [false, "Stopped.", "expired"]);
  const next = await t.turn({ text: "hello?" });
  assert.equal(next.text, "Hi again.");
});

test("a dead turn stops blocking once the platform's limit has passed", async () => {
  assert.ok(BUSY_WINDOW_MS <= 330_000);
  const t = setup({ script: [{ text: "Back." }] });
  await t.store.saveMessage(U, { ...dead, updatedAt: Date.now() - BUSY_WINDOW_MS - 1000 });
  assert.equal((await t.turn({ text: "hi" })).text, "Back.");
});

test("a slow “still working” save can't land after the final one (Dec 23: Muse refused messages for five minutes)", async () => {
  const { setup, call, U } = await import("../testkit/agent.js");
  const t = setup({ script: [{ tools: [call("docs_search", { query: "x" })] }, { text: "Done here." }] });
  const save = t.store.saveMessage.bind(t.store);
  // Saves made while the turn runs are slower than the last one.
  t.store.saveMessage = async (u, m) => { const copy = JSON.parse(JSON.stringify(m)); await new Promise(r => setTimeout(r, m.live ? 60 : 1)); return save(u, copy); };
  await t.turn({ text: "hello" });
  await new Promise(r => setTimeout(r, 200));
  const last = (await t.store.listChat(U)).at(-1);
  assert.equal(last.live, false); assert.equal(last.text, "Done here.");
});
