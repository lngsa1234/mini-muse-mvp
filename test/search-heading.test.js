// Evals, Dec 22: for someone moving to applied AI the model searched only
// "connected vehicle", twice under different titles, so the check for a single
// theme didn't see that a direction was missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sharpen, missesHeading, headingOf, planThemes, themesPrompt } from "../server/agent/workflows/find-jobs/themes.js";

const past = (title = "Senior Product Manager", domains = ["connected vehicle", "IoT platforms"]) => ({ titles: [title], domains });
const AI = ["Building AI agents (Mini Muse) and leading an agent engineering learning circle", "Interested in applied AI, agent platforms, evals and MCP"];
const GOAL = "please create a goal: Land at least one interview within 30 days";

test("two themes with the same domains are one", () => {
  const { themes } = sharpen([past(), past("Product Manager")]);
  assert.deepEqual(themes, [{ titles: ["Senior Product Manager", "Product Manager"], domains: ["connected vehicle", "IoT platforms"] }]);
});

test("themes that skip where the user is heading are noticed, however many there are", () => {
  const two = [past(), past("Senior Product Manager", ["fleet telematics"])];
  assert.equal(missesHeading(two, GOAL, AI), true);
  assert.equal(missesHeading(two, GOAL, ["Moving toward roles as an AI product manager, AI engineer, or FDE."]), true);
  assert.equal(missesHeading([...two, past("Senior Product Manager", ["agent platform"])], GOAL, AI), false);
  assert.equal(missesHeading([past("AI Product Manager", ["fleet telematics"])], GOAL, AI), false, "the title says it");
  assert.equal(missesHeading(two, "find me connected vehicle jobs", AI), false, "the user chose");
  assert.equal(missesHeading(two, GOAL, ["Targeting senior product roles in connected vehicle and IoT"]), false);
  assert.equal(missesHeading(two, GOAL, ["Interested in climate tech"]), true);
});

test("facts that aren't a direction don't count", () => {
  for (const f of ["Moving toward landing at least one interview within 30 days.", "User prefers career growth in their job.", "User has a green card.", "Application answer — Why are you interested in AI?: Because"])
    assert.equal(headingOf([f]).size, 0, f);
  assert.equal(missesHeading([past()], GOAL, []), false);
});

test("the added theme goes where the user is heading, beside at most two of the model's own", async () => {
  const plan = { themes: [past("Senior Product Manager", ["fleet dashcams"]), past("Senior Product Manager", ["edge devices"]), past("Senior Product Manager", ["agent platform", "LLM evaluation"])] };
  const own = [past(), past("Senior Product Manager", ["telematics"]), past("Senior Product Manager", ["smart home"])];
  const { themes, planned } = await planThemes({ request: GOAL, themes: own, resume: "CV", memory: AI }, async () => plan, { keep: true });
  assert.equal(planned, true);
  assert.deepEqual(themes.map(t => t.domains[0]), ["connected vehicle", "telematics", "agent platform"]);
  assert.match(themesPrompt({ request: GOAL, memory: AI }), /at least one theme must go there/);
});
