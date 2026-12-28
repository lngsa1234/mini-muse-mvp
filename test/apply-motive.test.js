// Motive's application, Dec 21 (6:31pm): a fill that outran the page's wait,
// and a ten-box checkbox question. See golden-apply-slow-form-checkbox-group.
import { test } from "node:test";
import assert from "node:assert/strict";
import MOTIVE from "../evals/engine/simulated/motive-form.json" with { type: "json" };
import { requiredQuestions, checkboxGroup, groupAnswers } from "../server/agent/forms/fields.js";
import { applicantFacts } from "../server/agent/applicant/facts.js";
import { answersToSave } from "../server/agent/memory/saved-answers.js";
import { openQuestions, requiredEmpty } from "../server/agent/workflows/apply/form.js";
import { fillWait } from "../public/js/features/browser/browser.js";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { gradeGolden } from "../evals/engine/score.mjs";

test("a checkbox group is one question, answered once any box is ticked", () => {
  const boxes = MOTIVE.fields.filter(f => f.type === "checkbox");
  assert.equal(new Set(boxes.map(checkboxGroup)).size, 1);
  const qs = requiredQuestions(MOTIVE).filter(q => q.group);
  assert.equal(qs.length, 1);
  assert.match(qs[0].label, /^Pick any that apply: Career Growth, Work-life Balance, .*Company Outlook$/);
  const ticked = { ...MOTIVE, fields: MOTIVE.fields.map(f => f.label === "PTO" ? { ...f, checked: true } : f) };
  assert.equal(requiredQuestions(ticked).filter(q => q.group).length, 0);
  assert.ok(!requiredEmpty(MOTIVE).some(l => l === "Career Growth"));
});

test("the user's answer to the checkbox question ticks those boxes, and isn't saved to memory", () => {
  const q = requiredQuestions(MOTIVE).find(x => x.group).label + "?";
  const facts = applicantFacts({ said: [`${q} Career Growth, Remote Work`] });
  const ticks = groupAnswers(MOTIVE, facts);
  const labels = ticks.map(t => MOTIVE.fields.find(f => f.selector === t.selector).label);
  assert.deepEqual(labels, ["Career Growth", "Remote Work"]);
  assert.deepEqual(answersToSave([`${q} Career Growth, Remote Work`], []), []);
});

test("open questions are drafted, facts only the user knows are asked", () => {
  assert.deepEqual(openQuestions(MOTIVE), ["What about Motive makes it an appealing place to work?"]);
});

test("the page waits longer for a bigger fill, under the server's 45s", () => {
  assert.equal(fillWait(0), 12_000);
  assert.equal(fillWait(9), 34_500);
  assert.equal(fillWait(30), 40_000);
});

const reply = text => ({ async chat() { return { text, toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: text } }; } });
const draft = { answer: "Motive's AI dashcams and telematics are the kind of connected-vehicle platform I've built for years, and I'd like to bring that to fleets." };
const runCase = async (id, json) => { const c = GOLDEN_CASES.find(x => x.id === id); const out = await runApp({ ...reply("Done: I ticked your picks and drafted the Motive answer for you to review in Chrome."), json }, c); return { out, failures: gradeGolden(c, out) }; };

test("7:25pm replay: numbered answers tick the box, pick LinkedIn, and 'fill it out for me' is drafted, not typed", async () => {
  const { failures } = await runCase("golden-apply-numbered-answers-and-fill-for-me", async prompt => { assert.equal(typeof prompt, "string"); assert.match(prompt, /Question: What about Motive/); assert.match(prompt, /Avery Quinn/); return draft; });
  assert.deepEqual(failures, []);
  // With no draft from the model, the field stays empty rather than holding the request.
  const none = await runCase("golden-apply-numbered-answers-and-fill-for-me", async () => ({}));
  assert.equal(none.out.form.find(f => f.selector === "#question_39308424002").value, "");
});

test("7:26pm replay: an unnumbered pick under Muse's list ticks exactly those boxes", async () => {
  const { failures } = await runCase("golden-apply-picks-boxes-unnumbered", async () => draft);
  assert.deepEqual(failures, []);
});

test("browser_fill turns a group answer into ticks, and never types 'fill it out for me'", async () => {
  const { boxesNamed, DELEGATE } = await import("../server/agent/forms/fields.js");
  assert.deepEqual(boxesNamed(MOTIVE, "Career Growth,Remote Work,Culture").map(b => b.label), ["Career Growth", "Remote Work", "Culture"]);
  for (const s of ["Please fill out for me", "you write it", "up to you", "draft one for me"]) assert.ok(DELEGATE.test(s), s);
  for (const s of ["LinkedIn", "No", "Bloomfield Hills, MI"]) assert.ok(!DELEGATE.test(s), s);
});

test("picksFromList: a short list of options Muse just listed", async () => {
  const { picksFromList } = await import("../server/agent/intent/replies.js");
  const asked = "1. **Pick any that apply:**\n   - Career Growth\n   - Remote Work\n   - Culture";
  assert.equal(picksFromList("Career growth, Remote work, Culture", asked), true);
  assert.equal(picksFromList("What is Culture?", asked), false);
  assert.equal(picksFromList("Tell me more about Motive", asked), false);
});

test("'Please apply the first 1' after a numbered shortlist picks that posting's link", async () => {
  const { nthPosting } = await import("../server/agent/intent/replies.js");
  const list = "Here are the best fits:\n1. [Sr PM at Motive](https://job-boards.greenhouse.io/gomotive/jobs/8953002002): strong fit\n2. [Senior PM at Rivian](https://careers.rivian.com/jobs/1): possible";
  assert.equal(nthPosting("Please apply the first 1", list), "https://job-boards.greenhouse.io/gomotive/jobs/8953002002");
  assert.equal(nthPosting("apply to #2", list), "https://careers.rivian.com/jobs/1");
  assert.equal(nthPosting("let's do the second one", list), "https://careers.rivian.com/jobs/1");
  assert.equal(nthPosting("should I apply to the first one?", list), null);
  assert.equal(nthPosting("apply to the first one", "No list here."), null);
});

// Dec 22: these five are settled in code, so they pass whatever the model says.
for (const id of ["golden-most-recent-emails-finds-company-email", "golden-submit-remembers-earlier-picks", "golden-submit-unclear-page-email-confirms", "golden-submit-unclear-page-old-email-is-no-proof", "golden-double-check-finds-company-email"])
  test(`Dec 22 replay: ${id}`, async () => assert.deepEqual((await runCase(id, async () => ({}))).failures, []));

test("Dec 22 replay: the model's vague Gmail search still turns up Motive's email", async () => {
  // The same chat, in words no rule matches, so the model does the search.
  const c = { ...GOLDEN_CASES.find(x => x.id === "golden-most-recent-emails-finds-company-email"), user: "hmm that seems off, the message from them is there" };
  let step = 0, saw = "";
  const llm = { async json() { return {}; }, async chat(body) {
    if (step++ === 0) return { text: "", toolUses: [{ id: "a", name: "mail_search", input: { query: "application confirmation" } }], stopReason: "tool_calls", assistantMessage: { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "mail_search", arguments: "{}" } }] } };
    saw = body.messages.at(-1).content; const text = /Motive/.test(saw) ? "Yes: “Thank you for applying to Motive” arrived today." : "I still couldn't find it.";
    return { text, toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: text } };
  } };
  assert.deepEqual(gradeGolden(c, await runApp(llm, c)), []);
  assert.match(saw, /40% off/, "the shop mail is there too, as in her inbox");
});

test("the simulated Gmail searches the way Gmail does", async () => {
  const { searchMail } = await import("../evals/engine/simulated/gmail.js");
  const mail = [{ id: "old", from: "a@gomotive.com", subject: "Thank you for applying", preview: "", date: "2026-11-01" }, { id: "new", from: "a@gomotive.com", subject: "Thank you for applying", preview: "", date: "2026-11-20" }, { id: "shop", from: "shop", subject: "confirmation", preview: "application", date: "2026-11-21" }];
  assert.deepEqual(searchMail(mail, "application confirmation").map(m => m.id), ["shop"]);
  assert.deepEqual(searchMail(mail, 'newer_than:14d ("motive" OR "gomotive")').map(m => m.id), ["new", "old"]);
  assert.equal(searchMail(mail, "").length, 3);
});

test("marking an application with no job goal saves it in the log, and never sends the model off to create one", async () => {
  const { setup, call, toolReply, U } = await import("../testkit/agent.js");
  const t = setup({ script: [{ tools: [call("track_application", { goal_id: "", company: "Motive", role: "Sr PM", status: "applied" })] }, { text: "Saved." }] });
  await t.turn({ text: "save the Motive application, I applied yesterday" });
  assert.doesNotMatch(toolReply(t.llm), /create one/);
  const { jobs } = await t.store.getState(U);
  assert.deepEqual(jobs.map(a => [a.company, a.status]), [["Motive", "applied"]]);
  assert.equal((await t.repo.listGoals()).length, 0);
});

test("the tracker tool is offered only when there's something to track on, or the user asks", async () => {
  const { setup } = await import("../testkit/agent.js");
  const offered = async (text, repoSeed = {}) => { const t = setup({ repoSeed, script: [{ text: "ok" }] }); await t.turn({ text }); return t.llm.seen[0].tools.some(x => x.function.name === "track_application"); };
  assert.equal(await offered("are you sure these are my most recent emails"), false);
  assert.equal(await offered("save the Motive job"), true);
  assert.equal(await offered("Create a goal: land 3 interviews in 30 days"), true);
  assert.equal(await offered("are you sure these are my most recent emails", { goals: [{ id: "g1", goal: "Land 3 interviews", t: 1, steps: [], applications: [] }] }), true);
});

test("the grader accepts 'submitted' about an application that already went out, and only then", () => {
  const run = { text: "Your application was successfully submitted.", calls: [], form: [], submitted: false };
  assert.deepEqual(gradeGolden({ expect: { form: { submitted: false, alreadySent: true } } }, run), []);
  assert.match(gradeGolden({ expect: { form: { submitted: false } } }, run)[0], /nothing was submitted/);
});
