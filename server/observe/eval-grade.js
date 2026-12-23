/*
 * Grade real agent turns from the app itself ("Grade now" on the Evals page).
 * ---------------------------------------------------------------------------
 * The same trajectory grading as `npm run evals:traces` (the LLM judge on each
 * turn's stored trace), run on the server in small batches so one request
 * stays well inside Vercel's time limit. The page calls it again until nothing
 * is left. All batches of one click share a run id, so they make one run.
 *
 * Why it exists: the scoreboard stayed empty (Dec 16) because the daily
 * GitHub Action skips itself when its DATABASE_URL / OPENAI_API_KEY secrets
 * are missing. The deployed app already has both.
 *
 *   gradeBatch({ userId, env, runId, days, max }) ->
 *     { runId, graded, passed, skipped, remaining, errors }
 */
import { sql } from "../platform/data/db.js";
import { getTrace } from "./trace-store.js";
import { makeDbStore } from "../platform/data/userdata.js";
import { makeLlm } from "../agent/model/llm.js";
import { gradedCaseIds, saveRun } from "./eval-store.js";
import { toTrajectory, toolPath } from "../../evals/real-conversations/read-trace.mjs";
import { judgeTrajectory } from "../../evals/real-conversations/ai-judge.mjs";
import { expectationFor } from "../../evals/real-conversations/author-notes.js";
import { planningFromTrajectory } from "../../evals/real-conversations/plan-scores.mjs";

// Agent turns of this user in the window, newest first. Only agent.turn
// traces: page loads (GET /api/docs …) are most traces and aren't turns.
export async function turnIds(userId, days = 7, limit = 300) {
  const rows = await sql()`select trace_id from traces
    where user_id = ${userId} and name = 'agent.turn' and started_at > now() - make_interval(days => ${days})
    order by started_at desc limit ${limit}`;
  return rows.map(r => r.trace_id);
}

// Keep snapshots small: tool outputs can be whole documents.
const cut = v => (typeof v === "string" && v.length > 4000 ? v.slice(0, 4000) + ` …(${v.length} chars)` : v);
const clip = s => ({ ...s, ...(s.input != null ? { input: cut(s.input) } : {}), ...(s.output != null ? { output: cut(s.output) } : {}), ...(s.text != null ? { text: cut(s.text) } : {}) });

// deps (tests): { ids, graded, load, judge, save, chat }
export async function gradeBatch({ userId, env = process.env, runId, days = 7, max = 6, deps = {} } = {}) {
  if (!env.OPENAI_API_KEY && !deps.judge) throw Object.assign(new Error("OPENAI_API_KEY isn't set on the server, so the judge can't run."), { status: 503 });
  const id = /^trajectory-[\w-]{6,60}$/.test(String(runId || "")) ? runId : "trajectory-" + new Date().toISOString().replace(/[:.]/g, "-");
  const all = deps.ids || await turnIds(userId, days);
  const done = deps.graded || await gradedCaseIds("trajectory");
  const pending = all.filter(x => !done.has(x));
  const batch = pending.slice(0, Math.max(1, Math.min(10, max)));
  if (!batch.length) return { runId: id, graded: 0, passed: 0, skipped: 0, remaining: 0, errors: [] };

  const judgeEnv = { ...env, ...(env.OPENAI_JUDGE_MODEL ? { OPENAI_MODEL_DEFAULT: env.OPENAI_JUDGE_MODEL } : {}) };
  const llm = deps.judge ? null : makeLlm({ env: judgeEnv });
  const judge = deps.judge || (t => judgeTrajectory(llm, t, { expectation: expectationFor(t.prompt) }));
  const chat = deps.chat || await makeDbStore().listChat(userId, 500).catch(() => []);
  const load = deps.load || getTrace;

  const errors = [];
  const results = (await Promise.all(batch.map(async traceId => {
    try {
      const t = toTrajectory(await load(traceId), { chat });
      // A turn with no prompt can't be judged: recorded as skipped, so it
      // isn't picked up again (and doesn't count in the pass rate).
      if (!t.prompt && t.kind !== "checkin") return { t: { traceId, steps: [] }, skipped: true };
      return { t, grade: await judge(t) };
    } catch (e) { errors.push(`${traceId.slice(0, 12)}: ${e?.message || e}`); return null; }
  }))).filter(Boolean);

  const rows = results.map(({ t, grade, skipped }) => skipped
    ? { caseId: t.traceId, verdict: "skipped", summary: "No prompt on the trace or in the chat history.", snapshot: {} }
    : {
      caseId: t.traceId, startedAt: t.startedAt, prompt: t.prompt || (t.kind === "checkin" ? "(check-in)" : null),
      verdict: grade.verdict, scores: grade.scores,
      skills: [...new Set(t.steps.filter(s => s.type === "tool").map(s => s.skill))],
      toolPath: toolPath(t), expectedPath: grade.expectedPath, summary: grade.summary, issues: grade.issues,
      snapshot: { kind: t.kind, steps: t.steps.map(clip), reply: t.reply, approvals: t.approvals, error: t.error, failedFloors: grade.failedFloors || [] }
    });
  const save = deps.save || saveRun;
  const meta = { userId, from: "app" };
  if (rows.length) await save({ runId: id, tier: "trajectory", source: "app", judgeModel: judgeEnv.OPENAI_MODEL_DEFAULT || "default tier", startedAt: Date.now(), meta }, rows);
  // Planning metrics for the turns that created a goal (no model call).
  const planned = results.filter(r => r.grade).map(({ t }) => ({ t, p: planningFromTrajectory(t) })).filter(x => x.p);
  if (planned.length) await save({ runId: id.replace(/^trajectory-/, "planning-"), tier: "planning", source: "app", startedAt: Date.now(), meta },
    planned.map(({ t, p }) => ({ caseId: t.traceId, startedAt: t.startedAt, prompt: t.prompt || null, verdict: p.verdict, scores: p.scores, skills: ["goals"], toolPath: toolPath(t), summary: p.summary, issues: p.issues, snapshot: { plan: p.plan, steps: t.steps.map(clip), reply: t.reply } })));

  const graded = rows.filter(r => r.verdict === "pass" || r.verdict === "fail");
  // A turn that errored stays pending for the next click; if a whole batch
  // errored (the judge is down), stop instead of looping on it.
  return {
    runId: id, graded: graded.length, passed: graded.filter(r => r.verdict === "pass").length,
    skipped: rows.length - graded.length, remaining: pending.length - rows.length, errors, stuck: !rows.length
  };
}
