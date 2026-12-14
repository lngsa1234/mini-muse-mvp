// "The tailored résumé has been successfully attached… let me know if you'd
// like to proceed with submitting the application!" The user wanted the
// summary card with a Submit now button instead of a question in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, waitForEvent, waitForCard, U } from "../testkit/agent.js";
import { answerWait, readyToSubmit, submitButton } from "../server/agent/runtime.js";

const page = { title: "Apply – Acme", url: "https://jobs.example/apply", text: "Form",
  buttons: [{ text: "Apply", selector: "#top-apply", submits: false }, { text: "Submit application", selector: "frame:2 #submit_app", submits: true }] };
const form = { title: "Apply – Acme", fields: [{ selector: "frame:2 #email", label: "Email", type: "email", value: "avery@example.com", required: true }] };

test("after filling, a reply that asks about submitting brings up the Submit card", async () => {
  const t = setup({ script: [
    { tools: [call("browser_fill", { fields: [{ selector: "frame:2 #email", value: "avery@example.com" }] })] },
    { text: "Your form is filled. Let me know if you'd like to proceed with submitting the application!" }
  ] });
  const running = t.turn({ text: "fill out the Acme form now" });
  const asked = [];
  // Answer the extension's requests until the card shows.
  (async () => {
    for (let n = 1; n <= 12; n++) {
      const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
      if (!req) return;
      asked.push(req.name);
      const result = { browser_snapshot: page, browser_fields: form, browser_fill: { filled: ["frame:2 #email"], skipped: [] }, browser_describe: { text: "Submit application", submits: true, opensApplication: false }, browser_click: { clicked: "frame:2 #submit_app" } }[req.name];
      await answerWait(t.store, U, req.waitId, { result });
    }
  })();
  const card = await waitForCard(t.events);
  assert.equal(card.card.heading, "Ready to submit this application?");
  assert.equal(card.card.yes, "Submit now");
  assert.deepEqual(card.card.rows.find(r => r[0] === "Email"), ["Email", "avery@example.com"]);
  await answerWait(t.store, U, card.id, { answer: true });
  const msg = await running;
  assert.ok(asked.includes("browser_click"), asked.join(","));
  assert.match(msg.text, /press Submit now on the card/);
});

test("the backstop only fires after a fill, without a send click, when the reply mentions submitting", () => {
  const filled = [{ tool: "browser_fill", label: "filled 4 fields" }];
  assert.equal(readyToSubmit(filled, "Ready — shall I submit it?"), true);
  assert.equal(readyToSubmit(filled, "I filled the form. What's your phone number?"), false);
  assert.equal(readyToSubmit([{ tool: "browser_fill", label: "filled 0 fields" }], "submit?"), false);
  assert.equal(readyToSubmit([...filled, { tool: "browser_click", label: "Approved: Submit" }], "Submitted."), false);
  assert.equal(readyToSubmit([{ tool: "browser_attach_resume", label: "attached Avery Quinn Resume.pdf" }, { tool: "browser_click", label: "opened the application form (clicked “Apply”)" }], "Want me to submit?"), true);
  assert.equal(submitButton(page).selector, "frame:2 #submit_app");
  assert.equal(submitButton({ buttons: [{ text: "Next", submits: true }, { text: "Save", submits: true }] }), null);
});

test("asked to submit, Muse first goes to the tracked job's tab, never the last tab used", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "ParallelPartners", role: "Senior TPM", status: "drafted", url: "https://careers.parallelpartners.example/jobs/42" }] };
  const t = setup({ repoSeed: { goals: [goal] }, script: [{ text: "Filled what I could." }] });
  const running = t.turn({ text: "please submit the application" });
  const first = await waitForEvent(t.events, "client_tool", 1);
  assert.deepEqual([first.name, first.input], ["browser_focus", { url: "https://careers.parallelpartners.example/jobs/42" }]);
  await answerWait(t.store, U, first.waitId, { result: { focused: "https://careers.parallelpartners.example/jobs/42", opened: false } });
  for (let n = 2; n <= 4; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    await answerWait(t.store, U, req.waitId, { result: req.name === "browser_fields" ? { fields: [] } : { title: "Senior TPM – ParallelPartners", url: "https://careers.parallelpartners.example/jobs/42", text: "Apply", buttons: [] } });
  }
  await running;
});
