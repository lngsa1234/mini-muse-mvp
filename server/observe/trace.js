/*
 * Observability request handlers — framework-agnostic, shared by the local
 * Express server (server/index.js) and the Vercel function (api/trace.js).
 * ---------------------------------------------------------------------------
 * Each handler takes already-parsed input plus env and returns { status, json },
 * mirroring server/platform/data/docs.js and server/platform/web.js. The browser ships batches of its
 * own spans/logs to handleIngest; the viewer page reads them back through
 * handleListTraces / handleGetTrace / handleListLogs. handleConfig tells the
 * client tracer whether to capture/ship and at what sample rate.
 *
 * Everything here is best-effort: a failed write returns an error status but
 * never throws past the caller, so logging can't break a user request.
 */
import { writeBatch, listTraces, listTurnRows, getTrace, listLogs } from "./trace-store.js";
import { toTurn, fromChat } from "./trace-turns.js";
import { makeDbStore } from "../platform/data/userdata.js";
import { obsConfig } from "./trace-config.js";
import { loadScoreboard, loadRun, setAuthorVerdict, gradesForTraces, suggestDraft, saveDraft, deleteDraft } from "./eval-store.js";

export { obsConfig };

/*
 * One query-based router so the local Express route and the Vercel function
 * (api/trace.js) behave identically (Vercel can't nest path routes without a
 * file per segment). Dispatch on method + a `view` query param:
 *   POST /api/trace                 -> ingest
 *   GET  /api/trace                 -> list traces
 *   GET  /api/trace?id=<traceId>    -> one trace (+ spans + logs)
 *   GET  /api/trace?view=logs       -> list logs
 *   GET  /api/trace?view=turns      -> the turn table: prompt, tools called, reply, flags
 *   GET  /api/trace?view=config     -> client tracer config
 *   GET  /api/trace?view=evals      -> eval scoreboard (server/observe/eval-store.js)
 *   GET  /api/trace?view=evals&run=<runId>  -> one eval run's results
 *   POST /api/trace?view=evals      -> the author's verdict on a result { id, verdict, note }
 *   POST /api/trace?view=evals&action=grade -> grade a batch of real turns { runId, days }
 *   POST /api/trace?view=evals&action=draft -> a golden test from a failed turn:
 *        { resultId } suggests one · { resultId, draft } saves it · { remove: id } deletes it
 * (Evals share this function rather than adding a Vercel function of their own.)
 */
export async function dispatch({ method, userId, query = {}, body } = {}, env = {}) {
  if (method === "POST" && query.view === "evals" && query.action === "grade") return handleEvalGrade(userId, body, env);
  if (method === "POST" && query.view === "evals" && query.action === "draft") return handleEvalDraft(userId, body);
  if (method === "POST" && query.view === "evals") return handleEvalVerdict(body);
  if (method === "POST") return handleIngest(userId, body, env);
  if (method !== "GET") return { status: 405, json: { error: "method not allowed" } };
  if (query.view === "config") return handleConfig(env);
  if (query.view === "evals") return query.run ? handleEvalRun(query.run) : handleScoreboard(query, userId);
  if (query.view === "logs") return handleListLogs(userId, query);
  if (query.view === "turns") return handleListTurns(userId, query);
  if (query.id) return handleGetTrace(query.id);
  return handleListTraces(userId, query);
}

/* ---------- config (client tracer reads this at boot) ---------- */
export function handleConfig(env = {}) {
  const { enabled, captureContent, sampleRate } = obsConfig(env);
  return { status: 200, json: { enabled, captureContent, sampleRate } };
}

/* ---------- ingest (POST /api/trace) ---------- */
// Accepts { traces?, spans?, logs? }. Stamps user_id onto every row so the
// browser can't spoof another user's id. Silently no-ops when disabled.
export async function handleIngest(userId, body, env = {}) {
  const { enabled } = obsConfig(env);
  if (!enabled) return { status: 202, json: { written: { traces: 0, spans: 0, logs: 0 }, disabled: true } };

  const traces = asArray(body && body.traces).map(t => ({ ...t, user_id: userId || t.user_id || null }));
  const spans = asArray(body && body.spans);
  const logs = asArray(body && body.logs).map(l => ({ ...l, user_id: userId || l.user_id || null }));
  if (!traces.length && !spans.length && !logs.length) {
    return { status: 400, json: { error: "no traces, spans or logs in body" } };
  }

  try {
    const written = await writeBatch({ traces, spans, logs });
    return { status: 202, json: { written } };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "ingest failed" } };
  }
}

/* ---------- viewer reads ---------- */
export async function handleListTraces(userId, query = {}) {
  try {
    const limit = clampInt(query.limit, 50);
    const traces = await listTraces(userId || null, limit);
    return { status: 200, json: { traces } };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to list traces" } };
  }
}

const listChat = userId => makeDbStore().listChat(userId, 1000);
export async function handleListTurns(userId, query = {}, deps = { listTurnRows, gradesForTraces, listChat }) {
  let rows;
  try {
    rows = await deps.listTurnRows(userId || null, clampInt(query.limit, 50));
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to list turns" } };
  }
  // Eval grades are a bonus: no scoreboard yet just means no grade column.
  let grades = {};
  try { grades = await deps.gradesForTraces(rows.filter(r => r.name === "agent.turn").map(r => r.traceId)); } catch {}
  // Older turns don't carry their prompt: find it in chat history.
  const old = rows.filter(r => r.name === "agent.turn" && r.rootAttributes?.["agent.input.text"] == null);
  let chat = [];
  if (old.length && deps.listChat) { try { chat = await deps.listChat(userId); } catch {} }
  return { status: 200, json: { turns: rows.map(r => toTurn({ ...r, ...(old.includes(r) ? fromChat(r, chat) : {}), grade: grades[r.traceId] || null })) } };
}

export async function handleGetTrace(traceId) {
  const id = String(traceId || "").trim();
  if (!id) return { status: 400, json: { error: "trace id is required" } };
  try {
    const { trace, spans, logs } = await getTrace(id);
    if (!trace) return { status: 404, json: { error: "trace not found" } };
    return { status: 200, json: { trace, spans, logs } };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to get trace" } };
  }
}

export async function handleListLogs(userId, query = {}) {
  try {
    const logs = await listLogs({
      userId: userId || null,
      limit: clampInt(query.limit, 100),
      severity: query.severity ? String(query.severity) : undefined
    });
    return { status: 200, json: { logs } };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to list logs" } };
  }
}

/* ---------- eval scoreboard ---------- */
export async function handleEvalDraft(userId, body = {}, deps = { suggestDraft, saveDraft, deleteDraft }) {
  try {
    if (body?.remove) return (await deps.deleteDraft(userId, String(body.remove))) ? { status: 200, json: { removed: true } } : { status: 404, json: { error: "draft not found" } };
    const resultId = String(body?.resultId || "");
    if (!resultId) return { status: 400, json: { error: "resultId is required" } };
    if (!body.draft) { const draft = await deps.suggestDraft(resultId); return draft ? { status: 200, json: { draft } } : { status: 404, json: { error: "graded turn not found" } }; }
    const out = await deps.saveDraft(userId, resultId, body.draft);
    return out.error ? { status: 400, json: { error: out.error } } : { status: 200, json: out };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "couldn't save the draft" } };
  }
}

export async function handleScoreboard(query = {}, userId = null) {
  try {
    const days = Math.min(90, clampInt(query.days, 30));
    return { status: 200, json: await loadScoreboard({ days, userId, tz: query.tz ? String(query.tz).slice(0, 64) : undefined }) };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to load the scoreboard" } };
  }
}

export async function handleEvalRun(runId) {
  try {
    const out = await loadRun(String(runId));
    if (!out) return { status: 404, json: { error: "eval run not found" } };
    return { status: 200, json: out };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to load the eval run" } };
  }
}

// "Grade now": one batch of real turns graded by the judge (server/observe/eval-grade.js).
export async function handleEvalGrade(userId, body = {}, env = process.env) {
  try {
    const { gradeBatch } = await import("./eval-grade.js");
    return { status: 200, json: await gradeBatch({ userId, env, runId: body?.runId, days: Math.min(30, clampInt(body?.days, 7)), max: 6 }) };
  } catch (e) {
    return { status: e?.status || 500, json: { error: e?.message || "grading failed" } };
  }
}

export async function handleEvalVerdict(body = {}) {
  const id = String(body?.id || "").trim();
  const verdict = body?.verdict;
  if (!id || !["pass", "fail"].includes(verdict)) return { status: 400, json: { error: "id and a verdict of pass or fail are required" } };
  try {
    const out = await setAuthorVerdict(id, verdict, String(body.note || "").slice(0, 1000));
    if (!out) return { status: 404, json: { error: "eval result not found" } };
    return { status: 200, json: out };
  } catch (e) {
    return { status: 500, json: { error: e?.message || "failed to save the verdict" } };
  }
}

/* ---------- helpers ---------- */
const asArray = v => (Array.isArray(v) ? v : []);
const clampInt = (v, dflt) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
};
