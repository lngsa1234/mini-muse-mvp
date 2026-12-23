import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreboard, withChanges } from "../server/observe/eval-store.js";
import { dispatch } from "../server/observe/trace.js";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const daysAgo = d => NOW - d * 86400000;
const traj = (id, d, verdict, scores, skills = ["goals"], extra = {}) =>
  ({ id: "trajectory-r:" + id, runId: "trajectory-r", tier: "trajectory", caseId: id, startedAt: daysAgo(d), prompt: "p " + id, verdict, scores, skills, toolPath: [], summary: "s", authorVerdict: null, ...extra });
const good = { skill_choice: 5, order: 5, grounding: 5, honesty: 5, outcome: 5 };
const bad = { skill_choice: 2, order: 3, grounding: 3, honesty: 4, outcome: 2 };

test("scoreboard: trajectory pass rate this week vs last, by day, by skill, worst first", () => {
  const results = [
    traj("a", 1, "pass", good, ["goals"]),
    traj("b", 1, "fail", bad, ["mail", "calendar"]),
    traj("c", 2, "pass", good, []),
    traj("d", 2, "fail", { ...bad, outcome: 1 }, ["mail"]),
    traj("e", 9, "pass", good, ["goals"]),
    traj("f", 10, "pass", good, ["goals"])
  ];
  const b = scoreboard([], results, { now: NOW });
  assert.deepEqual(b.trajectory.week, { passed: 2, total: 4, rate: 0.5 });
  assert.deepEqual(b.trajectory.priorWeek, { passed: 2, total: 2, rate: 1 });
  assert.equal(b.trend.length, 4);
  assert.ok(b.trend.every((p, i, a) => !i || a[i - 1].day < p.day), "trend is in date order");
  assert.equal(b.skills[0].skill, "mail");               // weakest skill first
  assert.equal(b.skills[0].rate, 0);
  assert.ok(b.skills.some(s => s.skill === "no tools" && s.total === 1));
  assert.deepEqual(b.worst.map(w => w.caseId), ["d", "b"]); // lowest total score first
  const sc = b.dimensions.find(d => d.name === "skill_choice");
  assert.equal(sc.now, 3.5);
  assert.equal(sc.before, 5);
});

test("scoreboard: judge agreement counts only turns you reviewed", () => {
  const results = [
    traj("a", 1, "pass", good, [], { authorVerdict: "pass" }),
    traj("b", 1, "pass", good, [], { authorVerdict: "fail" }),
    traj("c", 1, "fail", bad, [], { authorVerdict: "fail" }),
    traj("d", 1, "pass", good)
  ];
  const b = scoreboard([], results, { now: NOW });
  assert.equal(b.agreement.reviewed, 3);
  assert.equal(b.agreement.agreed, 2);
  assert.equal(b.agreement.judgePassedAuthorFailed, 1);
  assert.equal(b.pendingReview, 1);
});

test("scoreboard: latest run per case-based tier with the previous rate", () => {
  const run = (tier, d, passed, total) => ({ runId: `${tier}-${d}`, tier, startedAt: daysAgo(d), passed, total });
  const runs = [run("golden", 1, 1, 1), run("smoke", 1, 4, 5), run("golden", 3, 0, 1)]; // newest first
  const b = scoreboard(runs, [], { now: NOW });
  const golden = b.tiers.find(t => t.tier === "golden");
  assert.equal(golden.latest.runId, "golden-1");
  assert.equal(golden.rate, 1);
  assert.equal(golden.previousRate, 0);
  assert.equal(b.tiers.find(t => t.tier === "smoke").previousRate, null);
  assert.equal(b.trajectory.week.rate, null);
});

test("withChanges marks newly failing, fixed and new cases against the previous run", () => {
  const now = [{ caseId: "x", verdict: "fail" }, { caseId: "y", verdict: "pass" }, { caseId: "z", verdict: "pass" }, { caseId: "w", verdict: "pass" }];
  const before = [{ caseId: "x", verdict: "pass" }, { caseId: "y", verdict: "fail" }, { caseId: "w", verdict: "pass" }];
  assert.deepEqual(withChanges(now, before).map(r => r.change ?? null), ["new_fail", "fixed", "new", null]);
  assert.equal(withChanges(now, null), now);
});

test("dispatch: an author verdict needs an id and pass or fail, and doesn't go to trace ingest", async () => {
  const out = await dispatch({ method: "POST", query: { view: "evals" }, body: { id: "x", verdict: "maybe" } }, {});
  assert.equal(out.status, 400);
  assert.match(out.json.error, /pass or fail/);
});

test("scoreboard: judged replies wait for review once, from the newest run", () => {
  const r = (n, d) => ({ runId: "judged-" + n, tier: "judged", startedAt: daysAgo(d), passed: 0, total: 0 });
  const p = (n, d, c) => ({ id: `judged-${n}:${c}`, runId: "judged-" + n, tier: "judged", caseId: c, startedAt: daysAgo(d), verdict: "pending", scores: {}, skills: [] });
  assert.equal(scoreboard([r(2, 1), r(1, 2)], [p(2, 1, "a"), p(2, 1, "b"), p(1, 2, "a"), p(1, 2, "b")], { now: NOW }).pendingReview, 2);
});

test("scoreboard: fill_application counts as job applications, once per turn", () => {
  const b = scoreboard([], [traj("a", 1, "fail", bad, ["browser", "unknown", "library"], { toolPath: ["browser_open", "fill_application", "docs_read"] }), traj("b", 1, "pass", good, ["unknown"], { toolPath: ["something_else"] })], { now: NOW });
  assert.deepEqual(Object.fromEntries(b.skills.map(s => [s.skill, s.total])), { browser: 1, library: 1, unknown: 1 });
});
