// Samsara, Dec 23: Location (City) hung, so the seven fields after it were never
// tried, were reported as "didn't keep", listed twice, and the zip was guessed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tailorsResume } from "../testkit/agent.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { openQuestions } from "../server/agent/workflows/apply/form.js";
import { typeAndPick } from "../server/agent/context/applicant.js";
import { acceptAnswers } from "../server/agent/workflows/apply/estimates.js";
import { waitingAnswer } from "../server/agent/intent/replies.js";
import { NEVER_GUESS } from "../server/agent/guardrails/never-guess.js";

const ZIP = "What is the zip code of your primary residence?";
const location = { label: "Location (City)", required: true, selector: "#candidate-location", type: "text", value: "", autocomplete: "type, then pick from the suggestions (browser_fill does both)" };
const zip = { label: ZIP, required: true, selector: "#zip", type: "text", value: "" };

test("a zip code is asked for, never drafted or estimated", () => {
  assert.deepEqual(openQuestions({ fields: [zip] }), []);
  assert.deepEqual(acceptAnswers({ answers: [{ n: 1, answer: "48302", basis: "resume" }] }, [zip]), []);
  for (const q of ["Postal Code", "Street address", "Home address"]) assert.match(q, NEVER_GUESS);
  for (const q of ["Email address", "How would you address a missed deadline?", "Current location"]) assert.doesNotMatch(q, NEVER_GUESS);
  const prev = { text: `1. ${ZIP}`, applyingTo: { progress: { step: "needs_answers", waiting: [ZIP] } } };
  assert.equal(waitingAnswer("48302", prev), "What is the zip code of your primary residence? 48302");
  assert.equal(waitingAnswer("apply to 3", prev), "");
});

test("only a box that looks suggestions up counts as type-and-pick", () => {
  assert.equal(typeAndPick(location), true);
  assert.equal(typeAndPick({ ...location, options: [{ label: "Yes" }] }), false);
  assert.equal(typeAndPick(zip), false);
});

test("a Location box that hangs is tried last, listed once with its answer, and everything else is filled", async () => {
  const base = GOLDEN_CASES.find(c => c.id === "golden-apply-estimates-what-it-can");
  const fields = base.app.form.fields.filter(f => !/location/i.test(f.label));
  const llm = { async chat() { return { text: "MODEL", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "MODEL" } }; }, json: tailorsResume };
  const out = await runApp(llm, { ...base, app: { ...base.app, hangs: ["#candidate-location"], form: { ...base.app.form, fields: [location, ...fields] } } });
  const empty = out.form.filter(f => f.required && f.type !== "file" && !f.value && !f.checked).map(f => f.label);
  assert.ok(empty.includes("Location (City)"));
  assert.ok(out.form.filter(f => /name|email|authorized/i.test(f.label)).every(f => f.value), JSON.stringify(out.form.map(f => [f.label, f.value])));
  assert.match(out.text, /couldn't fill these in, so please set them in Chrome:\*\*\n- Location \(City\): /);
  assert.equal(out.text.match(/Location \(City\)/g).length, 1, out.text);
  assert.doesNotMatch(out.text, /didn't keep/);
});
