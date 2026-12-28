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
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { makeIntents } from "../server/agent/intent/route.js";
import { saidWithAnswers } from "../server/agent/intent/replies.js";
import { tidyFields, expandAnswers, sameQuestion, unanswered } from "../server/agent/forms/fields.js";
import { applicantFacts, answerFor } from "../server/agent/applicant/facts.js";
import { pickResume } from "../server/agent/applicant/resume.js";
import { withoutNotConnected } from "../server/agent/guardrails/claims.js";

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

// ---- 22:54 and 22:57 ----

test("a job with no tailored résumé gets the original, never another company's (Conviva got Toast's)", () => {
  const docs = [
    { id: "base", title: "Ling resume", t: 1 },
    { id: "toast", title: "Résumé — Toast · Senior Principal Product Manager - Vision AI Experiences", t: 3 },
    { id: "pp", title: "Résumé — ParallelPartners · Senior Technical Product Manager", t: 2 }];
  assert.equal(pickResume(docs, { company: "conviva" }).id, "base");
  assert.equal(pickResume(docs, null).id, "base");
  assert.equal(pickResume(docs, { company: "Toast" }).id, "toast");
});

test("a picked react-select dropdown counts as answered even when an old extension reads its input as empty", () => {
  // After the fill: Country and the two questions were picked (their hidden twins are gone); Location wasn't.
  const after = tidyFields({ fields: [
    { label: "First Name*", selector: "#first_name", type: "text", value: "Ling" },
    { autocomplete: ac, label: "Country*", selector: "#country", type: "text", value: "" },
    { autocomplete: ac, label: "Location (City)*", selector: "#candidate-location", type: "text", value: "" }, hidden(2),
    { autocomplete: ac, label: "Are you legally authorized to work in the country this job is located in?*", selector: "#q1", type: "text", value: "" },
    { autocomplete: ac, label: "Gender", selector: "#gender", type: "text", value: "" }] }).fields;
  const open = after.filter(f => f.required && unanswered(f)).map(f => f.selector);
  assert.deepEqual(open, ["#candidate-location"]);
  assert.ok(!after.find(f => f.selector === "#gender").chosen, "optional fields aren't guessed");
});

test("'I can't check your email right now' goes when Gmail worked", () => {
  assert.equal(withoutNotConnected("It looks like I can't check your email right now, but since you've mentioned that you've successfully submitted the application to Conviva, you're all set! \n\nIf you receive a confirmation email, let me know."), "If you receive a confirmation email, let me know.");
});

test("replay 22:57: 'I have submitted successfully please check' marks Conviva applied and checks Gmail with the company's query", async () => {
  const queries = [];
  const thanks = { from: "Conviva <no-reply@conviva.com>", subject: "Thank you for applying to Conviva", preview: "Hello Ling, Thank you for applying to the Senior AI Product Manager, Agent Experience Insights position with Conviva!", date: "2026-12-16T03:57:04Z" };
  let inbox = [];
  const google = async (path, body) => { if (path === "mail/search") { const q = body?.query || body?.q || JSON.stringify(body); queries.push(q); return { messages: /confirmation/i.test(q) ? [] : inbox }; } return {}; };
  const t = setup({ repoSeed: { goals: [goal()] }, google, script: [{ text: "MODEL: It looks like I can't check your email right now" }] });
  await t.store.patchState(U, { connectors: { mail: { on: true } } });
  // 22:54's message knew only the page's link, not the company.
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "Not ready to submit: Country; Location (City).", acts: [], applyingTo: { company: "", role: "", url: URL + "?jr_id=6b0488d64c822a415e671cc5" }, t: 1 });
  const msg = await t.turn({ text: "I have submitted successfully please check" });
  assert.doesNotMatch(msg.text, /MODEL|can't check/);
  assert.match(msg.text, /^Got it: your conviva .* application is marked applied\. No confirmation email yet/);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
  assert.ok(queries.some(q => /conviva/i.test(q)), JSON.stringify(queries));
  // The real 22:57 inbox: Conviva's "Thank you for applying" was there; the
  // model's query ("Conviva application confirmation") couldn't find it.
  inbox = [thanks];
  await t.store.saveMessage(U, { id: "m2", role: "assistant", text: "ok", acts: [], applyingTo: { company: "", role: "", url: URL }, t: 3 });
  const again = await t.turn({ text: "I have submitted successfully please check" });
  assert.match(again.text, /^Yes: conviva confirmed it — “Thank you for applying to Conviva”/);
  assert.match(t.repo.data.goals[0].applications[0].confirmation || "", /Thank you for applying to Conviva/);
});

test("replay 22:54: Conviva's link from Muse's last message still uses the tracked job (tailored résumé, not Toast's)", async () => {
  const cv = "Avery Quinn\navery@quinnmail.net · (512) 555-0147 · Round Rock, TX 78664\n\nExperience\nSenior Product Manager — Acme Robotics, 2019 - 2025\n- Led AI agent products.\n\nEducation\nMS Computer Science";
  const t = setup({ repoSeed: { goals: [goal()], docs: [{ id: "d1", title: "Avery resume", text: cv, t: 1 }, { id: "dt", title: "Résumé — Toast · Senior Principal PM", text: cv, t: 2 }] },
    services: { webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) }, script: [{ text: "ok" }, { text: "ok" }] });
  t.llm.json = async () => ({ resume: cv.replace("Led", "Led agent-insights"), changes: ["x"], gaps: [] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: `To proceed, check the application page yourself: [Conviva Job Posting](${URL}).`, acts: [], t: 1 });
  let attached = null;
  await drive(t, t.turn({ text: "submit application to Conviva" }), req => {
    if (req.name === "browser_open") return { opened: URL };
    if (req.name === "browser_focus") return { focused: URL, opened: false };
    if (req.name === "browser_snapshot") return { title: "Job Application for Senior AI Product Manager at Conviva", url: URL, text: "Apply for this job at Conviva", buttons: [] };
    if (req.name === "browser_fields") return { url: URL, fields: [{ accept: ".pdf", attached: attached || "", label: "Attach", selector: "#resume", type: "file" }], page: {} };
    if (req.name === "browser_upload") { attached = req.input.name; return { attached: req.input.name }; }
    return {};
  });
  const doc = t.repo.data.docs.find(d => /^Résumé — conviva/.test(d.title));
  assert.ok(doc, "tailored for Conviva: " + t.repo.data.docs.map(d => d.title).join(" | "));
  assert.ok(attached, "a résumé was attached");
  assert.doesNotMatch(String(attached), /toast/i);
});
