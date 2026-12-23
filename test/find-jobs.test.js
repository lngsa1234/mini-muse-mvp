import { test } from "node:test";
import assert from "node:assert/strict";
import { findJobs, normThemes, prefilter, themeKeywords, adjacentTitles } from "../server/agent/workflows/find-jobs/find-jobs.js";
import { jobMarketMocks } from "../evals/engine/simulated/job-market.mjs";
import { sameGoals, oldPlan, planContext } from "../server/agent/workflows/plan-goal/plan.js";

const AI = { titles: ["Senior Product Manager"], domains: ["applied AI", "agent platform"] };
const AUTO = { titles: ["Senior Product Manager"], domains: ["connected vehicle"] };
const NOW = Date.parse("2026-12-13T16:00:00Z");
const fit = (verdict, overall, facts = {}) => ({ overall, verdict, dealbreakers: [], facts: { closed: false, ...facts }, summary: "" });

test("themes need titles and domains: a bare title is refused", () => {
  assert.deepEqual(normThemes([AI]).problems, []);
  assert.match(normThemes([{ titles: ["Product Manager"], domains: [] }]).problems.join(), /a bare title finds jobs in any field/);
  assert.match(normThemes([]).problems.join(), /Give 1-3 themes/);
  assert.equal(themeKeywords(AI), "Senior Product Manager applied AI, Senior Product Manager agent platform");
  assert.deepEqual(adjacentTitles(["Senior Product Manager"]), ["Principal Product Manager", "Product Lead"]);
});

test("prefilter keeps product roles that touch a theme, best first, and skips the rest", () => {
  const posts = [
    { company: "oura", title: "Senior Product Manager, Movement & Physical Health", url: "u1", snippet: "health" },
    { company: "engine", title: "Senior Product Manager, Applied AI", url: "u2", snippet: "agents, LLM evals" },
    { company: "x", title: "Software Engineer, AI Platform", url: "u3", snippet: "agent platform" },
    { company: "chainguard", title: "Senior Product Manager", url: "u4", snippet: "agent tools, MCP, AI CI/CD" },
    { company: "engine", title: "Senior Product Manager, Applied AI", url: "u2", snippet: "dup" },
    { company: "acuity", title: "Platform Product Manager", url: "u5", snippet: "agent capabilities" },
    { company: "y", title: "Product Lead, AI", url: "u6", snippet: "" }
  ];
  const { keep, offTheme, dropped } = prefilter(posts, [AI]);
  assert.deepEqual(keep.map(p => p.url), ["u2", "u5", "u6", "u4"]);
  assert.equal(offTheme, 1);
  assert.equal(dropped, 2, "the engineer role and the duplicate");
});

test("findJobs searches every theme and scores in parallel, ranks, and doesn't broaden when there are enough fits", async () => {
  const searched = [];
  let inFlight = 0, maxInFlight = 0;
  const jobs = { ai: [1, 2, 3].map(i => ({ company: "ai" + i, title: "Senior Product Manager, Applied AI", url: "ai" + i, snippet: "agent platform", posted: "2026-12-01" })), auto: [{ company: "car", title: "Senior Product Manager, Connected Vehicle", url: "car", snippet: "" }] };
  const out = await findJobs({ themes: [AI, AUTO], location: "Detroit, MI or remote" }, {
    search: async q => { searched.push(q.keywords); return { jobs: /vehicle/.test(q.keywords) ? jobs.auto : jobs.ai }; },
    score: async p => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise(r => setTimeout(r, 20)); inFlight--; return p.company === "ai2" ? fit("strong", 88, { deadline: "2026-12-20" }) : fit("possible", 70); },
    now: NOW
  });
  assert.equal(searched.length, 2);
  assert.ok(maxInFlight >= 4, "all postings scored at once");
  assert.equal(out.broadened, false);
  assert.equal(out.good, 4);
  assert.equal(out.ranked[0].company, "ai2");
  assert.match(out.ranked[0].reason, /closes Dec 20 \(7 days\)/);
  assert.equal(out.scored.length, 4);
  assert.match(out.next, /`shortlist` exactly as it is/);
  assert.match(out.shortlist, /^1\. \[Senior Product Manager, Applied AI at ai2\]\(ai2\): /);
});

test("findJobs broadens once with adjacent titles when fits are weak, scoring only new postings", async () => {
  const calls = [];
  const scoredUrls = [];
  const out = await findJobs({ themes: [AI], location: "remote" }, {
    search: async q => { calls.push(q); return { jobs: calls.length === 1 ? [{ company: "a", title: "Senior Product Manager AI", url: "a" }] : [{ company: "a", title: "Senior Product Manager AI", url: "a" }, { company: "b", title: "Principal Product Manager, AI", url: "b" }] }; },
    score: async p => { scoredUrls.push(p.url); return p.url === "b" ? fit("strong", 85) : fit("weak", 40); },
    now: NOW
  });
  assert.equal(out.broadened, true);
  assert.match(calls[1].keywords, /Principal Product Manager/);
  assert.equal(calls[1].days, 60);
  assert.deepEqual(scoredUrls, ["a", "b"], "a isn't scored twice");
  assert.equal(out.ranked[0].company, "b");
});

test("findJobs keeps going when one search or score fails, and says so", async () => {
  const out = await findJobs({ themes: [AI, AUTO], location: "remote" }, {
    search: async q => { if (/vehicle/.test(q.keywords)) throw new Error("board timeout"); return { jobs: [{ company: "a", title: "Senior Product Manager AI", url: "a" }, { company: "z", title: "Product Manager, AI", url: "z" }] }; },
    score: async p => { if (p.url === "z") throw new Error("couldn't read posting"); return fit("strong", 80); },
    now: NOW
  });
  assert.equal(out.ranked.length, 1);
  assert.ok(out.errors.some(e => /board timeout/.test(e)));
  assert.ok(out.errors.some(e => /couldn't read posting/.test(e)));
});

test("on the eval job market, find_jobs with themes surfaces Engine first", async () => {
  const m = jobMarketMocks();
  const out = await m.find_jobs({ themes: [AI, AUTO], location: "Detroit, MI or remote" });
  assert.deepEqual(out.ranked.slice(0, 2).map(j => j.company), ["engine", "chainguard"]);
  assert.ok(!out.ranked.some(j => j.company === "oura"), "off-theme jobs never reach scoring");
});

test("same goal detection: a reworded request matches the existing goal, and old plans are spotted", () => {
  const goals = [
    { id: "g1", goal: "Land 1 interview in 30 days", steps: [{ text: "Confirm target roles and location", status: "done" }], t: 1 },
    { id: "g2", goal: "Land at least one interview within 30 days", steps: [{ text: "Find openings", status: "todo", owner: "muse", tools: ["find_jobs"] }], t: 2 },
    { id: "g3", goal: "Plan a 4-day trip to Chicago", steps: [], t: 3 }
  ];
  assert.deepEqual(sameGoals("please create a goal: Land at least one interview within 30 days", goals).map(g => g.id), ["g1", "g2"]);
  assert.deepEqual(sameGoals("Run a half marathon", goals), []);
  assert.equal(oldPlan(goals[0]), true);
  assert.equal(oldPlan(goals[1]), false);
  const c = planContext({ goal: "Land at least one interview within 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [], goals });
  assert.equal(c.same_goal_exists.goal_id, "g1", "g1 has a step done; progress beats newness");
  const tie = planContext({ goal: "Land at least one interview within 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [], goals: [{ ...goals[0], steps: [] }, { ...goals[1], steps: [] }] });
  assert.equal(tie.same_goal_exists.goal_id, "g2", "the newest, when progress is equal");
  const withApps = planContext({ goal: "Land at least one interview within 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [],
    goals: [{ ...goals[0], applications: [{ status: "applied" }, { status: "rejected" }] }, { ...goals[1], applications: [{ status: "saved" }, { status: "saved" }] }] });
  assert.equal(withApps.same_goal_exists.goal_id, "g1", "the one with real applications wins");
  assert.match(withApps.same_goal_exists.progress, /2 tracked jobs/);
  assert.equal(c.same_goal_exists.duplicates.length, 2);
  assert.match(c.same_goal_exists.what_to_do, /Don't call create_goal and don't say you created a goal/);
  assert.match(c.same_goal_exists.what_to_do, /2 goals like this one/);
  const one = planContext({ goal: "Land 1 interview in 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [], goals: [goals[0]] });
  assert.equal(one.same_goal_exists.old_format_plan, true);
  assert.match(one.same_goal_exists.what_to_do, /offer to replan it: first docs_read the résumé .* then revise_plan/);
});
