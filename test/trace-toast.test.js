// Replays what the Dec 15 traces showed on the Toast application:
// - the goal had NO tracked applications, so nothing could find Toast's tab;
// - 11:55 "please try again" read the last tab (GitHub) and stopped;
// - 11:38 "reapply to Toast" wasn't recognised as applying, so the model filled
//   "[Your Email]" (docs_search had no query) and aimed Submit at the résumé
//   upload field #question_2_0_4_0_0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/turn.js";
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
  const { makeIntents } = await import("../server/agent/orchestrator/turn.js");
  for (const last of ["The résumé was attached, but submitting failed.", "Your résumé has been attached.", "Submitting didn't go through."])
    assert.equal(makeIntents([{ role: "assistant", text: last }]).wantsToApply("please try again"), true, last);
});

test("12:22: a filled dropdown counts as answered, so it isn't reported as 'didn't keep' and Submit isn't refused", async () => {
  const { unanswered } = await import("../server/agent/context/applicant.js");
  const yn = [{ label: "", value: "" }, { label: "Yes", value: "94465789f8331ad12f75a072a9c7a183" }, { label: "No", value: "7fc0f70a0fcb3034ec9504b612d4ee72" }];
  assert.equal(unanswered({ type: "select", options: yn, value: "94465789f8331ad12f75a072a9c7a183", selected: "Yes" }), false);
  assert.equal(unanswered({ type: "select", options: yn, value: "", selected: "" }), true);
});

test("12:23: a browser tool goes back to the application's tab first (it filled muse.ai)", async () => {
  const calls = [];
  const ctx = { applyingTo: { company: "Toast", url: TOAST }, clientTool: async (name, input) => { calls.push([name, input]); return name === "browser_snapshot" ? page : name === "browser_fields" ? form : { filled: [], skipped: [], failed: [] }; } };
  await browser.tools.find(x => x.name === "browser_fill").run({ fields: [{ label: "Email", value: "avery@quinnmail.net" }] }, ctx, { act() {} });
  assert.deepEqual(calls[0], ["browser_focus", { url: TOAST, company: "Toast" }]);
  assert.equal(calls.filter(c => c[0] === "browser_focus").length, 1, "once per turn");
});

test("12:22: the code-side fill leaves the site's job search box alone", async () => {
  const { answerFor, applicantFacts } = await import("../server/agent/context/applicant.js");
  const facts = applicantFacts({ resumes: [RESUME] });
  assert.equal(answerFor({ selector: "#search_control_query_4_0", label: "Search by location", type: "text" }, facts), null);
  assert.equal(answerFor({ selector: "#question_2_0_4_1_0", label: "Location (required)", type: "text" }, facts), "Round Rock, TX");
});

test("12:22: browser_attach_resume accepts the PDF's file name the model passes as doc_id", async () => {
  const sent = [];
  const docs = async () => [{ id: "d1", title: "Avery_Quinn_General_PM", text: RESUME, t: 1 }, { id: "d2", title: "Résumé — Toast · Senior Principal Product Manager - Vision AI Experiences", text: RESUME, t: 2 }];
  const ctx = { docs, clientTool: async (name, input) => { if (name === "browser_snapshot") return page; if (name === "browser_fields") return form; sent.push(input); return { attached: input.name }; } };
  const out = await browser.tools.find(x => x.name === "browser_attach_resume").run({ selector: "#question_2_0_4_0_0", doc_id: "Avery Quinn Resume - Toast.pdf" }, ctx, { act() {} });
  assert.equal(out.from, "Résumé — Toast · Senior Principal Product Manager - Vision AI Experiences");
});
