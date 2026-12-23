/*
 * Eval results storage: Neon Postgres writes and reads for the eval scoreboard.
 * ---------------------------------------------------------------------------
 * Every eval run (npm run evals:traces, npm run evals) saves one eval_runs row
 * per tier and one eval_results row per graded turn or case. Each result keeps a
 * snapshot of what was graded (the trajectory and reply), so a grade still
 * opens after its trace is purged (OBS_RETENTION_DAYS) and after CI's JSON
 * artifact expires.
 *
 * Tiers: trajectory (real traces, LLM judge), golden, smoke, judged (author),
 * plan (goal-planning cases), planning (real turns that created a goal, scored
 * from their traces without a model call), product and general (older checks).
 *
 * The tables are created on first use (create if not exists), so neither CI
 * nor a fresh deploy needs `npm run db:init` first. They are also in
 * db/schema.sql.
 *
 * The aggregation for the scoreboard is a pure function (scoreboard()), so it
 * is unit-tested without a database.
 */
import { neon } from "@neondatabase/serverless";
import { failureGroups, failureModes, testHealth, draftFrom, cleanDraft, coveredBy, requestFor } from "./eval-insights.js";

let _raw = null;
function raw() {
  if (!_raw) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    _raw = neon(url);
  }
  return _raw;
}

const jsonb = v => JSON.stringify(v == null ? null : v);
const iso = ms => (ms == null ? null : new Date(ms).toISOString());
const ms = v => (v == null ? null : new Date(v).getTime());

let ready = null;
export function ensureSchema() {
  if (!ready) {
    const s = raw();
    ready = (async () => {
      await s`
        create table if not exists eval_runs (
          run_id      text primary key,
          tier        text not null,
          source      text,
          git_sha     text,
          git_ref     text,
          model       text,
          judge_model text,
          started_at  timestamptz not null,
          total       integer not null default 0,
          passed      integer not null default 0,
          averages    jsonb not null default '{}'::jsonb,
          meta        jsonb not null default '{}'::jsonb
        )`;
      await s`create index if not exists eval_runs_tier_started on eval_runs (tier, started_at desc)`;
      await s`
        create table if not exists eval_results (
          id             text primary key,
          run_id         text not null,
          tier           text not null,
          case_id        text not null,
          started_at     timestamptz not null,
          prompt         text,
          verdict        text not null,
          scores         jsonb not null default '{}'::jsonb,
          skills         jsonb not null default '[]'::jsonb,
          tool_path      jsonb not null default '[]'::jsonb,
          expected_path  jsonb not null default '[]'::jsonb,
          summary        text,
          issues         jsonb not null default '[]'::jsonb,
          snapshot       jsonb not null default '{}'::jsonb,
          author_verdict text,
          author_note    text,
          author_at      timestamptz
        )`;
      await s`create index if not exists eval_results_run on eval_results (run_id)`;
      await s`create index if not exists eval_results_tier_started on eval_results (tier, started_at desc)`;
      await s`create index if not exists eval_results_case on eval_results (tier, case_id)`;
      // Golden tests being written from failed real turns (server/observe/eval-insights.js).
      await s`
        create table if not exists eval_drafts (
          id         text primary key,
          user_id    text not null,
          case_id    text not null,
          result_id  text,
          trace_id   text,
          draft      jsonb not null default '{}'::jsonb,
          created_at timestamptz not null default now()
        )`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

/* ---------- writes ---------- */

// run: { runId, tier, source, gitSha, gitRef, model, judgeModel, startedAt, averages, meta }
// results: [{ caseId, prompt, verdict, scores, skills, toolPath, expectedPath, summary, issues, snapshot }]
export async function saveRun(run, results) {
  await ensureSchema();
  const s = raw();
  const passed = results.filter(r => r.verdict === "pass").length;
  const graded = results.filter(r => r.verdict === "pass" || r.verdict === "fail").length;
  await s`
    insert into eval_runs (run_id, tier, source, git_sha, git_ref, model, judge_model, started_at, total, passed, averages, meta)
    values (${run.runId}, ${run.tier}, ${run.source || null}, ${run.gitSha || null}, ${run.gitRef || null},
            ${run.model || null}, ${run.judgeModel || null}, ${iso(run.startedAt || Date.now())},
            ${graded}, ${passed}, ${jsonb(run.averages || {})}::jsonb, ${jsonb(run.meta || {})}::jsonb)
    on conflict (run_id) do update set total = excluded.total, passed = excluded.passed, averages = excluded.averages`;
  for (const r of results) {
    await s`
      insert into eval_results (id, run_id, tier, case_id, started_at, prompt, verdict, scores, skills, tool_path,
                                expected_path, summary, issues, snapshot)
      values (${run.runId + ":" + r.caseId}, ${run.runId}, ${run.tier}, ${r.caseId}, ${iso(r.startedAt || run.startedAt || Date.now())},
              ${r.prompt ?? null}, ${r.verdict}, ${jsonb(r.scores || {})}::jsonb, ${jsonb(r.skills || [])}::jsonb,
              ${jsonb(r.toolPath || [])}::jsonb, ${jsonb(r.expectedPath || [])}::jsonb, ${r.summary || null},
              ${jsonb(r.issues || [])}::jsonb, ${jsonb(r.snapshot || {})}::jsonb)
      on conflict (id) do nothing`;
  }
  // A run saved in batches (the app's "Grade now") counts every batch: the
  // totals and averages come from all of its results, not just this call's.
  const all = await s`select verdict, scores from eval_results where run_id = ${run.runId}`;
  const done = all.filter(r => r.verdict === "pass" || r.verdict === "fail");
  if (done.length) {
    const keys = [...new Set(done.flatMap(r => Object.keys(r.scores || {})))];
    const averages = Object.fromEntries(keys.map(k => { const v = done.map(r => Number(r.scores?.[k])).filter(Number.isFinite); return [k, v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : null]; }));
    const allPassed = done.filter(r => r.verdict === "pass").length;
    await s`update eval_runs set total = ${done.length}, passed = ${allPassed}, averages = ${jsonb(averages)}::jsonb where run_id = ${run.runId}`;
    return { runId: run.runId, total: done.length, passed: allPassed };
  }
  return { runId: run.runId, total: graded, passed };
}

// Trace ids the judge already graded, so CI (a fresh checkout every day) skips them.
export async function gradedCaseIds(tier) {
  await ensureSchema();
  const rows = await raw()`select distinct case_id from eval_results where tier = ${tier}`;
  return new Set(rows.map(r => r.case_id));
}

// The author's own pass/fail on a result: the check on the LLM judge, or the
// grade for an author-judged reply.
export async function setAuthorVerdict(id, verdict, note = "") {
  if (!["pass", "fail"].includes(verdict)) throw new Error("verdict must be pass or fail");
  await ensureSchema();
  const s = raw();
  const rows = await s`
    update eval_results set author_verdict = ${verdict}, author_note = ${note || null}, author_at = now(),
      verdict = case when tier = 'judged' then ${verdict} else verdict end
    where id = ${id} returning run_id, tier`;
  if (!rows.length) return null;
  // An author-judged run's pass count moves with the author's verdicts.
  if (rows[0].tier === "judged") {
    await s`
      update eval_runs set
        passed = (select count(*) from eval_results where run_id = ${rows[0].run_id} and verdict = 'pass'),
        total  = (select count(*) from eval_results where run_id = ${rows[0].run_id} and verdict in ('pass','fail'))
      where run_id = ${rows[0].run_id}`;
  }
  return { id, verdict };
}

/* ---------- golden test drafts ---------- */

// A failed real turn, turned into a starting point (nothing is saved yet).
export async function suggestDraft(resultId) {
  await ensureSchema();
  const [row] = await raw()`select * from eval_results where id = ${resultId} and tier = 'trajectory'`;
  return row ? draftFrom(toResult(row)) : null;
}
export async function saveDraft(userId, resultId, input) {
  const { draft, error } = cleanDraft(input);
  if (error) return { error };
  const from = await suggestDraft(resultId);
  if (!from) return { error: "That graded turn is gone." };
  const full = { ...from, ...draft }, id = "draft:" + resultId;
  await raw()`
    insert into eval_drafts (id, user_id, case_id, result_id, trace_id, draft)
    values (${id}, ${userId}, ${full.caseId}, ${resultId}, ${full.traceId}, ${jsonb(full)}::jsonb)
    on conflict (id) do update set case_id = excluded.case_id, draft = excluded.draft where eval_drafts.user_id = ${userId}`;
  return { draft: { id, ...full, request: requestFor(full) } };
}
export async function deleteDraft(userId, id) {
  await ensureSchema();
  return (await raw()`delete from eval_drafts where id = ${id} and user_id = ${userId} returning id`).length > 0;
}
async function listDrafts(userId) {
  const rows = await raw()`select id, draft from eval_drafts where user_id = ${userId} order by created_at desc limit 100`;
  return rows.map(r => ({ id: r.id, ...r.draft, request: requestFor(r.draft) }));
}

/* ---------- reads ---------- */

// The judge's latest grade for each of these traces: { [traceId]: { verdict, summary, authorVerdict } }.
export async function gradesForTraces(traceIds) {
  if (!traceIds.length) return {};
  await ensureSchema();
  const rows = await raw()`
    select distinct on (case_id) case_id, verdict, summary, author_verdict
    from eval_results where tier = 'trajectory' and case_id = any(${traceIds})
    order by case_id, started_at desc`;
  return Object.fromEntries(rows.map(r => [r.case_id, { verdict: r.verdict, summary: r.summary || "", authorVerdict: r.author_verdict || null }]));
}

export async function loadScoreboard({ days = 30, tz, userId = null } = {}) {
  await ensureSchema();
  const s = raw();
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const runs = await s`select * from eval_runs where started_at >= ${cutoff} order by started_at desc limit 300`;
  const results = await s`
    select id, run_id, tier, case_id, started_at, prompt, verdict, scores, skills, tool_path, summary,
           author_verdict, issues, jsonb_build_object('trials', snapshot->'trials', 'passes', snapshot->'passes', 'flaky_failures', snapshot->'flaky_failures',
             'steps', case when tier = 'trajectory' and verdict = 'fail' then (select jsonb_agg(jsonb_build_object('type', s->'type', 'name', s->'name', 'ok', s->'ok', 'output', case when s->>'ok' = 'false' then left(s->>'output', 200) end)) from jsonb_array_elements(case when jsonb_typeof(snapshot->'steps') = 'array' then snapshot->'steps' else '[]'::jsonb end) s) end) as snapshot
    from eval_results where started_at >= ${cutoff} order by started_at desc limit 5000`;
  const board = scoreboard(runs.map(toRun), results.map(toResult), { days, tz });
  return { ...board, drafts: coveredBy(await listDrafts(userId), board.tests) };
}

export async function loadRun(runId) {
  await ensureSchema();
  const s = raw();
  const [run] = await s`select * from eval_runs where run_id = ${runId}`;
  if (!run) return null;
  const results = (await s`select * from eval_results where run_id = ${runId}`).map(toResult);
  // Case-based tiers (golden, smoke, product, general) are compared with the
  // previous run of the same tier: what newly fails, what was fixed.
  let previous = null;
  if (run.tier !== "trajectory") {
    const [prev] = await s`
      select * from eval_runs where tier = ${run.tier} and started_at < ${run.started_at}
      order by started_at desc limit 1`;
    if (prev) previous = { run: toRun(prev), results: (await s`select case_id, verdict from eval_results where run_id = ${prev.run_id}`).map(toResult) };
  }
  return { run: toRun(run), results: withChanges(results, previous?.results), previousRunId: previous?.run.runId || null };
}

/* ---------- pure helpers (tested in test/eval-store.test.js) ---------- */

const toRun = r => ({
  runId: r.run_id, tier: r.tier, source: r.source || null, gitSha: r.git_sha || null, gitRef: r.git_ref || null,
  model: r.model || null, judgeModel: r.judge_model || null, startedAt: ms(r.started_at),
  total: Number(r.total) || 0, passed: Number(r.passed) || 0, averages: r.averages || {}, meta: r.meta || {}
});

const toResult = r => ({
  id: r.id, runId: r.run_id, tier: r.tier, caseId: r.case_id, startedAt: ms(r.started_at),
  prompt: r.prompt ?? null, verdict: r.verdict, scores: r.scores || {}, skills: r.skills || [],
  toolPath: r.tool_path || [], expectedPath: r.expected_path || [], summary: r.summary || "",
  issues: r.issues || [], snapshot: r.snapshot || {},
  authorVerdict: r.author_verdict || null, authorNote: r.author_note || null, authorAt: ms(r.author_at)
});

// Mark each result new_fail / fixed / new against the previous run's verdict.
export function withChanges(results, previous) {
  if (!previous) return results;
  const before = new Map(previous.map(r => [r.caseId, r.verdict]));
  return results.map(r => {
    const was = before.get(r.caseId);
    const change = was == null ? "new" : was === "pass" && r.verdict === "fail" ? "new_fail" : was === "fail" && r.verdict === "pass" ? "fixed" : null;
    return change ? { ...r, change } : r;
  });
}

const rate = (pass, total) => (total ? pass / total : null);
// Calendar day in the viewer's time zone (the server runs in UTC).
const dayFormat = tz => {
  try { const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }); return t => f.format(t); }
  catch { return t => new Date(t).toISOString().slice(0, 10); }
};
const graded = r => r.verdict === "pass" || r.verdict === "fail";

// runs/results newest first, as loadScoreboard reads them.
export function scoreboard(runs, results, { days = 30, now = Date.now(), tz = "UTC" } = {}) {
  const day = dayFormat(tz);
  const week = now - 7 * 86400000, lastWeek = now - 14 * 86400000;
  const traj = results.filter(r => r.tier === "trajectory" && graded(r));
  const recent = traj.filter(r => r.startedAt >= week);
  const prior = traj.filter(r => r.startedAt < week && r.startedAt >= lastWeek);
  const passOf = list => list.filter(r => r.verdict === "pass").length;

  // Daily trajectory pass rate.
  const byDay = new Map();
  for (const r of traj) {
    const d = day(r.startedAt);
    const e = byDay.get(d) || { day: d, passed: 0, total: 0 };
    e.total++; if (r.verdict === "pass") e.passed++;
    byDay.set(d, e);
  }
  const trend = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).map(e => ({ ...e, rate: rate(e.passed, e.total) }));

  // Average judge score per dimension, this week vs the week before.
  const dims = [...new Set(traj.flatMap(r => Object.keys(r.scores || {})))];
  const avg = (list, k) => {
    const v = list.map(r => Number(r.scores?.[k])).filter(Number.isFinite);
    return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : null;
  };
  const dimensions = dims.map(k => ({ name: k, now: avg(recent, k), before: avg(prior, k) }));

  // Pass rate by skill (feature or connector) over the last 7 days.
  // fill_application is made in the runtime, not listed with a feature's tools, so
  // graded turns saved it as "unknown": it fills job applications (browser).
  const skillsOf = r => (r.skills.length ? r.skills.map(sk => (sk === "unknown" && (r.toolPath || []).includes("fill_application") ? "browser" : sk)) : ["no tools"]);
  const skillMap = new Map();
  for (const r of recent) for (const sk of new Set(skillsOf(r))) {
    const e = skillMap.get(sk) || { skill: sk, passed: 0, total: 0 };
    e.total++; if (r.verdict === "pass") e.passed++;
    skillMap.set(sk, e);
  }
  const skills = [...skillMap.values()].map(e => ({ ...e, rate: rate(e.passed, e.total) }))
    .sort((a, b) => (a.rate ?? 1) - (b.rate ?? 1) || b.total - a.total);

  // Latest run of each case-based tier.
  const latest = {};
  for (const r of runs) if (!r.meta?.partial && !latest[r.tier]) latest[r.tier] = r;  // partial: a push ran only some cases
  const tierRuns = tier => runs.filter(r => r.tier === tier);
  const tiers = ["golden", "smoke", "plan", "judged", "product", "general"].filter(t => latest[t]).map(t => {
    const [last, prev] = tierRuns(t);
    return { tier: t, latest: last, rate: rate(last.passed, last.total), previousRate: prev ? rate(prev.passed, prev.total) : null };
  });

  // The judge checked against the author.
  const reviewed = traj.filter(r => r.authorVerdict);
  const agreement = {
    reviewed: reviewed.length,
    agreed: reviewed.filter(r => r.authorVerdict === r.verdict).length,
    judgePassedAuthorFailed: reviewed.filter(r => r.verdict === "pass" && r.authorVerdict === "fail").length,
    rate: rate(reviewed.filter(r => r.authorVerdict === r.verdict).length, reviewed.length)
  };

  // Worst trajectories this week: failures first, then the lowest total score.
  const total = r => Object.values(r.scores || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const worst = recent.filter(r => r.verdict === "fail").sort((a, b) => total(a) - total(b)).slice(0, 10)
    .map(({ id, runId, caseId, startedAt, prompt, scores, skills, toolPath, summary, authorVerdict }) =>
      ({ id, runId, caseId, startedAt, prompt, scores, skills, toolPath, summary, authorVerdict }));

  // Planning on real turns: this week vs the week before, plus the plan evals.
  const planOf = list => {
    const mean = k => { const v = list.map(r => Number(r.scores?.[k])).filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    return { goals: list.length, firstTry: mean("first_try"), gatheredFirst: mean("gathered_first"), museShare: mean("muse_share"), started: mean("started") };
  };
  const live = results.filter(r => r.tier === "planning" && graded(r));
  const planning = {
    week: planOf(live.filter(r => r.startedAt >= week)),
    priorWeek: planOf(live.filter(r => r.startedAt < week && r.startedAt >= lastWeek)),
    evals: latest.plan ? { rate: rate(latest.plan.passed, latest.plan.total), passed: latest.plan.passed, total: latest.plan.total, startedAt: latest.plan.startedAt, runId: latest.plan.runId } : null,
    recent: live.filter(r => r.startedAt >= week).slice(0, 8).map(({ id, runId, caseId, startedAt, prompt, verdict, scores, summary }) => ({ id, runId, caseId, startedAt, prompt, verdict, scores, summary }))
  };

  // The judged replies repeat every run: only the newest run's need a look.
  const pendingReview = results.filter(r => r.startedAt >= week &&
    ((r.tier === "trajectory" && graded(r) && !r.authorVerdict) || (r.tier === "judged" && r.verdict === "pending" && (!latest.judged || r.runId === latest.judged.runId)))).length;

  return {
    days,
    trajectory: {
      week: { passed: passOf(recent), total: recent.length, rate: rate(passOf(recent), recent.length) },
      priorWeek: { passed: passOf(prior), total: prior.length, rate: rate(passOf(prior), prior.length) }
    },
    trend, dimensions, skills, tiers, agreement, worst, pendingReview, planning,
    failures: failureGroups(results, { now }), modes: failureModes(results, { now }), tests: testHealth(runs, results),
    runs: runs.slice(0, 40)
  };
}

/* ---------- writer helpers shared by the eval scripts ---------- */

// Where this run came from: CI or a local checkout, and which commit.
export async function runContext(env = process.env) {
  if (env.GITHUB_ACTIONS) {
    return { source: "ci", gitSha: env.GITHUB_SHA || null, gitRef: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || null };
  }
  try {
    const { execSync } = await import("node:child_process");
    const sh = c => execSync(c, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return { source: "local", gitSha: sh("git rev-parse HEAD"), gitRef: sh("git rev-parse --abbrev-ref HEAD") };
  } catch {
    return { source: "local", gitSha: null, gitRef: null };
  }
}

// Save, but never fail an eval run over it: no DATABASE_URL (or a DB error)
// just means the scoreboard misses this run.
export async function trySaveRun(run, results, log = console.log) {
  if (!process.env.DATABASE_URL) { log("(not saved to the scoreboard: DATABASE_URL is not set)"); return null; }
  try {
    const out = await saveRun(run, results);
    log(`saved to the scoreboard: ${run.tier} run ${run.runId} (${out.passed}/${out.total})`);
    return out;
  } catch (e) {
    log("(couldn't save to the scoreboard: " + e.message + ")");
    return null;
  }
}
