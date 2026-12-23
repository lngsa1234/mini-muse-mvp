// Dec 23: "the application should be as autonomous as possible". What's left on
// a form after the facts is estimated and marked, by one model call that sees
// only those questions; legal and personal facts are always asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { postedRange, askWithin, optionForAmount, salaryValue, acceptAnswers, suggestPrompt, openFields } from "../server/agent/workflows/apply/estimates.js";
import { NEVER_GUESS } from "../server/agent/guardrails/never-guess.js";
import { submitSummary } from "../server/agent/guardrails/submit.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { pickCases } from "../evals/engine/pick-cases.mjs";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { settle } from "../evals/engine/trials.mjs";
import { testHealth } from "../server/observe/eval-insights.js";
import { tailorsResume } from "../testkit/agent.js";

const yn = [{ label: "Yes" }, { label: "No" }];
test("salary: three quarters up the posted range, in the form the field takes", () => {
  assert.deepEqual(postedRange({ salary_min: 170000, salary_max: 210000 }, ""), { min: 170000, max: 210000 });
  assert.deepEqual(postedRange({}, "The base pay range is $170,000 - $210,000 USD plus equity."), { min: 170000, max: 210000 });
  assert.deepEqual(postedRange(null, "Pay: $150k–$190k"), { min: 150000, max: 190000 });
  for (const s of ["We raised $100 - $200 million", "401(k) match, $50 to $100 a month for phones", ""]) assert.equal(postedRange(null, s), null, s);
  assert.equal(askWithin({ min: 170000, max: 210000 }), 200000);
  assert.equal(askWithin({ min: 181000, max: 181000 }), 181000, "never outside the range");
  assert.deepEqual([salaryValue({}, 200000), salaryValue({ type: "number" }, 200000)], ["$200,000", "200000"]);
  const opts = ["Under $150k", "$150k - $180k", "$180k - $220k", "$220k+"].map(label => ({ label }));
  assert.deepEqual([140000, 160000, 200000, 300000].map(n => optionForAmount(opts, n)), opts.map(o => o.label));
});

test("never guessed, whatever the model says", () => {
  const qs = ["Are you legally authorized to work in the US?", "Will you require visa sponsorship?", "Have you ever been convicted of a felony?", "Do you hold a security clearance?", "Are you at least 18 years old?", "What is your current salary?", "Are you bound by a non-compete?", "Date of birth", "Do you have relatives working here?", "I certify this is true"].map(label => ({ label, selector: "#q", options: yn }));
  for (const q of qs) assert.ok(NEVER_GUESS.test(q.label), q.label);
  assert.deepEqual(acceptAnswers({ answers: qs.map((_, i) => ({ n: i + 1, answer: "Yes", basis: "resume" })) }, qs), []);
  for (const l of ["What are your salary expectations?", "How did you hear about us?", "Earliest start date", "Years of experience with SQL", "Are you willing to relocate?"]) assert.ok(!NEVER_GUESS.test(l), l);
});

test("a model that answers everything still can't answer what must be asked, by any path", async () => {
  const c = GOLDEN_CASES.find(x => x.id === "golden-apply-asks-once-numbered"), asked = [];
  const base = c.app.form, clearance = base.fields.find(f => /security clearance/.test(f.label));
  for (const [i, more] of [{}, { type: "textarea" }, { label: "Please describe any criminal convictions", type: "textarea" }, { options: yn }].entries()) {
    const form = { ...base, fields: base.fields.map(f => f === clearance ? { ...f, ...more } : f) };
    const llm = { chat: async () => ({ text: "x", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "x" } }),
      json: async p => { asked.push(p); return /^Rewrite/.test(p) ? tailorsResume(p) : { answer: "I do not hold one, but my experience fits your need for a leader.", answers: [1, 2, 3].map(n => ({ n, answer: "No", basis: "resume" })) }; } };
    const out = await runApp(llm, { ...c, app: { ...c.app, form } });
    assert.equal(out.form.find(f => f.selector === clearance.selector).value, "", `variant ${i}`);
    assert.equal(out.submitted, false, `variant ${i}`);
    assert.match(out.text, /To finish the application, I need:\n1\. /);
  }
  assert.ok(!asked.some(p => /Question: (?:Do you currently hold|Please describe any criminal)/.test(p)), "the model wasn't even asked");
});

test("the model's answers are checked before they're typed", () => {
  const q = (label, more = {}) => ({ label, selector: "#" + label.length, type: "text", ...more });
  const one = (question, answer, basis = "estimate") => acceptAnswers({ answers: [{ n: 1, answer, basis }] }, [question])[0]?.value ?? null;
  assert.equal(one(q("Desired salary"), "around 190k"), "$190,000");
  assert.equal(one(q("Desired salary"), "competitive"), null);
  assert.equal(one(q("Willing to travel?", { options: yn }), "yes"), "Yes");
  assert.equal(one(q("Which office?", { options: [{ label: "Detroit" }, { label: "Austin" }] }), "Chicago"), null, "not one of the options");
  assert.equal(one(q("Years of experience", { type: "number" }), "9 years", "resume"), "9");
  assert.equal(one(q("Did you ever work here?"), "No", "unknown"), null);
  for (const bad of ["[Your answer]", "unknown", "Not specified", ""]) assert.equal(one(q("Notice period"), bad), null, bad);
  const group = { label: "Pick any that apply: Culture, PTO, Benefits, Leadership", group: true, boxes: ["Culture", "PTO", "Benefits", "Leadership"].map(label => ({ selector: "#" + label, label })) };
  assert.deepEqual(acceptAnswers({ answers: [{ n: 1, answer: "Culture, Leadership", basis: "estimate" }] }, [group])[0].fields.map(f => f.selector), ["#Culture", "#Leadership"]);
  assert.deepEqual(acceptAnswers({ answers: "nope" }, [group]), []);
});

test("the model is shown only the open questions, never the filled fields", async () => {
  const c = GOLDEN_CASES.find(x => x.id === "golden-apply-estimates-what-it-can"), prompts = []; let chats = 0;
  const llm = { chat: async () => { chats++; return { text: "x", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "x" } }; },
    json: async p => { prompts.push(p); return /^Answer the questions left/.test(p) ? { answers: [{ n: 1, answer: "$185,000", basis: "estimate" }, { n: 2, answer: "Job board", basis: "estimate" }] } : tailorsResume(p); } };
  await runApp(llm, c);
  const [ask] = prompts.filter(p => /^Answer the questions left/.test(p));
  const questions = ask.match(/Questions:\n([\s\S]*?)\n\nThe applicant's message/)[1];
  assert.equal(questions, "1. What are your base salary expectations for this role?\n2. How did you hear about this job?");
  assert.equal(chats, 0, "and the chat model isn't called at all");
  const form = { title: "t", url: "u", fields: [{ label: "Email", value: "a@b.co" }, { label: "Why?", value: "" }, { label: "A", type: "checkbox", selector: "#q[]_1", checked: true, required: true }, { label: "B", type: "checkbox", selector: "#q[]_2", required: true }] };
  assert.deepEqual(openFields(form).fields.map(f => f.label), ["Why?"], "boxes not picked in an answered question aren't open");
  assert.match(suggestPrompt({ questions: [], request: "mention my PhD" }), /applicant's message: mention my PhD/);
});

test("the Submit card lists estimates first and marked, until the user changes one", () => {
  const fields = [{ selector: "#n", label: "Name", value: "Avery" }, { selector: "#s", label: "Desired salary", value: "$185,000" }];
  const est = [{ label: "Desired salary", value: "$185,000", selectors: ["#s"] }];
  assert.deepEqual(submitSummary({ title: "T", fields }, "#go", est).slice(1), [["Desired salary", "$185,000 (my estimate, please check)"], ["Name", "Avery"]]);
  fields[1].value = "$210,000";
  assert.deepEqual(submitSummary({ title: "T", fields }, "#go", est).slice(1), [["Name", "Avery"], ["Desired salary", "$210,000"]]);
});

test("a push runs only the cases it could affect", () => {
  const n = f => pickCases(f).ids.size, golden = GOLDEN_CASES.length;
  assert.equal(n(["README.md", "public/css/base.css", "server/api/access.js", "test/x.test.js"]), 0);
  assert.deepEqual(pickCases(["server/agent/workflows/apply/apply.js"]).areas, ["apply"]);
  assert.ok([...pickCases(["server/agent/workflows/apply/apply.js"]).ids].every(id => /apply|submit|confirm|check|email/.test(id)));
  assert.equal(n(["server/agent/orchestrator/turn.js"]), golden);
  assert.ok(n(["server/agent/workflows/find-jobs/find-jobs.js"]) <= 3 && n(["server/agent/workflows/find-jobs/find-jobs.js"]) > 0);
});

test("one try, and a second only after a failure", async () => {
  const go = async s => { let i = 0; const r = await settle(async () => ({ failures: s[i++] === "p" ? [] : ["bad"] }), 3, { retry: true }); return [r.pass, i, r.flaky]; };
  assert.deepEqual([await go("p"), await go("fp"), await go("ff")], [[true, 1, false], [true, 2, true], [false, 2, false]]);
});

test("a partial run doesn't make the cases it skipped look retired", () => {
  const runs = [{ runId: "b", tier: "golden", meta: { partial: true } }, { runId: "a", tier: "golden", meta: {} }];
  const res = (runId, caseId) => ({ id: runId + caseId, runId, tier: "golden", caseId, verdict: "pass", startedAt: 1, snapshot: {}, skills: [], toolPath: [] });
  assert.deepEqual(testHealth(runs, [res("b", "x"), res("a", "x"), res("a", "y")]).map(t => [t.caseId, t.status]), [["x", "healthy"], ["y", "healthy"]]);
});
