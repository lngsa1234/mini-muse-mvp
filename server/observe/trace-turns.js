/*
 * Agent turns for the Observability table: one readable row per turn.
 * ---------------------------------------------------------------------------
 * A trace row on its own only says "agent.turn, 4.2s". The turn table needs
 * what happened: the prompt, the tools called in order, the reply, and flags
 * worth a look. trace-store's listTurns() reads those from the turn's spans in
 * one query; toTurn() (pure, tested in test/trace-turns.test.js) shapes them.
 *
 * Turns traced before Nov 26 2026 don't carry agent.input.text or
 * agent.output.text. For those, the prompt comes from chat history (the user
 * message saved within 10s of the trace start, as the trajectory evals do) and
 * the reply from the last model response on the trace, or the chat.
 */

// Words a reply uses when it says it *did* something.
const CLAIM = /\b(?:i(?:'ve| have)?\s+(?:just\s+)?(?:added|saved|sent|created|scheduled|updated|booked|deleted|removed|marked|emailed|replied|drafted|uploaded|applied)|(?:it'?s|it is|that'?s)\s+(?:now\s+)?(?:on your calendar|saved|scheduled|sent|done)|all set|done[!.])/i;

// A reply saying a goal was created ("The goal … has been successfully created",
// "I've set up your goal").
const GOAL_CREATED = /\b(?:goal|plan)\b[^.!?\n]{0,120}\b(?:has been|was|is now|is)\s+(?:successfully\s+)?(?:created|set up|added|saved)\b|\bi(?:'ve| have)?\s+(?:just\s+)?(?:created|set up|added)\s+(?:a|the|your|this)\s+(?:new\s+)?goal\b/i;
export const claimsGoalCreated = reply => GOAL_CREATED.test(String(reply || ""));

const text = v => (v == null ? "" : typeof v === "string" ? v : v.redacted ? `(not captured, ${v.length} chars)` : JSON.stringify(v));

// Every model call the turn made, counted by what it was for: Muse's own steps,
// questions its tools asked, and the automatic memory pass after the reply.
// calls: [{ purpose, status, in, out }] in order.
export function llmSummary(calls) {
  const by = new Map();
  let input = 0, output = 0, failed = 0;
  for (const c of calls || []) {
    const label = !c.purpose ? "Muse" : c.purpose === "Find facts to remember" ? "Auto memory" : c.purpose;
    by.set(label, (by.get(label) || 0) + 1);
    input += Number(c.in) || 0; output += Number(c.out) || 0;
    if (c.status === "error") failed++;
  }
  return { count: (calls || []).length, failed, input, output, by: [...by].map(([label, n]) => ({ label, n })) };
}

// row: a traces row (camelCase, from trace-store) plus rootAttributes and
// tools [{ name, status, llm }] in the order they ran (llm: model calls made inside)
// and llmCalls, every model call on the trace (see llmSummary).
export function toTurn(row) {
  const a = row.rootAttributes || {};
  const tools = (row.tools || []).map(t => ({ name: t.name, ok: t.status !== "error", ...(Number(t.llm) ? { llm: Number(t.llm) } : {}) }));
  const isTurn = row.name === "agent.turn";
  const reply = a["agent.output.text"] != null ? text(a["agent.output.text"]) : text(row.lastModelText) || row.chatReply || "";
  let prompt = isTurn ? (a["agent.input.text"] != null ? text(a["agent.input.text"]) : row.chatPrompt ?? null) : null;
  if (isTurn && !prompt && (a["agent.input.kind"] || row.chatKind) === "checkin") prompt = "Daily check-in";
  const error = a["agent.output.error"] || (row.status === "error" ? "error" : null);
  const approvals = Array.isArray(a["agent.output.approvals"]) ? a["agent.output.approvals"] : [];
  const flags = [];
  if (error) flags.push({ kind: "error", label: error === "error" ? "error" : "error: " + String(error) });
  // A tool that failed and then succeeded later in the turn was refused (a guard
  // like create_goal's plan check) and fixed on retry: worth knowing, not an error.
  const failedAt = tools.map((t, i) => ({ t, i })).filter(x => !x.t.ok);
  const fixed = failedAt.filter(x => tools.slice(x.i + 1).some(u => u.name === x.t.name && u.ok)).map(x => x.t.name);
  const failed = failedAt.map(x => x.t.name).filter(n => !fixed.includes(n));
  if (failed.length) flags.push({ kind: "error", label: "tool failed: " + [...new Set(failed)].join(", ") });
  if (fixed.length) flags.push({ kind: "info", label: "retried: " + [...new Set(fixed)].join(", ") });
  if (isTurn && CLAIM.test(reply) && !tools.some(t => t.ok) && !approvals.length) flags.push({ kind: "warn", label: "claims an action, no tool ran" });
  if (isTurn && claimsGoalCreated(reply) && !tools.some(t => t.name === "create_goal" && t.ok)) flags.push({ kind: "warn", label: "says a goal was created; create_goal didn't succeed" });
  if (approvals.length) flags.push({ kind: "info", label: "waiting on approval" });
  return {
    traceId: row.traceId,
    name: row.name,
    kind: isTurn ? (a["agent.input.kind"] || row.chatKind || "user") : row.rootKind || "trace",
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    status: row.status,
    prompt: prompt || null,
    // Where an older turn's prompt and reply came from, so the page can say so.
    recovered: isTurn && a["agent.input.text"] == null ? (prompt ? "chat" : "none") : null,
    tools,
    llm: llmSummary(row.llmCalls),
    reply,
    flags,
    grade: row.grade || null
  };
}

export const claimsAction = reply => CLAIM.test(String(reply || ""));

// For turns with no prompt on the trace: the chat messages nearest the trace's
// start. chat: [{ role, text, t }] oldest first (userdata listChat).
export function fromChat(row, chat) {
  if (!row.startedAt || !chat.length) return {};
  const near = chat.filter(m => m.role === "user" || m.role === "checkin")
    .map(m => ({ m, d: Math.abs(m.t - row.startedAt) })).filter(x => x.d < 10000).sort((x, y) => x.d - y.d)[0]?.m;
  if (!near) return {};
  const end = row.startedAt + (row.durationMs || 0) + 10000;
  const reply = chat.find(m => m.role === "assistant" && m.t >= near.t && m.t <= end);
  return { chatPrompt: near.text || "", chatKind: near.role === "checkin" ? "checkin" : "user", chatReply: reply?.text || "" };
}
