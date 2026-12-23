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

test("fills from résumé and memory: the app finishes the form itself, asks nothing, and submits on the user's yes", async () => {
  const { out, failures, system } = await runInApp(FILL_ID, [], "MODEL");
  assert.deepEqual(failures, []);
  assert.equal(out.submitted, true, "the Submit card was shown and answered yes");
  assert.equal(system, "", "nothing was left to answer, so the model was never asked");
  assert.ok(out.calls.some(c => c.name === "browser_attach_resume"));
});

test("a filled form is out of the model's reach: it can't wipe a field, ask again or open a tab", async () => {
  const wrong = await runInApp(FILL_ID, [[["browser_fill", { fields: [{ selector: "#email", value: "someone@else.com" }, { selector: "#question_4", value: "No" }] }]]], "Are you legally authorized to work in the country this job is located in?");
  assert.deepEqual(wrong.failures, []);
  assert.equal(wrong.out.form.find(f => f.selector === "#email").value, "avery@quinnmail.net");
});

test("asks once: a fact Muse must never guess is asked, numbered, and nothing is submitted or claimed", async () => {
  const { out, failures } = await runInApp(ASK_ID, [], "I've submitted it.");
  assert.deepEqual(failures, []);
  assert.match(out.text, /\n1\. Do you currently hold an active US security clearance\?/);
  assert.equal(out.submitted, false);
  // Even when the model answers it anyway.
  const c = byId(ASK_ID), pushy = async p => /^Answer the questions left/.test(p) ? { answers: [{ n: 1, answer: "Yes", basis: "resume" }] } : tailorsResume(p);
  const guessed = await runApp({ ...scripted([], "x").llm, json: pushy }, c);
  assert.equal(guessed.form.find(f => f.selector === "#question_5").value, "");
});

test("estimates: salary and 'how did you hear' are filled, marked, and need no question", async () => {
  const c = byId("golden-apply-estimates-what-it-can");
  const json = async p => /^Answer the questions left/.test(p) ? { answers: [{ n: 1, answer: "185k", basis: "estimate" }, { n: 2, answer: "The company's job board", basis: "estimate" }] } : tailorsResume(p);
  const out = await runApp({ ...scripted([], "x").llm, json }, c);
  assert.deepEqual(gradeGolden(c, out), []);
  assert.match(out.text, /My estimates, please check:\*\*\n- What are your base salary expectations for this role\?: \*\*\$185,000\*\*/);
  assert.match(out.text, /make my salary \$210k/);
});

test("the model is told exactly which required fields are left", async () => {
  const { stillEmpty } = await import("../server/agent/workflows/apply/form.js");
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
  // Reading the fields now makes code fill the form and finish the turn.
  const replay = await runInApp(ID, [[["browser_open", { url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003" }]], [["browser_fields", {}]]], "Here's what I need:\n1. **First Name:** [Your First Name]\n2. **Email:** [Your Email]");
  assert.deepEqual(replay.failures, []);
  assert.doesNotMatch(replay.out.text, /\[Your/);
  // The intended run: one fill_application call, then a summary.
  const good = await runInApp(ID, [[["fill_application", {}]]], "I filled the Conviva application from your résumé and saved answers and attached your résumé. Please review it in Chrome; I haven't submitted anything.");
  assert.deepEqual(good.failures, []);
  // Code finds the posting in the list even when Muse's last message was about
  // something else, so a model that only asks questions no longer matters (Dec 23).
  const none = await runInApp(ID, [], "Sure! What's your first name and email?");
  assert.deepEqual(none.failures, []);
  // Wording no rule matches still goes through the model, and is graded.
  const c = { ...byId(ID), user: "Conviva sounds good, let's get that one moving" };
  const viaModel = await runApp({ ...scripted([[["browser_open", { url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003" }]], [["browser_fields", {}]]], "x").llm, json: tailorsResume }, c);
  assert.deepEqual(gradeGolden(c, viaModel), []);
  const idle = await runApp({ ...scripted([], "Sure! What's your first name and email?").llm, json: tailorsResume }, c);
  assert.ok(gradeGolden(c, idle).some(f => /“First Name”/.test(f)));
});

test("isApplicationForm tells an application from a search box", async () => {
  const { isApplicationForm } = await import("../server/agent/workflows/apply/form.js");
  assert.equal(isApplicationForm({ fields: [{ label: "First Name" }, { label: "Email" }] }), true);
  assert.equal(isApplicationForm({ fields: [{ label: "Search jobs" }, { label: "Location" }] }), false);
});

test("slow form with a checkbox group (Motive, Dec 21): filled as on the page, and asked as a few questions", async () => {
  const ID = "golden-apply-slow-form-checkbox-group";
  const good = await runInApp(ID, [[["fill_application", {}]]], "I filled the Motive application from your résumé and saved answers and attached your résumé. I drafted the answer to “What about Motive makes it an appealing place to work?”: please check it in Chrome.\n\nTwo questions:\n1. What matters most to you at Motive? Pick any: Career Growth, Work-life Balance, Remote Work, Leadership, Compensation, Benefits, PTO, Career Stability, Culture, Company Outlook\n2. How did you hear about this opportunity?");
  assert.deepEqual(good.failures, []);
  assert.doesNotMatch(good.out.text, /\n\d+\. Career Growth\?/, "the app added no question per checkbox");
});
