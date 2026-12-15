// "The tailored résumé has been successfully attached… let me know if you'd
// like to proceed with submitting the application!" The user wanted the
// summary card with a Submit now button instead of a question in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, waitForEvent, waitForCard, U } from "../testkit/agent.js";
import { answerWait, readyToSubmit, submitButton } from "../server/agent/runtime.js";

const page = { title: "Apply – Acme", url: "https://jobs.example/apply", text: "Form",
  buttons: [{ text: "Apply", selector: "#top-apply", submits: false }, { text: "Submit application", selector: "frame:2 #submit_app", submits: true }] };
const form = { title: "Apply – Acme", url: "https://jobs.example/apply", fields: [{ selector: "frame:2 #email", label: "Email", type: "email", value: "avery@example.com", required: true }] };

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
  assert.deepEqual([first.name, first.input], ["browser_focus", { url: "https://careers.parallelpartners.example/jobs/42", company: "ParallelPartners" }]);
  await answerWait(t.store, U, first.waitId, { result: { focused: "https://careers.parallelpartners.example/jobs/42", opened: false } });
  for (let n = 2; n <= 4; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    await answerWait(t.store, U, req.waitId, { result: req.name === "browser_fields" ? { fields: [] } : { title: "Senior TPM – ParallelPartners", url: "https://careers.parallelpartners.example/jobs/42", text: "Apply", buttons: [] } });
  }
  await running;
});

test("'Go — submit Toast' on a filled form goes straight to the final card", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: "https://careers.toasttab.example/jobs/7" }] };
  const t = setup({ repoSeed: { goals: [goal] }, script: [{ text: "should not be needed" }] });
  const filledForm = { title: "Toast – Senior PM", url: "https://careers.toasttab.example/jobs/7", fields: [
    { selector: "#first", label: "First Name", type: "text", value: "Avery" },
    { selector: "#email", label: "Email", type: "email", value: "avery@example.com" },
    { selector: "#resume", label: "Resume", type: "file", attached: "Avery Quinn Resume - Toast.pdf" }] };
  const snap = { title: "Toast – Senior PM", url: "https://careers.toasttab.example/jobs/7", text: "", buttons: [{ text: "Submit application", selector: "#submit", submits: true }] };
  await t.store.saveMessage(U, { id: "m1", role: "user", text: "submit the Toast application", t: 1 });
  await t.store.saveMessage(U, { id: "m2", role: "assistant", text: "The résumé has been attached. Let me know when you're ready for me to click the Submit button!", acts: [], t: 2 });
  const running = t.turn({ text: "Go — submit Toast" });
  (async () => {
    for (let n = 1; n <= 8; n++) {
      const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
      if (!req) return;
      const result = { browser_focus: { focused: snap.url, opened: false }, browser_snapshot: snap, browser_fields: filledForm, browser_describe: { text: "Submit application", submits: true, opensApplication: false }, browser_click: { clicked: "#submit" } }[req.name];
      await answerWait(t.store, U, req.waitId, { result });
    }
  })();
  const card = await waitForCard(t.events);
  assert.equal(card.card.yes, "Submit now");
  assert.deepEqual(card.card.rows.find(r => r[0] === "Resume"), ["Resume", "Avery Quinn Resume - Toast.pdf (attached)"]);
  await answerWait(t.store, U, card.id, { answer: true });
  const msg = await running;
  assert.equal(t.llm.seen.length, 0, "no model step between 'go' and the card");
  assert.equal(msg.text, "Submitted your Toast application. Check the tab for the site's confirmation.");
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
});

test("which messages mean 'send the filled form'", async () => {
  const { makeIntents } = await import("../server/agent/runtime.js");
  const ready = makeIntents([{ role: "assistant", text: "Let me know when you're ready for me to click the Submit button!" }]);
  for (const m of ["Go", "go — submit Toast", "yes", "submit it", "Go ahead"]) assert.equal(ready.wantsToSubmit(m), true, m);
  const shortlist = makeIntents([{ role: "assistant", text: "Which ones should I apply to?" }]);
  for (const m of ["go", "yes"]) assert.equal(shortlist.wantsToSubmit(m), false, m);
  assert.equal(makeIntents([]).wantsToSubmit("fill in the application form"), false);
});

test("the full résumé for the job is used, and Submit waits for required fields", async () => {
  const { pickResume, requiredEmpty } = await import("../server/agent/runtime.js");
  const docs = [
    { id: "a", title: "Résumé", text: "…", t: 1 },
    { id: "b", title: "Résumé — Acme Senior PM", text: "…", t: 5 },
    { id: "c", title: "Résumé — Vision AI Experiences", text: "…", t: 3 },
    { id: "n", title: "Trip notes", text: "…", t: 9 }
  ];
  assert.equal(pickResume(docs, { company: "Vision AI Experiences" }).id, "c");
  assert.equal(pickResume(docs, { company: "Toast" }).id, "b");
  assert.equal(pickResume(docs, null).id, "b");
  assert.equal(pickResume([{ id: "n", title: "Trip notes" }], null), null);
  assert.deepEqual(requiredEmpty({ fields: [
    { label: "Email", required: true, value: "a@b.c" }, { label: "Phone", required: true, value: "" },
    { label: "Resume", type: "file", required: true, attached: "r.pdf" }, { label: "I agree", type: "checkbox", required: true, checked: false },
    { label: "Password", required: true, sensitive: true }] }), ["Phone", "I agree"]);
});


test("no tab shows the job and there's no link: Muse finds the posting itself, never asks the user to switch tabs", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted" }] };
  const t = setup({ repoSeed: { goals: [goal] }, script: [{ text: "Looking for the Toast posting." }] });
  const running = t.turn({ text: "please submit the Toast application" });
  const first = await waitForEvent(t.events, "client_tool", 1);
  assert.deepEqual([first.name, first.input], ["browser_focus", { url: "", company: "Toast" }]);
  await answerWait(t.store, U, first.waitId, { error: "No open tab shows the Toast job, and there's no link for it." });
  await running;
  const sent = JSON.stringify(t.llm.seen[0]);
  assert.match(sent, /Don't ask the user to open or switch tabs: find the posting yourself \(jobs_search with boards \[\\"greenhouse:toast\\",\\"lever:toast\\",\\"ashby:toast\\"\]/);
  assert.equal(t.events.filter(e => e[0] === "client_tool").length, 1, "no snapshot of whatever tab was last used");
});

test("the tab is another company's job (LinkedIn): Muse finds the right posting instead of filling it", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: "https://www.linkedin.com/jobs/view/111" }] };
  const t = setup({ repoSeed: { goals: [goal] }, script: [{ text: "Finding it." }] });
  const running = t.turn({ text: "submit the Toast application" });
  const answers = { browser_focus: { focused: "https://www.linkedin.com/jobs/view/222", opened: false },
    browser_snapshot: { title: "Staff Engineer | Acme | LinkedIn", url: "https://www.linkedin.com/jobs/view/222", text: "About the job. Responsibilities. Qualifications. Apply" } };
  for (let n = 1; n <= 2; n++) { const req = await waitForEvent(t.events, "client_tool", n); await answerWait(t.store, U, req.waitId, { result: answers[req.name] }); }
  const msg = await running;
  assert.equal(msg.text, "Finding it.");
  assert.match(JSON.stringify(t.llm.seen[0]), /apply to the Toast Senior PM job, but no Chrome tab shows it/);
});
