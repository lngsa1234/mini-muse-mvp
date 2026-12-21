// Motive's application, Dec 21 (6:31pm): a fill that outran the page's wait,
// and a ten-box checkbox question. See golden-apply-slow-form-checkbox-group.
import { test } from "node:test";
import assert from "node:assert/strict";
import MOTIVE from "../evals/suite/forms/motive.json" with { type: "json" };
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
