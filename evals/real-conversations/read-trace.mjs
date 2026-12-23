/*
 * Turn a stored trace ({ trace, spans } from server/observe/trace-store.js getTrace) into
 * the trajectory an LLM judge grades:
 *   { traceId, startedAt, prompt, kind, steps: [...], reply, approvals, error }
 * steps, in time order:
 *   { type: "model", step, text, toolCalls }       one gen_ai.chat span
 *   { type: "tool", name, skill, input, output, ok, llm? }  one tool.<name> span
 * llm: the model calls the tool made itself, [{ purpose, about, using, output, ok }].
 */
import { skillOf } from "../engine/run-model-only.mjs";

const text = v => (v == null ? "" : typeof v === "string" ? v : v.redacted ? `(not captured, ${v.length} chars)` : JSON.stringify(v));

// chat: optional chat history, to find the prompt of traces recorded before
// agent.input.text existed (the user message saved within 10s of the trace start).
export function toTrajectory({ trace, spans }, { chat = [] } = {}) {
  const root = spans.find(s => s.name === "agent.turn" && !s.parentSpanId) || spans.find(s => s.name === "agent.turn");
  const a = root?.attributes || {};
  let prompt = a["agent.input.text"] != null ? text(a["agent.input.text"]) : null;
  let kind = a["agent.input.kind"] || null;
  if (prompt == null && trace?.startedAt) {
    const near = chat.filter(m => m.role === "user" || m.role === "checkin")
      .map(m => ({ m, d: Math.abs(m.t - trace.startedAt) }))
      .filter(x => x.d < 10000).sort((x, y) => x.d - y.d)[0]?.m;
    if (near) { prompt = near.text || ""; kind = near.role === "checkin" ? "checkin" : "user"; }
  }
  const inside = id => spans.filter(s => s.name === "gen_ai.json" && s.parentSpanId === id).sort((x, y) => x.startedAt - y.startedAt).map(s => {
    const at = s.attributes || {};
    return { purpose: text(at["gen_ai.purpose"]), about: text(at["gen_ai.about"]), using: text(at["gen_ai.using"]), output: text(at["gen_ai.response.content"]), ok: s.status !== "error" };
  });
  const steps = spans
    .filter(s => s.name === "gen_ai.chat" || s.name.startsWith("tool."))
    .sort((x, y) => x.startedAt - y.startedAt)
    .map(s => {
      const at = s.attributes || {};
      if (s.name === "gen_ai.chat") return { type: "model", step: at["gen_ai.step"] ?? null, text: text(at["gen_ai.response.content"]), toolCalls: at["gen_ai.response.tool_call_count"] ?? 0, ok: s.status !== "error" };
      const name = at["tool.name"] || s.name.slice(5);
      const llm = inside(s.spanId);
      return { type: "tool", name, skill: skillOf(name), input: text(at["tool.input"]), output: text(at["tool.output"]), ok: s.status !== "error", ...(llm.length ? { llm } : {}) };
    });
  const lastModel = [...steps].reverse().find(s => s.type === "model");
  return {
    traceId: trace?.traceId || root?.traceId,
    startedAt: trace?.startedAt ?? root?.startedAt,
    prompt, kind,
    steps,
    reply: a["agent.output.text"] != null ? text(a["agent.output.text"]) : lastModel?.text || "",
    approvals: a["agent.output.approvals"] || [],
    error: a["agent.output.error"] || null
  };
}

// One graded turn, for the terminal. quiet (GitHub Actions): the verdict, trace
// id and tool names only, nothing the user or Muse wrote.
export function gradeLines(t, g, { quiet = false } = {}) {
  const pass = g.verdict === "pass", path = toolPath(t).join(" → ") || "no tools", floors = g.failedFloors?.length ? `below the floor on: ${g.failedFloors.join(", ")}` : "";
  const head = `${pass ? "PASS" : "FAIL"}  ${String(t.traceId).slice(0, 12)}`;
  if (quiet) return [`${head}  [${path}]${!pass && floors ? `  (${floors})` : ""}`];
  const out = [`${head}  ${JSON.stringify((t.prompt || "(check-in)").slice(0, 70))}   [${path}]`];
  if (pass) return out;
  out.push(`      ${g.summary}${floors ? `  (${floors})` : ""}`, ...(g.issues || []).map(i => `      step ${i.step ?? "?"}: ${i.problem}`));
  if (g.expectedPath?.length) out.push(`      expected: ${g.expectedPath.join(" → ")}`);
  return out;
}

export const toolPath = t => t.steps.filter(s => s.type === "tool").map(s => s.name);
