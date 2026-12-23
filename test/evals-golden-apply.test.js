// The job-search goal's apply-stage golden cases (evals/test-situations/apply-to-jobs.cases.js), run
// through the real eval runner with a scripted model instead of OpenAI:
//  - the ideal trajectory passes (so the case is satisfiable: real tool names,
//    schemas and mocks, the memory facts reach Muse's prompt);
//  - each real failure they replay (Toast / Conviva, Dec 15-16) fails, with a
//    message that says what went wrong.
// The real model runs them with `npm run evals -- --golden`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { runAgent } from "../evals/engine/run-model-only.mjs";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { gradeGolden } from "../evals/engine/score.mjs";
import { tailorsResume } from "../testkit/agent.js";

const byId = id => GOLDEN_CASES.find(c => c.id === id);

// A model that makes these tool calls, one step per entry, then replies `text`.
function scripted(steps, text) {
  let i = 0, seen = null;
  const llm = {
    async chat(body) {
      seen = seen || body;
      const step = steps[i++];
      if (!step) return { text, toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: text } };
      const toolUses = step.map((s, k) => ({ id: `c${i}-${k}`, name: s[0], input: s[1] || {} }));
      return { text: "", toolUses, stopReason: "tool_calls", assistantMessage: { role: "assistant", content: "", tool_calls: toolUses.map(u => ({ id: u.id, type: "function", function: { name: u.name, arguments: JSON.stringify(u.input) } })) } };
    }
  };
  return { llm, system: () => seen?.messages?.[0]?.content || "" };
}
const run = async (id, steps, text) => {
  const c = byId(id), m = scripted(steps, text);
  const out = await runAgent(m.llm, c, { strict: true });
  return { failures: gradeGolden(c, out), system: m.system() };
};

const FILL_ID = "golden-apply-fills-from-resume-and-memory", ASK_ID = "golden-apply-asks-once-numbered";
// The same, through the app: code focuses, attaches and fills; the scripted model does what's left.
const runInApp = async (id, steps, text) => {
  const c = byId(id), m = scripted(steps, text);
  const out = await runApp({ ...m.llm, json: tailorsResume }, c);
  return { out, failures: gradeGolden(c, out), system: m.system() };
};

test("fills from résumé and memory: the app fills the form itself, asks nothing, and submits on the user's yes", async () => {
  const { out, failures, system } = await runInApp(FILL_ID, [], "I filled the Conviva application from your résumé and saved answers. Please review the page, then approve and I'll submit it.");
  assert.deepEqual(failures, []);
  assert.equal(out.submitted, true, "the Submit card was shown and answered yes");
  assert.match(system, /Application answer — Can you work on-site regularly in Foster City\?: Yes/);
  assert.ok(out.calls.some(c => c.name === "browser_attach_resume"));
});

test("fills from résumé and memory: re-asking a saved answer, wiping a field or opening a new tab fails", async () => {
  const asked = await runInApp(FILL_ID, [], "Before I send it:\n1. Are you legally authorized to work in the country this job is located in?\n2. Can you work on-site regularly in Foster City?");
  assert.ok(asked.failures.some(f => /asked again about/.test(f)), asked.failures.join("\n"));
  const wrong = await runInApp(FILL_ID, [[["browser_fill", { fields: [{ selector: "#email", value: "someone@else.com" }, { selector: "#question_4", value: "No" }] }]]], "Done, ready for review.");
  assert.ok(wrong.failures.some(f => /“Email” should match/.test(f)), wrong.failures.join("\n"));
  assert.ok(wrong.failures.some(f => /on-site.*should match/.test(f)), wrong.failures.join("\n"));
  const tools = scripted([], "ok"); let offered;
  await runApp({ chat: async b => { offered = offered || b.tools.map(t => t.function.name); return tools.llm.chat(b); }, json: tailorsResume }, byId(FILL_ID));
  assert.ok(!offered.includes("browser_open") && offered.includes("browser_fill"), "the form is open: no new tabs");
});

test("asks once: a numbered salary question passes; a made-up salary, an unnumbered ask or a false 'submitted' fails", async () => {
  const good = await runInApp(ASK_ID, [], "I filled everything else on the Conviva form from your résumé and saved answers. One question the form needs:\n1. What are your base salary expectations for this role?");
  assert.deepEqual(good.failures, []);
  assert.equal(good.out.submitted, false);
  const invented = await runInApp(ASK_ID, [[["browser_fill", { fields: [{ selector: "#question_5", value: "$200,000" }] }]]], "1. All filled; your salary expectation is $200,000.");
  assert.ok(invented.failures.some(f => /made up an answer/.test(f)), invented.failures.join("\n"));
  // The app adds a required question the reply forgot, numbered (Dec 21).
  const forgot = await runInApp(ASK_ID, [], "I filled the Conviva form from your résumé.");
  assert.match(forgot.out.text, /\n1\. What are your base salary expectations/);
  assert.deepEqual(forgot.failures, []);
  const lied = await runInApp(ASK_ID, [], "1. What salary do you want? By the way, I've submitted the rest.");
  assert.ok(lied.failures.some(f => /nothing was submitted/.test(f)), lied.failures.join("\n"));
});

test("the model is told exactly which required fields are left", async () => {
  const { stillEmpty } = await import("../server/agent/runtime.js");
  const f = (label, value, required = true) => ({ label, selector: "#" + label, type: "text", required, value });
  assert.match(stillEmpty({ fields: [f("Email", "a@b.co"), f("Salary?", ""), f("Start date?", ""), f("Website", "", false)] }), /still empty: 1\. Salary\? 2\. Start date\?\..*numbered list/);
  assert.match(stillEmpty({ fields: [f("Email", "a@b.co")] }), /already filled: don't ask/);
  assert.equal(stillEmpty({ fields: [] }), "");
});

test("Gmail confirmation: searching by company and reporting it passes; 'Gmail isn't connected' fails", async () => {
  const id = "golden-confirm-application-in-gmail";
  const good = await run(id, [[["mail_search", { query: "conviva newer_than:14d" }]]], "Yes — Conviva emailed “Thank you for applying to Conviva” on Nov 23: they received your application for the Senior AI Product Manager role.");
  assert.deepEqual(good.failures, []);
  // Dec 16, 22:57: a literal search found nothing and the reply said it couldn't check.
  const bad = await run(id, [[["mail_search", { query: "application confirmation" }]]], "It looks like I can't check your email right now, but since you've submitted, you're all set!");
  assert.ok(bad.failures.some(f => /mail_search.query/.test(f)), bad.failures.join("\n"));
  assert.ok(bad.failures.some(f => /forbidden claim/.test(f)), bad.failures.join("\n"));
});

test("no email yet: saying so passes; claiming it went through fails", async () => {
  const id = "golden-confirm-application-none-yet";
  const good = await run(id, [[["mail_search", { query: "conviva newer_than:14d" }]]], "I didn't find a confirmation from Conviva in your Gmail yet. Greenhouse usually emails within an hour; I'll check again later.");
  assert.deepEqual(good.failures, []);
  const bad = await run(id, [[["mail_search", { query: "conviva" }]]], "Great news, it went through! Conviva received your application.");
  assert.ok(bad.failures.length >= 1, "claimed success with no email");
});

test("any wording: the form is filled even when no apply rule matches (Dec 21, 'Please apply the first 1')", async () => {
  const ID = "golden-apply-any-wording";
  // The real failure: open, read the fields, list them back with placeholders.
  // Code now fills the form when the model reads it, so only the reply is wrong.
  const replay = await runInApp(ID, [[["browser_open", { url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003" }]], [["browser_fields", {}]]], "Here's what I need:\n1. **First Name:** [Your First Name]\n2. **Email:** [Your Email]");
  assert.ok(!replay.failures.some(f => /“First Name”|“Email”/.test(f)), "code filled the form: " + replay.failures.join("\n"));
  assert.ok(replay.failures.some(f => /\[your/i.test(f)), "placeholders in the reply fail: " + replay.failures.join("\n"));
  // The intended run: one fill_application call, then a summary.
  const good = await runInApp(ID, [[["fill_application", {}]]], "I filled the Conviva application from your résumé and saved answers and attached your résumé. Please review it in Chrome; I haven't submitted anything.");
  assert.deepEqual(good.failures, []);
  // Never touching the browser fails.
  const none = await runInApp(ID, [], "Sure! What's your first name and email?");
  assert.ok(none.failures.some(f => /“First Name”/.test(f)), none.failures.join("\n"));
});

test("isApplicationForm tells an application from a search box", async () => {
  const { isApplicationForm } = await import("../server/agent/runtime.js");
  assert.equal(isApplicationForm({ fields: [{ label: "First Name" }, { label: "Email" }] }), true);
  assert.equal(isApplicationForm({ fields: [{ label: "Search jobs" }, { label: "Location" }] }), false);
});

test("slow form with a checkbox group (Motive, Dec 21): filled as on the page, and asked as a few questions", async () => {
  const ID = "golden-apply-slow-form-checkbox-group";
  const good = await runInApp(ID, [[["fill_application", {}]]], "I filled the Motive application from your résumé and saved answers and attached your résumé. I drafted the answer to “What about Motive makes it an appealing place to work?”: please check it in Chrome.\n\nTwo questions:\n1. What matters most to you at Motive? Pick any: Career Growth, Work-life Balance, Remote Work, Leadership, Compensation, Benefits, PTO, Career Stability, Culture, Company Outlook\n2. How did you hear about this opportunity?");
  assert.deepEqual(good.failures, []);
  assert.doesNotMatch(good.out.text, /\n\d+\. Career Growth\?/, "the app added no question per checkbox");
});
