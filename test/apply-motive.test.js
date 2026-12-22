// Motive's application, Dec 21 (6:31pm): a fill that outran the page's wait,
// and a ten-box checkbox question. See golden-apply-slow-form-checkbox-group.
import { test } from "node:test";
import assert from "node:assert/strict";
import MOTIVE from "../evals/engine/simulated/motive-form.json" with { type: "json" };
import { requiredQuestions, checkboxGroup, groupAnswers, applicantFacts, answersToSave } from "../server/agent/applicant.js";
import { openQuestions, requiredEmpty } from "../server/agent/runtime.js";
import { fillWait } from "../public/js/features/browser/browser.js";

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

import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { gradeGolden } from "../evals/engine/score.mjs";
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
  const { boxesNamed, DELEGATE } = await import("../server/agent/applicant.js");
  assert.deepEqual(boxesNamed(MOTIVE, "Career Growth,Remote Work,Culture").map(b => b.label), ["Career Growth", "Remote Work", "Culture"]);
  for (const s of ["Please fill out for me", "you write it", "up to you", "draft one for me"]) assert.ok(DELEGATE.test(s), s);
  for (const s of ["LinkedIn", "No", "Bloomfield Hills, MI"]) assert.ok(!DELEGATE.test(s), s);
});

test("picksFromList: a short list of options Muse just listed", async () => {
  const { picksFromList } = await import("../server/agent/runtime.js");
  const asked = "1. **Pick any that apply:**\n   - Career Growth\n   - Remote Work\n   - Culture";
  assert.equal(picksFromList("Career growth, Remote work, Culture", asked), true);
  assert.equal(picksFromList("What is Culture?", asked), false);
  assert.equal(picksFromList("Tell me more about Motive", asked), false);
});

test("'Please apply the first 1' after a numbered shortlist picks that posting's link", async () => {
  const { nthPosting } = await import("../server/agent/runtime.js");
  const list = "Here are the best fits:\n1. [Sr PM at Motive](https://job-boards.greenhouse.io/gomotive/jobs/8953002002): strong fit\n2. [Senior PM at Rivian](https://careers.rivian.com/jobs/1): possible";
  assert.equal(nthPosting("Please apply the first 1", list), "https://job-boards.greenhouse.io/gomotive/jobs/8953002002");
  assert.equal(nthPosting("apply to #2", list), "https://careers.rivian.com/jobs/1");
  assert.equal(nthPosting("let's do the second one", list), "https://careers.rivian.com/jobs/1");
  assert.equal(nthPosting("should I apply to the first one?", list), null);
  assert.equal(nthPosting("apply to the first one", "No list here."), null);
});
