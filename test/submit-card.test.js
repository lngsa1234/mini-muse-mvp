// "The tailored résumé has been successfully attached… let me know if you'd
// like to proceed with submitting the application!" The user wanted the
// summary card with a Submit now button instead of a question in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, waitForEvent, waitForCard, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { readyToSubmit, submitButton } from "../server/agent/workflows/apply/form.js";

const page = { title: "Apply – Acme", url: "https://jobs.example/apply", text: "Form",
  buttons: [{ text: "Apply", selector: "#top-apply", submits: false }, { text: "Submit application", selector: "frame:2 #submit_app", submits: true }] };
const form = { title: "Apply – Acme", url: "https://jobs.example/apply", fields: [{ selector: "frame:2 #email", label: "Email", type: "email", value: "avery@quinnmail.net", required: true }] };

test("after filling, a reply that asks about submitting brings up the Submit card", async () => {
  const t = setup({ script: [
    { tools: [call("browser_fill", { fields: [{ selector: "frame:2 #email", value: "avery@quinnmail.net" }] })] },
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
  assert.deepEqual(card.card.rows.find(r => r[0] === "Email"), ["Email", "avery@quinnmail.net"]);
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
    { selector: "#email", label: "Email", type: "email", value: "avery@quinnmail.net" },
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
  // No thank-you page and no Gmail here: Muse says so itself and doesn't mark it applied.
  assert.match(msg.text, /^I clicked Submit on your Toast “Senior PM” application, but the page shows no confirmation, and I couldn't check Gmail: Gmail isn't connected\./);
  assert.deepEqual([t.repo.data.goals[0].applications[0].status, t.repo.data.goals[0].applications[0].confirmation], ["drafted", "pending"]);
});

test("which messages mean 'send the filled form'", async () => {
  const { makeIntents } = await import("../server/agent/intent/route.js");
  const ready = makeIntents([{ role: "assistant", text: "Let me know when you're ready for me to click the Submit button!" }]);
  for (const m of ["Go", "go — submit Toast", "yes", "submit it", "Go ahead"]) assert.equal(ready.wantsToSubmit(m), true, m);
  const shortlist = makeIntents([{ role: "assistant", text: "Which ones should I apply to?" }]);
  for (const m of ["go", "yes"]) assert.equal(shortlist.wantsToSubmit(m), false, m);
  assert.equal(makeIntents([]).wantsToSubmit("fill in the application form"), false);
});

test("the full résumé for the job is used, and Submit waits for required fields", async () => {
  const { pickResume } = await import("../server/agent/applicant/resume.js");
  const { requiredEmpty } = await import("../server/agent/workflows/apply/form.js");
  const docs = [
    { id: "a", title: "Résumé", text: "…", t: 1 },
    { id: "b", title: "Résumé — Acme Senior PM", text: "…", t: 5 },
    { id: "c", title: "Résumé — Vision AI Experiences", text: "…", t: 3 },
    { id: "n", title: "Trip notes", text: "…", t: 9 }
  ];
  assert.equal(pickResume(docs, { company: "Vision AI Experiences" }).id, "c");
  // Another job's tailored résumé is never used (Conviva got Toast's): the original.
  assert.equal(pickResume(docs, { company: "Toast" }).id, "a");
  assert.equal(pickResume(docs, null).id, "a");
  assert.equal(pickResume([{ id: "n", title: "Trip notes" }], null), null);
  assert.deepEqual(requiredEmpty({ fields: [
    { label: "Email", required: true, value: "a@b.c" }, { label: "Phone", required: true, value: "" },
    { label: "Resume", type: "file", required: true, attached: "r.pdf" }, { label: "I agree", type: "checkbox", required: true, checked: false },
    { label: "Password", required: true, sensitive: true }] }), ["Phone", "I agree"]);
});


// Answers the extension's requests in order; returns the tools it was asked for.
async function answerTools(t, answers, max = 8) {
  const asked = [];
  for (let n = 1; n <= max; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    asked.push([req.name, req.input]);
    const a = answers[req.name];
    await answerWait(t.store, U, req.waitId, typeof a === "function" ? a(req.input) : a ?? { result: {} });
  }
  return asked;
}
const toastJob = { title: "Senior Principal Product Manager - Vision AI Experiences", company: "Toast", url: "https://job-boards.greenhouse.io/toast/jobs/7" };
const toastPage = { title: "Job Application for Senior Principal Product Manager - Vision AI Experiences at Toast", url: toastJob.url, text: "Apply for this job", buttons: [] };
const goalWith = app => ({ id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [app] });

test("no tab shows the job and there's no link: Muse finds the posting on the company's board and opens it", async () => {
  const boardsAsked = [];
  const t = setup({ repoSeed: { goals: [goalWith({ company: "Toast", role: "Senior Principal Product Manager - Vision AI Experiences", status: "drafted" })] },
    script: [{ text: "Filled what I could." }],
    services: { google: async () => { throw new Error("no google"); },
      jobsSearch: async q => { boardsAsked.push(q.boards); return { status: 200, json: { mode: "boards", total: 2, searched: 3, jobs: [{ ...toastJob, title: "Software Engineer II" }, toastJob], errors: [] } }; } } });
  const running = t.turn({ text: "please submit the Toast application" });
  const asked = await answerTools(t, {
    browser_focus: { error: "No open tab shows the Toast job, and there's no link for it." },
    browser_open: { result: { opened: toastJob.url, tabId: 9 } },
    browser_snapshot: { result: toastPage },
    browser_fields: { result: { title: toastPage.title, url: toastJob.url, fields: [] } }
  }, 4);
  await running;
  assert.deepEqual(boardsAsked, [["greenhouse:toast", "lever:toast", "ashby:toast"]]);
  assert.deepEqual(asked.map(a => a[0]), ["browser_focus", "browser_open", "browser_snapshot", "browser_fields"]);
  assert.equal(asked[1][1].url, toastJob.url);
  assert.equal(t.repo.data.goals[0].applications[0].url, toastJob.url, "the link is saved for next time");
});

test("the tab is another company's job (LinkedIn): Muse opens the tracked posting and reads that instead", async () => {
  const toastLinkedIn = "https://www.linkedin.com/jobs/view/111";
  const t = setup({ repoSeed: { goals: [goalWith({ company: "Toast", role: "Senior PM", status: "drafted", url: toastLinkedIn })] }, script: [{ text: "On the Toast posting now." }] });
  const running = t.turn({ text: "submit the Toast application" });
  let snaps = 0;
  const asked = await answerTools(t, {
    browser_focus: { result: { focused: "https://www.linkedin.com/jobs/view/222", opened: false } },
    browser_snapshot: () => ({ result: snaps++ === 0
      ? { title: "Staff Engineer | Acme | LinkedIn", url: "https://www.linkedin.com/jobs/view/222", text: "About the job. Responsibilities. Qualifications. Apply" }
      : { title: "Senior PM | Toast | LinkedIn", url: toastLinkedIn, text: "About the job. Apply" } }),
    browser_open: { result: { opened: toastLinkedIn } },
    browser_fields: { result: { title: "Senior PM | Toast", url: toastLinkedIn, fields: [] } }
  }, 5);
  await running;
  assert.deepEqual(asked.map(a => a[0]), ["browser_focus", "browser_snapshot", "browser_open", "browser_snapshot", "browser_fields"]);
  assert.equal(asked[2][1].url, toastLinkedIn);
  assert.match(JSON.stringify(t.llm.seen[0]), /Senior PM \| Toast \| LinkedIn/);
});

test("the posting can't be found anywhere: Muse asks for its link, and only then", async () => {
  const t = setup({ repoSeed: { goals: [goalWith({ company: "Toast", role: "Senior PM", status: "drafted" })] }, script: [{ text: "should not run" }],
    services: { google: async () => { throw new Error("no google"); }, jobsSearch: async () => ({ status: 200, json: { mode: "boards", total: 0, searched: 0, jobs: [], errors: ["no such board"] } }), webSearch: async () => ({ status: 200, json: { results: [] } }) } });
  const running = t.turn({ text: "submit the Toast application" });
  await answerTools(t, { browser_focus: { error: "No open tab shows the Toast job, and there's no link for it." } }, 1);
  const msg = await running;
  assert.equal(msg.text, "I couldn't find the Toast “Senior PM” posting on Toast's job board or on the web, and no Chrome tab shows it. Paste its link and I'll open it and carry on.");
  assert.equal(t.llm.seen.length, 0);
});
