// Seen: "submit the toast application" after Toast had been submitted (marked
// applied): Muse didn't recognise the job and worked in an unrelated chat tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/turn.js";

const goal = status => ({ id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }],
  applications: [{ company: "Toast", role: "Senior PM", status, url: "https://job-boards.greenhouse.io/toast/jobs/7" }] });

test("a named job that's already applied: Muse says so and touches no tab", async () => {
  const t = setup({ repoSeed: { goals: [goal("applied")] }, script: [{ text: "should not run" }] });
  const msg = await t.turn({ text: "submit the toast application" });
  assert.match(msg.text, /^Your Toast “Senior PM” application is already marked applied: the submit went through\./);
  assert.equal(t.events.filter(e => e[0] === "client_tool").length, 0);
  assert.equal(t.llm.seen.length, 0);
});

test("'reapply to Toast' goes to the Toast job's tab again", async () => {
  const t = setup({ repoSeed: { goals: [goal("applied")] }, script: [{ text: "ok" }] });
  const running = t.turn({ text: "it didn't go through, reapply to Toast — submit it" });
  const first = await waitForEvent(t.events, "client_tool", 1);
  assert.deepEqual([first.name, first.input.company], ["browser_focus", "Toast"]);
  await answerWait(t.store, U, first.waitId, { error: "stop here" });
  await running;
});

test("no tracked job: a chat page full of job words isn't taken for an application", async () => {
  const t = setup({ script: [{ text: "should not run" }] });
  const running = t.turn({ text: "please submit the application" });
  const focus = await waitForEvent(t.events, "client_tool", 1);
  assert.deepEqual([focus.name, focus.input], ["browser_focus", { url: "", company: "" }], "no job named: the extension picks an open job-site tab");
  await answerWait(t.store, U, focus.waitId, { error: "No open tab is a job application or careers page." });
  const req = await waitForEvent(t.events, "client_tool", 2);
  assert.equal(req.name, "browser_snapshot");
  await answerWait(t.store, U, req.waitId, { result: { title: "Job application help", url: "https://chat.example.com/c/123", text: "Your application: résumé attached. Responsibilities, qualifications, work authorization, sponsorship…" } });
  const msg = await running;
  assert.match(msg.text, /isn't a job application, so I didn't read or fill anything there/);
  assert.equal(t.llm.seen.length, 0);
});

test("'please try again' after Muse talked about the application carries on with it", async () => {
  const { makeIntents } = await import("../server/agent/orchestrator/turn.js");
  const after = makeIntents([{ role: "assistant", text: "I tried to attach your résumé but the upload field could not be matched. Please attach it manually." }]);
  for (const m of ["please try again", "try again", "continue", "done", "ok, I've attached it", "retry"]) assert.equal(after.wantsToApply(m), true, m);
  const chat = makeIntents([{ role: "assistant", text: "Here's a recipe for banana bread." }]);
  for (const m of ["please try again", "continue"]) assert.equal(chat.wantsToApply(m), false, m);
  assert.equal(after.wantsToApply("try again but make it shorter, and also explain why the sky is blue in detail please"), false);
});
