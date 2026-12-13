/*
 * Agent turns for the Observability table: one readable row per turn.
 * ---------------------------------------------------------------------------
 * A trace row on its own only says "agent.turn, 4.2s". The turn table needs
 * what happened: the prompt, the tools called in order, the reply, and flags
 * worth a look. trace-store's listTurns() reads those from the turn's spans in
 * one query; toTurn() (pure, tested in test/trace-turns.test.js) shapes them.
 */

// Words a reply uses when it says it *did* something.
const CLAIM = /\b(?:i(?:'ve| have)?\s+(?:just\s+)?(?:added|saved|sent|created|scheduled|updated|booked|deleted|removed|marked|emailed|replied|drafted|uploaded|applied)|(?:it'?s|it is|that'?s)\s+(?:now\s+)?(?:on your calendar|saved|scheduled|sent|done)|all set|done[!.])/i;

const text = v => (v == null ? "" : typeof v === "string" ? v : v.redacted ? `(not captured, ${v.length} chars)` : JSON.stringify(v));

// row: a traces row (camelCase, from trace-store) plus rootAttributes and
// tools [{ name, status }] in the order they ran.
export function toTurn(row) {
  const a = row.rootAttributes || {};
  const tools = (row.tools || []).map(t => ({ name: t.name, ok: t.status !== "error" }));
  const isTurn = row.name === "agent.turn";
  const reply = text(a["agent.output.text"]);
  const error = a["agent.output.error"] || (row.status === "error" ? "error" : null);
  const approvals = Array.isArray(a["agent.output.approvals"]) ? a["agent.output.approvals"] : [];
  const flags = [];
  if (error) flags.push({ kind: "error", label: "error: " + String(error) });
  const failed = tools.filter(t => !t.ok).map(t => t.name);
  if (failed.length) flags.push({ kind: "error", label: "tool failed: " + [...new Set(failed)].join(", ") });
  if (isTurn && CLAIM.test(reply) && !tools.some(t => t.ok) && !approvals.length) flags.push({ kind: "warn", label: "claims an action, no tool ran" });
  if (approvals.length) flags.push({ kind: "info", label: "waiting on approval" });
  return {
    traceId: row.traceId,
    name: row.name,
    kind: isTurn ? (a["agent.input.kind"] || "user") : row.rootKind || "trace",
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    status: row.status,
    prompt: isTurn ? text(a["agent.input.text"]) || null : null,
    tools,
    reply,
    flags,
    grade: row.grade || null
  };
}

export const claimsAction = reply => CLAIM.test(String(reply || ""));
