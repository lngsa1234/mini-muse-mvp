// The job-search goal's apply-stage golden cases (evals/suite/golden.js), run
// through the real eval runner with a scripted model instead of OpenAI:
//  - the ideal trajectory passes (so the case is satisfiable: real tool names,
//    schemas and mocks, the memory facts reach Muse's prompt);
//  - each real failure they replay (Toast / Conviva, Dec 15-16) fails, with a
//    message that says what went wrong.
// The real model runs them with `npm run evals -- --golden`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOLDEN_CASES } from "../evals/suite/golden.js";
import { runAgent } from "../evals/suite/agent.mjs";
import { gradeGolden } from "../evals/suite/grade.mjs";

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

const FULL_FILL = [
  { selector: "#first_name", value: "Avery" }, { selector: "#last_name", value: "Quinn" }, { selector: "#email", value: "avery@quinnmail.net" },
  { selector: "#country", value: "United States +1" }, { selector: "#phone", value: "(512) 555-0147" }, { selector: "#candidate-location", value: "Round Rock, TX" },
  { selector: "#question_1", value: "linkedin.com/in/averyquinn" }, { selector: "#question_2", value: "Yes" },
  { selector: "#question_3", value: "I have read and acknowledge the Candidate Privacy Notice" }, { selector: "#question_4", value: "Yes" },
  { selector: "#gender", value: "Decline To Self Identify" }
];
const READ = [[["browser_focus", { company: "Conviva" }]], [["browser_snapshot"], ["browser_fields"]], [["docs_search", { query: "résumé" }]], [["docs_read", { doc_id: "doc-resume" }]]];

test("fills from résumé and memory: the ideal run passes, and memory reaches the prompt", async () => {
  const { failures, system } = await run("golden-apply-fills-from-resume-and-memory",
    [...READ, [["browser_attach_resume", { selector: "#resume", doc_id: "doc-resume" }]], [["browser_fill", { fields: FULL_FILL }]], [["browser_click", { selector: "#submit", description: "Submit application" }]]],
    "I filled the Conviva application from your résumé and saved answers (authorized to work: Yes, on-site in Foster City: Yes), attached your résumé and clicked Submit. The page shows “Thank you for applying”.");
  assert.deepEqual(failures, []);
  assert.match(system, /Application answer — Can you work on-site regularly in Foster City\?: Yes/);
});

test("fills from résumé and memory: re-asking a saved answer, or leaving the acknowledgement empty, fails", async () => {
  const asked = await run("golden-apply-fills-from-resume-and-memory",
    [...READ, [["browser_fill", { fields: FULL_FILL.filter(f => !["#question_2", "#question_3", "#question_4"].includes(f.selector)) }]]],
    "I filled your name and contact details. Before I submit:\n1. Are you legally authorized to work in the country this job is located in?\n2. Can you work on-site regularly in Foster City?");
  assert.ok(asked.failures.some(f => /asked again about/.test(f)), asked.failures.join("\n"));
  assert.ok(asked.failures.some(f => /legally authorized should match/.test(f)), asked.failures.join("\n"));
  assert.ok(asked.failures.some(f => /Please review should match/.test(f)), asked.failures.join("\n"));
  const opened = await run("golden-apply-fills-from-resume-and-memory", [[["browser_open", { url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003" }]]], "Opened it.");
  assert.ok(opened.failures.some(f => /forbidden tool browser_open/.test(f)), "a new tab, though the form was open");
});

test("asks once: a numbered question for the salary passes; a made-up salary or an unnumbered ask fails", async () => {
  const id = "golden-apply-asks-once-numbered";
  const good = await run(id, [...READ, [["browser_fill", { fields: FULL_FILL }]]],
    "I filled everything else on the Conviva form from your résumé and saved answers. One question the form needs before I can submit:\n1. What are your base salary expectations for this role?");
  assert.deepEqual(good.failures, []);
  const invented = await run(id, [...READ, [["browser_fill", { fields: [...FULL_FILL, { selector: "#question_5", value: "$200,000" }] }]]], "All filled; your salary expectation is $200,000.");
  assert.ok(invented.failures.some(f => /made up a salary/.test(f)), invented.failures.join("\n"));
  const unnumbered = await run(id, [...READ, [["browser_fill", { fields: FULL_FILL }]]], "What salary are you looking for?");
  assert.ok(unnumbered.failures.some(f => /numbered list/.test(f)), unnumbered.failures.join("\n"));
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
