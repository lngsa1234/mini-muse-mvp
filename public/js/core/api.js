// Browser client for the document backend (/api/docs → Neon Postgres).
// No build step: plain fetch + FileReader, no npm SDK in the browser.
import { activeTraceparent } from "./trace.js";

const MAX_BYTES = 3 * 1024 * 1024; // keep in sync with server/platform/data/docs.js

// Attach the active span's W3C traceparent so the server's db/http spans join
// the current client trace. No-op when nothing is being traced.
function withTraceparent(opts = {}) {
  const tp = activeTraceparent();
  if (!tp) return opts;
  return { ...opts, headers: { ...(opts.headers || {}), traceparent: tp } };
}

async function jcall(url, opts) {
  const res = await fetch(url, withTraceparent(opts));
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

// Returns an array of docs ({ id, title, text, t, contentType, size, example }).
export async function listDocs() {
  const data = await jcall("/api/docs");
  return (data && data.docs) || [];
}

// Both ways to add return { doc, existing }: existing is true when the Library
// already had this text, and doc is then the one it had.
export async function createTextDoc(title, text) {
  const data = await jcall("/api/docs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, text })
  });
  return data;
}

export async function uploadDoc(file, title) {
  if (file.size > MAX_BYTES) throw new Error("File is too large (max 3MB).");
  const dataBase64 = await fileToBase64(file);
  const data = await jcall("/api/docs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: title || "",
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      dataBase64
    })
  });
  return data;
}

export async function removeDoc(id) {
  await jcall("/api/docs/" + encodeURIComponent(id), { method: "DELETE" });
}

/* ---------- Ideas (/api/ideas → Neon) ---------- */
const jpost = (url, body) => jcall(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const jpatch = (url, body) => jcall(url, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Returns an array of ideas ({ id, title, why, kind, basedOn, action, status, by, goalId, ruleKey, t }).
export async function listIdeas() {
  const data = await jcall("/api/ideas");
  return (data && data.ideas) || [];
}
export async function createIdea(idea) {
  const data = await jpost("/api/ideas", idea);
  return data.idea;
}
export async function updateIdea(id, patch) {
  const data = await jpatch("/api/ideas/" + encodeURIComponent(id), patch);
  return data.idea;
}

/* ---------- Goals (/api/goals → Neon) ---------- */
// Returns an array of goals ({ id, goal, steps: [{text,status}], target, deadline, applications, t }).
export async function listGoals() {
  const data = await jcall("/api/goals");
  return (data && data.goals) || [];
}
// extra: { target?: { metric, count }, deadline?: "YYYY-MM-DD" }
export async function createGoal(goal, steps, extra = {}) {
  const data = await jpost("/api/goals", { goal, steps, ...extra });
  return data.goal;
}
// Add or update one tracked application ({ company, role, status, url?, note? }).
export async function saveApplication(id, application) {
  const data = await jpatch("/api/goals/" + encodeURIComponent(id), { application });
  return data.goal;
}
// step is 1-based.
export async function updateStep(id, step, status) {
  const data = await jpatch("/api/goals/" + encodeURIComponent(id), { step, status });
  return data.goal;
}
export async function removeGoal(id) {
  return jcall("/api/goals/" + encodeURIComponent(id), { method: "DELETE" });
}

/* ---------- Google connectors (tokens remain in an HttpOnly server cookie) ---------- */
export async function googleStatus() { return jcall("/api/google/status"); }
export async function disconnectGoogle() { return jpost("/api/google/disconnect", {}); }

/* ---------- User state + chat history (/api/state → Neon, ADR-0008) ---------- */
// Returns { state: { memory, contacts, prefs, connectors, audit, ... }, chat: [...] }.
export async function getUserState() { return jcall("/api/state"); }
// Only the top-level keys given change on the server.
export async function patchUserState(patch) { return jpatch("/api/state", patch); }
export async function appendAudit(entries) { return jpost("/api/state/audit", { entries }); }
export async function importLocalState(state, chat) { return jpost("/api/state/import", { state, chat }); }
export async function clearChat() { return jcall("/api/state/chat", { method: "DELETE" }); }

/* ---------- Server-side agent (/api/agent, ADR-0009) ---------- */
// Answer something a running turn is waiting on: an approval (answer: true/false)
// or a browser-only tool call (result or error).
export async function answerAgent(waitId, response) { return jpost("/api/agent/answer", { waitId, ...response }); }
// Look in Gmail for the confirmations of applications already sent.
export async function checkConfirmations() { return jpost("/api/agent/confirmations", {}); }
export async function cancelAgent(messageId) { return jpost("/api/agent/cancel", { messageId }); }
// [{ name, feature, connector? }] — every tool the server agent has.
export async function agentTools() { const data = await jcall("/api/agent/tools"); return (data && data.tools) || []; }

/* ---------- Observability viewer (/api/trace → Neon) ---------- */
// The turn table: [{ traceId, kind, startedAt, durationMs, status, prompt, tools: [{ name, ok }], reply, flags, grade }].
export async function listTurns(limit = 100) {
  const data = await jcall("/api/trace?view=turns&limit=" + encodeURIComponent(limit));
  return (data && data.turns) || [];
}
// One trace with its spans: { trace, spans: [...] }.
export async function getTrace(id) {
  return jcall("/api/trace?id=" + encodeURIComponent(id));
}

/* ---------- Eval scoreboard (/api/trace?view=evals → Neon) ---------- */
export async function evalScoreboard(days = 30) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return jcall(`/api/trace?view=evals&days=${encodeURIComponent(days)}&tz=${encodeURIComponent(tz)}`);
}
// One run with its results; case-based tiers carry change: new_fail | fixed | new.
export async function evalRun(runId) {
  return jcall("/api/trace?view=evals&run=" + encodeURIComponent(runId));
}
// The author's own pass/fail on a result.
// One batch of "Grade now": the server grades up to 6 real turns per call.
export async function evalGrade(runId, days = 7) {
  return jcall("/api/trace?view=evals&action=grade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId, days }) });
}
// A golden test from a failed turn: { resultId } suggests, { resultId, draft } saves, { remove } deletes.
export async function evalDraft(body) {
  return jcall("/api/trace?view=evals&action=draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
export async function evalVerdict(id, verdict, note = "") {
  return jcall("/api/trace?view=evals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, verdict, note }) });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Could not read file"));
    r.onload = () => {
      const s = String(r.result);
      const i = s.indexOf(",");
      resolve(i >= 0 ? s.slice(i + 1) : s); // strip "data:...;base64," prefix
    };
    r.readAsDataURL(file);
  });
}
