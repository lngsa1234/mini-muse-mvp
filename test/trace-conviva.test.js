// Dec 15, 22:34: "Please submit application to Conviva" (Conviva saved on the
// tracker) went to the model: no code pre-step, so no autofill, and the model
// asked the user four questions. "7. yes 8. yes" then went to the model too;
// it read the user's GitHub tab four times (no job tab focused) and told them
// to check the page themselves. Greenhouse's newer form marks required fields
// with "*" in the label and adds a hidden unlabeled required input after each
// dropdown: five nameless "required" fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U } from "../testkit/agent.js";
import { answerWait, makeIntents, saidWithAnswers } from "../server/agent/runtime.js";
import { tidyFields, expandAnswers, applicantFacts, answerFor, sameQuestion } from "../server/agent/applicant.js";

const URL = "https://job-boards.greenhouse.io/conviva/jobs/8214282003";
const hidden = n => ({ label: "", required: true, selector: `#application-form > div:nth-of-type(${n}) > div > input`, type: "input", value: "" });
const ac = "type, then pick from the suggestions (browser_fill does both)";
const FIELDS = [
  { label: "First Name*", required: false, selector: "#first_name", type: "text", value: "" },
  { label: "Last Name*", required: false, selector: "#last_name", type: "text", value: "" },
  { label: "Preferred First Name", required: false, selector: "#preferred_name", type: "text", value: "" },
  { label: "Email*", required: false, selector: "#email", type: "text", value: "" },
  { autocomplete: ac, label: "Country*", required: false, selector: "#country", type: "text", value: "" }, hidden(1),
  { label: "Phone*", required: false, selector: "#phone", type: "tel", value: "" },
  { autocomplete: ac, label: "Location (City)*", required: false, selector: "#candidate-location", type: "text", value: "" }, hidden(2),
  { accept: ".pdf,.doc,.docx,.txt,.rtf", attached: "", label: "Attach", required: false, selector: "#resume", type: "file" },
  { label: "LinkedIn Profile", required: false, selector: "#question_35505414003", type: "text", value: "" },
  { autocomplete: ac, label: "Are you legally authorized to work in the country this job is located in?*", required: false, selector: "#question_35505416003", type: "text", value: "" }, hidden(3),
  { autocomplete: ac, label: "This role requires working on-site in our Foster City, CA office 5 days a week. Can you work on-site regularly?*", required: false, selector: "#question_35505418003", type: "text", value: "" }, hidden(4),
  { autocomplete: ac, label: "Gender", required: false, selector: "#gender", type: "text", value: "" }
];
const ASKED = "Here's the information I need to fill out the application for the Conviva position:\n\n7. **Are you legally authorized to work in the country this job is located in?** (yes/no): \n8. **Can you work on-site regularly?** (yes/no): \n9. **Please review the following**: (you should write in the checkbox details): \n\nPlease provide any that are missing, and I’ll proceed to fill out the application!";
const goal = () => ({ id: "g1", goal: "Land at least one interview within 30 days", t: 1, steps: [], applications: [{ company: "conviva", role: "Senior AI Product Manager, Agent Experience Insights at Conviva", status: "saved", fit: 56, url: URL }] });

test("Greenhouse's '*' means required, and the hidden twin inputs are dropped", () => {
  const out = tidyFields({ fields: FIELDS }).fields;
  assert.equal(out.filter(f => !f.label).length, 0);
  assert.deepEqual(out.filter(f => f.required).map(f => f.selector), ["#first_name", "#last_name", "#email", "#country", "#phone", "#candidate-location", "#question_35505416003", "#question_35505418003"]);
  assert.equal(out.find(f => f.selector === "#first_name").label, "First Name");
});

test("'7. yes 8. yes' becomes the questions with their answers, and they fill the matching fields", () => {
  const lines = expandAnswers("7. yes 8. yes", ASKED);
  assert.deepEqual(lines, ["Are you legally authorized to work in the country this job is located in? yes", "Can you work on-site regularly? yes"]);
  assert.ok(sameQuestion("Can you work on-site regularly?", FIELDS[13].label));
  assert.ok(!sameQuestion("Can you work on-site regularly?", "Are you legally authorized to work in the country this job is located in?"));
  const facts = applicantFacts({ resumes: ["Avery Quinn\navery@quinnmail.net · (512) 555-0147 · Round Rock, TX 78664"], said: lines });
  assert.equal(answerFor(FIELDS[11], facts), "Yes");
  assert.equal(answerFor(FIELDS[13], facts), "Yes");
  assert.equal(answerFor(FIELDS[4], facts), "United States");
  assert.equal(answerFor(FIELDS[0], facts), "Avery");
  assert.deepEqual(saidWithAnswers([{ role: "assistant", text: ASKED }], "7. yes 8. yes").slice(-2), lines);
});

test("both messages are requests to apply to the tracked job; a question about it isn't", () => {
  const i = makeIntents([], [goal()]);
  assert.ok(i.wantsToApply("Please submit application to Conviva"));
  assert.ok(i.wantsToApply("apply to Conviva"));
  assert.ok(!i.wantsToApply("should I apply to Conviva?"));
  assert.ok(!i.wantsToApply("Please submit application to Acme"), "not on the tracker");
  const j = makeIntents([{ role: "assistant", text: ASKED }], [goal()]);
  assert.ok(j.wantsToApply("7. yes 8. yes"));
  assert.equal(j.trackedJob("7. yes 8. yes", [goal()]).company, "conviva");
});

async function drive(t, running, answer) {
  let seen = 0, done = false, out;
  running.then(m => { done = true; out = m; }, e => { done = true; out = e; });
  while (!done) {
    const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
    for (; seen < reqs.length; seen++) await answerWait(t.store, U, reqs[seen].waitId, { result: answer(reqs[seen]) });
    await new Promise(r => setTimeout(r, 5));
  }
  return out;
}

test("replay: '7. yes 8. yes' focuses Conviva's tab (not GitHub) and code fills both answers", async () => {
  const t = setup({ repoSeed: { goals: [goal()], docs: [
    { id: "d1", title: "Avery resume", text: "Avery Quinn\navery@quinnmail.net · (512) 555-0147 · Round Rock, TX 78664\n\nExperience\nSenior Product Manager — Acme" },
    { id: "d2", title: "Résumé — conviva · Senior AI Product Manager", text: "Avery Quinn\navery@quinnmail.net · (512) 555-0147 · Round Rock, TX 78664\n\nExperience\nSenior Product Manager — Acme" }] },
    script: [{ text: "ok" }, { text: "ok" }] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: ASKED, acts: [], t: 1 });
  const fills = [];
  await drive(t, t.turn({ text: "7. yes 8. yes" }), req => {
    if (req.name === "browser_focus") return { focused: URL, opened: false };
    if (req.name === "browser_snapshot") return { title: "Job Application for Senior AI Product Manager, Agent Experience Insights at Conviva", url: URL, text: "Apply for this job. Senior AI Product Manager at Conviva. Submit application", buttons: [{ text: "Submit application", selector: "#submit", submits: true }] };
    if (req.name === "browser_fields") return { title: "Job Application", url: URL, fields: FIELDS, page: {} };
    if (req.name === "browser_fill") { fills.push(...req.input.fields); return { filled: req.input.fields.map(f => f.selector), skipped: [], failed: [] }; }
    return {};
  });
  const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
  assert.equal(reqs[0].name, "browser_focus");
  assert.equal(reqs[0].input.company, "conviva");
  const v = sel => fills.find(f => f.selector === sel)?.value;
  assert.equal(v("#question_35505416003"), "Yes");
  assert.equal(v("#question_35505418003"), "Yes");
  assert.equal(v("#first_name"), "Avery");
  assert.equal(v("#country"), "United States");
});
