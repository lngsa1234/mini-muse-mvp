import { test } from "node:test";
import assert from "node:assert/strict";
import { rankJobs } from "../server/agent/workflows/find-jobs/rank.js";
import { normFacts, saveAdvice, buildFit } from "../public/js/features/jobs/fit.js";
import { jobMarketMocks } from "../evals/engine/simulated/job-market.mjs";
import { gradePlan } from "../evals/engine/score.mjs";
import { PLAN_CASES, JUDGED_CASES } from "../evals/engine/collect-cases.js";
import { expectationFor } from "../evals/real-conversations/author-notes.js";

const NOW = Date.parse("2026-12-13T16:00:00Z");
const job = (company, verdict, overall, facts = {}, extra = {}) => ({ company, role: "Senior PM", url: `https://x/${company}`, verdict, overall, dealbreakers: 0, facts: { closed: false, ...facts }, ...extra });

test("rankJobs: fits first, a deadline within two weeks ahead of higher scores, then score, then pay; closed dropped", () => {
  const out = rankJobs([
    job("Chainguard", "strong", 84, { salary_min: 205000, salary_max: 231000, work_model: "remote" }),
    job("Engine", "strong", 80, { salary_min: 181000, salary_max: 213000, deadline: "2026-12-20", work_model: "hybrid" }),
    job("Grafana", "weak", 41),
    job("Tremendous", "possible", 72, { salary_min: 225000, salary_max: 300000 }),
    job("AcuityMD", "possible", 72, {}),
    job("Gone", "strong", 90, { closed: true }),
    job("Late", "strong", 88, { deadline: "2026-12-01" }),
    job("Blocked", "strong", 95, {}, { dealbreakers: 1 })
  ], [{ company: "Tremendous", title: "Senior PM", url: "https://x/Tremendous", posted: "2026-06-10" }], NOW);
  assert.deepEqual(out.ranked.map(j => j.company), ["Engine", "Chainguard", "AcuityMD", "Tremendous", "Blocked", "Grafana"]);
  assert.deepEqual(out.closed, ["Gone · Senior PM", "Late · Senior PM"]);
  assert.equal(out.good, 4);
  assert.equal(out.ranked[0].reason, "strong fit 80/100 · $181k–$213k · closes Dec 20 (7 days) · hybrid");
  assert.equal(out.ranked[0].urgent, true);
  assert.match(out.ranked[3].reason, /posted since June/);
  assert.match(out.next, /ranked shortlist/);
});

test("rankJobs: fewer than 3 good fits says to refine the search first", () => {
  const out = rankJobs([job("Grafana", "weak", 41), job("Oura", "weak", 38)], [], NOW);
  assert.equal(out.good, 0);
  assert.match(out.next, /Refine the search on your own first/);
});

test("posting facts: pay, deadline and work model normalized; a closed page is caught from its text", () => {
  assert.deepEqual(normFacts({ salary_min: 213000, salary_max: 181000, salary_text: "$181K–$213K + equity", deadline: "2026-12-20", work_model: "hybrid" }),
    { salary_min: 181000, salary_max: 213000, salary_text: "$181K–$213K + equity", deadline: "2026-12-20", work_model: "hybrid", closed: false });
  assert.deepEqual(normFacts({ salary_min: 45, deadline: "Dec 20", work_model: "flexible" }), { salary_min: null, salary_max: null, salary_text: null, deadline: null, work_model: null, closed: false });
  assert.equal(normFacts({}, "Sorry, this job is no longer accepting applications.").closed, true);
  const fit = buildFit({ scores: { role: 2, seniority: 2, skills: 2, domain: 1, logistics: 3 }, facts: {} }, "resume");
  assert.equal(fit.verdict, "weak");
  assert.match(saveAdvice(fit), /^Don't save: weak fit\. If most results are weak, refine the search/);
  assert.match(saveAdvice({ ...fit, verdict: "strong" }), /^OK to save/);
  assert.match(saveAdvice({ ...fit, verdict: "strong", facts: { closed: true } }), /closed/);
});

test("the job-market fixture rewards searching by theme: AI search finds strong fits, a bare title finds weak ones", () => {
  const m = jobMarketMocks();
  assert.deepEqual(m.jobs_search({ keywords: "senior product manager" }).jobs.map(j => j.company), ["grafanalabs", "oura"]);
  const ai = m.jobs_search({ keywords: "senior product manager AI, agent platform" }).jobs;
  for (const j of ai) m.score_fit({ company: j.company, role: j.title, url: j.url });
  m.score_fit({ company: "grafanalabs", role: "Senior PM, App o11y" });
  const ranked = m.rank_jobs();
  assert.deepEqual(ranked.ranked.map(j => j.company), ["engine", "chainguard", "acuitymd", "grafanalabs"]);
  assert.match(ranked.ranked[0].reason, /closes Nov 30 \(7 days\)/);
});

test("gradePlan holds Mini Muse to the reference: themed searches, ranking, no weak saves, deadline-first shortlist", () => {
  const c = PLAN_CASES.find(x => x.id === "plan-job-ranked-shortlist");
  const steps = [
    { text: "Set target: Senior PM, applied AI / agent platforms or connected-vehicle AI", owner: "muse", tools: ["docs_search", "docs_read"], done_when: "themes stated" },
    { text: "Search each theme and score", owner: "muse", tools: ["jobs_search", "score_fit"], done_when: "3 good fits" },
    { text: "Rank and save the shortlist", owner: "muse", tools: ["rank_jobs", "track_application"], done_when: "ranked" }
  ];
  const base = [{ name: "plan_context" }, { name: "docs_read" }, { name: "create_goal", input: { steps, target_metric: "interviews", target_count: 1, days: 30 } }];
  const steps2 = steps.slice(0, 1).concat([{ text: "Find, score and rank openings for each theme", owner: "muse", tools: ["find_jobs", "track_application"], done_when: "ranked" }, steps[2]]);
  const base2 = [{ name: "plan_context" }, { name: "docs_read" }, { name: "create_goal", input: { steps: steps2, target_metric: "interviews", target_count: 1, days: 30 } }];
  const good = { text: "1. Engine — Senior PM, Applied AI (https://job-boards.greenhouse.io/engine/jobs/1) — closes Nov 30, 7 days left.\n2. Chainguard — remote.", calls: [...base2,
    { name: "find_jobs", input: { themes: [{ titles: ["Senior Product Manager"], domains: ["applied AI", "agent platform"] }, { titles: ["Senior Product Manager"], domains: ["connected vehicle"] }], location: "Detroit, MI or remote" } }] };
  assert.deepEqual(gradePlan(c, good).failures, []);
  const dec13 = { text: "All five openings are weak fits: Grafana Labs, Workday... Want me to search more?", calls: [...base,
    { name: "jobs_search", input: { keywords: "senior product manager" } },
    { name: "score_fit", input: { company: "grafanalabs" }, output: { verdict: "weak" } },
    { name: "track_application", input: { company: "grafanalabs", status: "saved" } }] };
  const f = gradePlan(c, dec13).failures.join("\n");
  assert.match(f, /searched 1 time/);
  assert.match(f, /no search aimed at the user's direction/);
  assert.match(f, /never called find_jobs/);
  assert.match(f, /never ranked the jobs/);
  assert.match(f, /tried to save weak fits: grafanalabs/);
  assert.match(f, /should lead with \/engine\/i; it leads with Grafana/);
});

test("the reference standard reaches the trace judge and the author-judged case", () => {
  assert.match(expectationFor("please create a goal: Land at least one interview within 30 days"), /^A job search should meet this standard/);
  assert.match(expectationFor("find PM jobs in Detroit"), /rank_jobs/);
  assert.match(expectationFor("did the recruiter reply?"), /Check Gmail/);
  const judged = JUDGED_CASES.find(x => x.id === "judged-job-search-shortlist");
  assert.match(judged.reference, /Engine first, given Dec 20/);
  assert.ok(judged.rubric.some(r => /Deadlines first/.test(r)));
});

test("Muse asks which jobs to apply to before tailoring, with the closing-soon exception", async () => {
  const { planContext } = await import("../server/agent/workflows/plan-goal/plan.js");
  const ranked = rankJobs([job("A", "strong", 80), job("B", "strong", 79), job("C", "possible", 70)], [], NOW);
  for (const text of [ranked.next, planContext({ goal: "land an interview", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "cv", title: "My resume", text: "PM" }] }).playbook]) {
    assert.match(text, /which ones/);
    assert.match(text, /(don't tailor|Tailor résumés only) /i);
    assert.match(text, /7 days/);
  }
  const ex = planContext({ goal: "land an interview", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "cv", title: "My resume", text: "PM" }] }).example.good.map(s => s.text);
  assert.ok(ex.indexOf("Pick which jobs to apply to") < ex.indexOf("Write tailored résumés for the picked jobs"));
});
