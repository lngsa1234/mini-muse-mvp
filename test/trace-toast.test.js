// Replays what the Dec 15 traces showed on the Toast application:
// - the goal had NO tracked applications, so nothing could find Toast's tab;
// - 11:55 "please try again" read the last tab (GitHub) and stopped;
// - 11:38 "reapply to Toast" wasn't recognised as applying, so the model filled
//   "[Your Email]" (docs_search had no query) and aimed Submit at the résumé
//   upload field #question_2_0_4_0_0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/runtime.js";
import { asksToFillApplication } from "../public/js/agent/intent.js";
import browser from "../server/agent/tools/browser.js";
import library from "../server/agent/tools/library.js";

const TOAST = "https://careers.toasttab.com/jobs/senior-principal-product-manager-vision-ai-experiences-remote-united-states?gh_jid=8402925";
const page = { title: "Senior Principal Product Manager - Vision AI Experiences - Remote, United States", url: TOAST, text: "Apply for this job",
  buttons: [{ text: "Submit application", selector: "#submit_app", submits: true }] };
const form = { title: page.title, url: TOAST, fields: [
  { selector: "#form_legal_first_name_2_0_0", label: "Legal First Name (required)", type: "text", required: true, value: "" },
  { selector: "#form_email_2_0_2", label: "Email (required)", type: "email", required: true, value: "" },
  { selector: "#question_2_0_4_0_0", label: "Resume (required)", type: "file", required: true }] };
const RESUME = "Avery Quinn\nRound Rock, TX|(512) 555-0147|avery@quinnmail.net|LinkedIn\nSUMMARY\nProduct leader";
const seed = () => ({ goals: [{ id: "g1", goal: "Land at least one interview within 30 days", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [] }],
  docs: [{ id: "d1", title: "Avery_Quinn_General_PM", text: RESUME, t: 1 }, { id: "d2", title: "Résumé — Toast · Senior Principal Product Manager - Vision AI Experiences", text: RESUME, t: 2 }] });

async function run(t, text, answers, max = 14) {
  const running = t.turn({ text });
  const asked = [];
  for (let n = 1; n <= max; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    asked.push([req.name, req.input]);
    const a = answers[req.name];
    await answerWait(t.store, U, req.waitId, typeof a === "function" ? a(req.input) : a ?? { result: {} });
  }
  return { msg: await running, asked };
}

test("'reapply', 'refill', 'resubmit' count as applying (11:38 'reapply to Toast' didn't)", () => {
  for (const m of ["reapply to Toast", "please refill the application", "resubmit it", "apply again"]) assert.equal(asksToFillApplication(m), true, m);
});

test("an untracked job named by its tailored résumé: Muse finds it, tracks it and remembers its link", async () => {
  const t = setup({ repoSeed: seed(), script: [{ text: "Filled." }],
    services: { google: async () => { throw new Error("no google"); }, jobsSearch: async () => ({ status: 200, json: { mode: "boards", total: 1, searched: 1, jobs: [{ title: page.title, company: "Toast", url: TOAST }], errors: [] } }) } });
  const { msg, asked } = await run(t, "reapply to Toast", {
    browser_focus: { error: "No open tab shows the Toast job, and there's no link for it." },
    browser_open: { result: { opened: TOAST } },
    browser_snapshot: { result: page },
    browser_fields: { result: form },
    browser_upload: input => ({ result: { attached: input.name } }),
    browser_fill: input => ({ result: { filled: input.fields.map(f => f.selector), skipped: [], failed: [] } })
  });
  assert.deepEqual(asked[0], ["browser_focus", { url: "", company: "Toast" }]);
  assert.equal(asked.find(a => a[0] === "browser_open")[1].url, TOAST);
  // Email comes from the résumé header, never "[Your Email]".
  const fill = asked.find(a => a[0] === "browser_fill")[1].fields;
  assert.deepEqual(fill.find(f => f.selector === "#form_email_2_0_2"), { selector: "#form_email_2_0_2", value: "avery@quinnmail.net" });
  // Toast is now a tracked job with its link, and the turn remembers it.
  assert.deepEqual(t.repo.data.goals[0].applications.map(a => [a.company, a.status, a.url]), [["Toast", "drafted", TOAST]]);
  assert.equal(msg.applyingTo.url, TOAST);
});

test("'please try again' later goes back to the Toast page, never the last tab (11:55 went to GitHub)", async () => {
  const t = setup({ repoSeed: seed(), script: [{ text: "Back on it." }] });
  await t.store.saveMessage(U, { id: "m1", role: "user", text: "reapply to Toast", t: 1 });
  await t.store.saveMessage(U, { id: "m2", role: "assistant", text: "The résumé was attached, but submitting failed.", acts: [], applyingTo: { company: "", role: page.title, url: TOAST }, t: 2 });
  const { asked } = await run(t, "please try again", {
    browser_focus: { result: { focused: TOAST, opened: false } },
    browser_snapshot: { result: page },
    browser_fields: { result: form }
  }, 4);
  assert.deepEqual(asked[0], ["browser_focus", { url: TOAST, company: "" }]);
});

test("Submit aimed at the résumé upload field clicks the form's Submit button instead", async () => {
  const clicked = [];
  const filled = { ...form, fields: form.fields.map(f => f.type === "file" ? { ...f, attached: "Avery Quinn Resume - Toast.pdf" } : { ...f, value: f.type === "email" ? "avery@quinnmail.net" : "Avery" }) };
  const ctx = { timeouts: { pageLoad: 0 }, clientTool: async (name, input) => {
    if (name === "browser_describe") return input.selector === "#question_2_0_4_0_0" ? { text: "", tag: "input", submits: false, opensApplication: false } : { text: "Submit application", submits: true };
    if (name === "browser_snapshot") return page;
    if (name === "browser_fields") return filled;
    if (name === "browser_click") { clicked.push(input.selector); return { clicked: input.selector }; }
    return {};
  } };
  await browser.tools.find(x => x.name === "browser_click").run({ selector: "#question_2_0_4_0_0", description: "submit the application" }, ctx, { ask: async () => true, act() {} });
  assert.deepEqual(clicked, ["#submit_app"]);
});

test("docs_search without a query is an error, not 'no matches'", async () => {
  await assert.rejects(library.tools.find(x => x.name === "docs_search").run({}, { docs: async () => [] }, { act() {} }), /needs a query/);
});

test("'try again' after Muse wrote about the résumé or submitting continues the application", async () => {
  const { makeIntents } = await import("../server/agent/runtime.js");
  for (const last of ["The résumé was attached, but submitting failed.", "Your résumé has been attached.", "Submitting didn't go through."])
    assert.equal(makeIntents([{ role: "assistant", text: last }]).wantsToApply("please try again"), true, last);
});
