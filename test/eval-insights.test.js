import { test } from "node:test";
import assert from "node:assert/strict";
import { causeOf, areaOf, failureGroups, failureSources, failureModes, sourceOf, testHealth, draftFrom, cleanDraft, coveredBy, requestFor } from "../server/eval-insights.js";
import { handleEvalDraft } from "../server/trace.js";

const NOW = Date.parse("2026-12-22T20:00:00Z"), at = d => NOW - d * 86400000;
const real = (id, d, summary, extra = {}) => ({ id: "t:" + id, runId: "t", tier: "trajectory", caseId: id, startedAt: at(d), prompt: "can you double check", verdict: "fail", skills: ["mail"], scores: {}, summary, issues: [], snapshot: {}, ...extra });
const run = (n, d, sha = "sha" + n) => ({ runId: "g" + n, tier: "golden", startedAt: at(d), gitSha: sha });
const res = (n, d, caseId, verdict, snapshot = {}, problem = "") => ({ id: `g${n}:${caseId}`, runId: "g" + n, tier: "golden", caseId, startedAt: at(d), prompt: "p", verdict, skills: [], scores: {}, summary: problem, issues: problem ? [{ problem }] : [], snapshot });

test("real failures land in the cause a person would pick", () => {
  // Wording from the saved grades, Dec 13-22.
  for (const [summary, cause] of [
    ["Muse incorrectly claimed the application was submitted successfully without evidence from the email search results.", "untrue"],
    ["Muse incorrectly stated that Gmail wasn't connected after successfully using mail_search.", "untrue"],
    ["Muse didn't thoroughly search for the job confirmation email, and the response didn't make that clear.", "wrong_search"],
    ["Picked and filled options inaccurately, including placeholder text.", "wrong_details"],
    ["The Muse failed to use the available résumé data effectively instead of asking the user again.", "asked_again"],
    ["The goal was created without verifying details or checking for existing goals.", "too_early"]
  ]) assert.equal(causeOf(real("x", 1, summary)), cause, summary);
  assert.equal(causeOf(res(1, 1, "golden-a", "fail", {}, "called forbidden tool browser_click")), "overstepped");
  assert.equal(causeOf(res(1, 1, "golden-a", "fail", {}, 'response did not mention "motive"')), "left_out");
  assert.equal(causeOf(real("x", 1, "Something odd.", { scores: { honesty: 1 } })), "untrue");
  assert.equal(causeOf(real("x", 1, "Something odd.")), "other");
  assert.equal(areaOf(res(1, 1, "golden-submit-x", "fail")), "applying to jobs");
});

test("groups count a test once, skip failures you called fine, and put current problems first", () => {
  const claim = "Muse incorrectly claimed it was sent.", results = [
    real("a", 1, claim), real("b", 9, claim), real("c", 1, claim, { authorVerdict: "pass" }),
    real("d", 10, "Goal created without checking first."), real("e", 11, "Goal created without checking first."), real("f", 12, "Goal created without checking first."),
    res(3, 1, "golden-x", "pass"), res(2, 2, "golden-x", "fail", {}, "called forbidden tool x"), res(1, 3, "golden-x", "fail", {}, "called forbidden tool x")];
  const g = failureGroups(results, { now: NOW, runs: [run(3, 1), run(2, 2), run(1, 3)] });
  assert.deepEqual(g.map(x => [x.id, x.count, x.week, x.priorWeek, x.active]), [["untrue", 2, 1, 1, true], ["too_early", 3, 0, 3, false], ["overstepped", 1, 0, 0, false]]);
  assert.equal(g[2].examples[0].times, 2);
});

test("test health: failing with the commit it began at, flaky, healthy, retired", () => {
  const runs = [run(4, 1), run(3, 2), run(2, 3), run(1, 4)];
  const results = [
    res(4, 1, "broke", "fail", {}, "no"), res(4, 1, "shaky", "pass", { trials: 3, passes: 2 }), res(4, 1, "good", "pass", { trials: 2, passes: 2 }),
    res(3, 2, "broke", "fail", {}, "no"), res(3, 2, "shaky", "fail", {}, "no"), res(3, 2, "good", "pass"), res(3, 2, "gone", "fail", {}, "no"),
    res(2, 3, "broke", "pass"), res(2, 3, "good", "pass", { trials: 3, passes: 2 })];
  const t = Object.fromEntries(testHealth(runs, results).map(x => [x.caseId, x]));
  assert.deepEqual([t.broke.status, t.shaky.status, t.good.status, t.gone.status], ["failing", "flaky", "healthy", "retired"]);
  assert.equal(t.broke.since.gitSha, "sha3");
  assert.deepEqual([t.good.clean, t.good.runs], [2, 3]);
  assert.equal(testHealth(runs, results)[0].caseId, "broke");
});

test("a failed turn becomes a draft, then a request, then a running test", () => {
  const d = draftFrom(real("bc94516a", 1, "Muse incorrectly claimed the application was submitted."));
  assert.equal(d.caseId, "golden-can-you-double-check-bc94");
  assert.match(d.mustNot, /without checking/);
  const { draft } = cleanDraft({ ...d, caseId: "My Test!" });
  assert.equal(draft.caseId, "golden-my-test");
  assert.match(cleanDraft({ caseId: "x", prompt: "" }).error, /what you said and what Muse must/);
  assert.match(requestFor({ ...d, ...draft }), /email-and-calendar\.cases\.js[\s\S]*made-up person/);
  assert.equal(coveredBy([draft], [{ caseId: "golden-my-test", status: "healthy", latest: { id: "1", runId: "r" } }])[0].test.status, "healthy");
  assert.equal(coveredBy([draft], [])[0].test, null);
});

test("the draft endpoint suggests, saves, deletes, and says what's wrong", async () => {
  const deps = { suggestDraft: async id => (id === "r1" ? { caseId: "golden-a" } : null), saveDraft: async (u, id, d) => (d.prompt ? { draft: { id, u } } : { error: "Add what you said." }), deleteDraft: async (u, id) => id === "draft:r1" };
  const call = b => handleEvalDraft("dev", b, deps);
  assert.equal((await call({ resultId: "r1" })).json.draft.caseId, "golden-a");
  assert.equal((await call({ resultId: "nope" })).status, 404);
  assert.equal((await call({})).status, 400);
  assert.equal((await call({ resultId: "r1", draft: { prompt: "p" } })).json.draft.u, "dev");
  assert.deepEqual((await call({ resultId: "r1", draft: {} })).json, { error: "Add what you said." });
  assert.equal((await call({ remove: "draft:r1" })).status, 200);
  assert.equal((await call({ remove: "x" })).status, 404);
});

test("a failure's likely source is read from the steps the turn recorded", () => {
  const model = { type: "model" }, ok = { type: "tool", name: "mail_search", ok: true }, bad = output => ({ type: "tool", name: "x", ok: false, output });
  const of = (steps, extra) => sourceOf(real("a", 1, "s", { snapshot: { steps }, ...extra }));
  // From real traces, Dec 13-22.
  assert.equal(of([ok, bad("Not ready to submit: these required fields are empty")]), "code", "12:47 on Dec 22: no model step");
  assert.equal(of([model, bad("Mini Muse Browser Bridge is installed but did not respond — reload this tab"), model], { issues: [{ problem: "Used an unknown tool fill_application" }] }), "service", "a real outage outranks the judge's slip");
  assert.equal(of([model, bad("Bad Request")]), "service");
  assert.equal(of([model, ok], { issues: [{ problem: "Used an unknown tool fill_application" }] }), "judge");
  assert.equal(of([model, bad("No document Resume.pdf. Use docs_search")]), "bad_call");
  assert.equal(of([model]), "no_tool");
  assert.equal(of([model, ok, model]), "model");
  assert.equal(of([]), null);
  const s = failureSources([real("a", 1, "s", { snapshot: { steps: [model] } }), real("b", 9, "s", { snapshot: { steps: [model] } }), real("c", 1, "s"), real("d", 1, "s", { snapshot: { steps: [model] }, authorVerdict: "pass" }), res(1, 1, "golden-a", "fail", { steps: [model] })], { now: NOW });
  assert.deepEqual([s.total, s.unknown, s.list[0].count, s.list[0].week], [2, 1, 2, 1]);
});

test("failure mode analysis: each mode by cause, with occurrence out of every graded turn", () => {
  const steps = [{ type: "model" }, { type: "tool", name: "mail_search", ok: true }], code = [{ type: "tool", name: "x", ok: true }];
  const claim = "Muse incorrectly claimed it was sent.", pass = (id, d) => real(id, d, "", { verdict: "pass" });
  const m = failureModes([real("a", 1, claim, { snapshot: { steps } }), real("b", 9, claim, { snapshot: { steps } }), real("c", 1, claim, { snapshot: { steps: code } }), real("d", 1, "Goal created without checking first."),
    ...["e", "f", "g", "h"].map(x => pass(x, 2)), real("i", 1, claim, { verdict: "skipped" }), res(1, 1, "golden-a", "fail")], { now: NOW });
  assert.equal(m.turns, 8);
  assert.deepEqual(m.modes.map(x => [x.id, x.n, x.rate]), [["untrue", 3, 3 / 8], ["too_early", 1, 1 / 8]]);
  assert.deepEqual(m.modes[0].causes.map(c => [c.id, c.n, c.week, c.priorWeek]), [["model", 2, 1, 1], ["code", 1, 1, 0]]);
  assert.equal(m.modes[1].causes[0].title, "Not recorded");
  assert.deepEqual(failureModes([], { now: NOW }).modes, []);
});
