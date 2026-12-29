/*
 * Observability viewer: a readable table of agent turns, then each turn's story.
 * ---------------------------------------------------------------------------
 * Reads back what the tracer (core/trace.js) and the backend wrote to Neon via
 * /api/trace. The table (GET /api/trace?view=turns) has one row per turn: the
 * prompt, the tools called in order, how many LLM calls it took and what for, the
 * reply, and flags worth a look (an
 * error, a failed tool, a reply that claims an action no tool backs, the eval
 * judge's grade). Opening a row lists every LLM call the turn made (Muse's own
 * steps, the ones inside tools, the automatic memory pass), then the turn as a story: prompt, each tool
 * with its real input and output and the model calls it made inside (scoring a
 * job, writing a résumé), then the reply. "Show timing" adds the span
 * waterfall with the full LLM prompt/response and token usage.
 * The claim flag is what would have exposed the "résumé — done" hallucination:
 * the claim appears in the reply while no tool.* span ran.
 */
import { $, esc } from "../../core/dom.js";
import { defineFeature, onClick } from "../../core/registry.js";
import { listTurns, getTrace } from "../../core/api.js";

let turns = [];           // last loaded table rows
let selected = null;      // open trace_id
let cache = null;         // its { trace, spans, logs }
let timing = false;       // show the waterfall for the open turn
const filter = { q: "", scope: "turns", flagged: false };

/* ---------- formatting helpers ---------- */
const ms = n => (n == null ? "—" : n < 1 ? "<1ms" : n < 1000 ? Math.round(n) + "ms" : (n / 1000).toFixed(2) + "s");
const when = t => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const kindClass = k => "k-" + String(k || "internal").replace(/[^a-z]/gi, "");
const statusDot = s => `<span class="dot ${s === "error" ? "err" : "ok"}" title="${esc(s || "ok")}"></span>`;
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

// Attributes worth surfacing inline on a span row, in a readable order.
const BIG_ATTRS = ["gen_ai.prompt", "gen_ai.response.content", "tool.input", "tool.output", "db.statement"];

function attrValue(v) {
  if (v == null) return "";
  if (typeof v === "object") {
    // The tracer stores redacted content as { redacted:true, length } — show that.
    if (v.redacted) return `(redacted, ${v.length} chars)`;
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return String(v);
}

/* ---------- the table ---------- */
const toolChips = tools => tools.length
  ? tools.map(t => `<span class="obs-tool${t.ok ? "" : " bad"}" title="${t.ok ? "" : "failed"}">${esc(t.name)}</span>${t.llm ? `<span class="obs-llm" title="Model calls made inside this tool">+${t.llm} LLM</span>` : ""}`).join(`<span class="obs-arrow">→</span>`)
  : `<span class="muted">no tools</span>`;

const num = n => Number(n || 0).toLocaleString();
const llmCell = l => l?.count
  ? `<b>${l.count}</b> <span class="muted">${num(l.input + l.output)} tokens</span>${l.failed ? ` <span class="obs-flag error">${l.failed} failed</span>` : ""}
      <div class="muted">${l.by.map(b => esc(b.label) + (b.n > 1 ? " ×" + b.n : "")).join(" · ")}</div>`
  : `<span class="muted">none</span>`;

function flagChips(t) {
  const chips = t.flags.map(f => `<span class="obs-flag ${esc(f.kind)}">${esc(f.label)}</span>`);
  if (t.grade) chips.push(`<span class="obs-flag ${t.grade.verdict === "pass" ? "good" : "warn"}" title="${esc(t.grade.summary)}">judge: ${esc(t.grade.verdict)}</span>`);
  return chips.join("");
}

function visible() {
  const q = filter.q.toLowerCase();
  return turns.filter(t =>
    (filter.scope === "all" || t.name === "agent.turn") &&
    (!filter.flagged || t.flags.length || t.grade?.verdict === "fail") &&
    (!q || [t.prompt, t.reply, t.name, ...t.tools.map(x => x.name), ...(t.llm?.by || []).map(x => x.label)].some(v => String(v || "").toLowerCase().includes(q))));
}

function turnRow(t) {
  const on = t.traceId === selected;
  const prompt = t.prompt != null ? clip(t.prompt, 140) : t.name === "agent.turn" ? null : t.name;
  const sub = t.kind !== "user" ? `<span class="obs-kind">${esc(t.kind)}</span>` : "";
  return `<tr class="obs-tr${on ? " on" : ""}${t.flags.some(f => f.kind === "error") ? " has-err" : ""}" data-obs-trace="${esc(t.traceId)}" tabindex="0">
      <td class="obs-when">${esc(when(t.startedAt))}<div class="muted">${ms(t.durationMs)}</div></td>
      <td class="obs-prompt">${sub}${prompt ? esc(prompt) : `<span class="muted" title="Turns traced before Nov 26 don't record their prompt, and no chat message matched this one">prompt not recorded</span>`}${t.recovered === "chat" ? `<span class="obs-src" title="This older turn didn't record its prompt; it's the chat message sent when the turn started">from chat</span>` : ""}</td>
      <td class="obs-tools">${toolChips(t.tools)}</td>
      <td class="obs-llm-col">${llmCell(t.llm)}</td>
      <td class="obs-reply">${t.reply ? esc(clip(t.reply, 180)) : `<span class="muted">—</span>`}</td>
      <td class="obs-flags-col">${flagChips(t)}</td>
    </tr>${on ? `<tr class="obs-open"><td colspan="6"><div class="obs-detail" id="obsDetail"></div></td></tr>` : ""}`;
}

function renderTable() {
  const el = $("obsList");
  if (!el) return;
  if (!turns.length) { el.innerHTML = `<p class="empty">No traces yet. Send a chat message, then refresh.</p>`; return; }
  const rows = visible();
  el.innerHTML = `<table class="obs-table">
    <thead><tr><th>When</th><th>Prompt</th><th>Tools called</th><th>LLM calls</th><th>Reply</th><th>Flags</th></tr></thead>
    <tbody>${rows.map(turnRow).join("") || `<tr><td colspan="6" class="empty">Nothing matches these filters.</td></tr>`}</tbody>
  </table>`;
  renderDetail();
}

async function loadList() {
  $("obsNote").textContent = "Loading…";
  try {
    turns = await listTurns(100);
    const n = turns.filter(t => t.name === "agent.turn").length;
    $("obsNote").textContent = turns.length ? `${n} agent turns · ${turns.length} traces` : "";
    if (selected && !turns.some(t => t.traceId === selected)) { selected = null; cache = null; }
    renderTable();
  } catch (e) {
    turns = [];
    $("obsList").innerHTML = "";
    $("obsNote").textContent = e?.message === "Request failed (404)" ? "Tracing endpoint not found." : "Couldn't load traces. Is the database configured?";
  }
}

/* ---------- model calls (gen_ai.* spans) ---------- */
const tokens = at => (at["gen_ai.usage.input_tokens"] != null ? `${Number(at["gen_ai.usage.input_tokens"]).toLocaleString()} in / ${at["gen_ai.usage.output_tokens"] != null ? Number(at["gen_ai.usage.output_tokens"]).toLocaleString() : "?"} out tokens` : "");
// The answer in one line: its summary, or the first ratings, or its start.
function gist(answer) {
  try {
    const j = JSON.parse(String(answer).replace(/^\s*```(?:json)?|```\s*$/g, ""));
    const ratings = j.scores && Object.entries(j.scores).map(([k, v]) => `${k} ${v}`).join(" · ");
    if (ratings || j.summary) return [ratings, j.summary].filter(Boolean).join(" — ");
    if (Array.isArray(j.themes)) return j.themes.map(t => `${[].concat(t.titles || []).join(" / ")}: ${[].concat(t.domains || []).join(", ")}`).join("; ");
    if (Array.isArray(j.facts)) return j.facts.length ? j.facts.join("; ") : "nothing new";
  } catch (_) { /* not JSON (or cut off): show its start */ }
  return clip(answer, 160);
}
// What a call was for: a one-shot question says so itself; a chat step is Muse
// deciding what to do next (and which tools it picked, on turns that record them).
function purposeOf(s) {
  const at = s.attributes || {};
  if (at["gen_ai.purpose"]) return attrValue(at["gen_ai.purpose"]);
  if (s.name !== "gen_ai.chat") return "Model call";
  const n = at["gen_ai.response.tool_call_count"] || 0, names = at["gen_ai.response.tool_calls"];
  if (s.status === "error") return "Muse thinks";
  return !n ? "Muse answers" : Array.isArray(names) && names.length ? "Muse calls " + names.join(", ") : `Muse calls ${n} tool${n === 1 ? "" : "s"}`;
}
function llmCall(s, where = "") {
  const at = s.attributes || {}, bad = s.status === "error";
  const meta = [at["gen_ai.request.model"], ms(s.durationMs), tokens(at)].filter(Boolean).join(" · ");
  const answer = attrValue(at["gen_ai.response.content"]);
  return `<details class="obs-call${bad ? " bad" : ""}">
    <summary><b>${esc(purposeOf(s))}</b>${where ? ` <span class="obs-where">${esc(where)}</span>` : ""}${at["gen_ai.about"] ? ` ${esc(attrValue(at["gen_ai.about"]))}` : ""} <span class="muted">${esc(meta)}</span>${bad ? ` <span class="obs-flag error">failed${s.statusMessage ? ": " + esc(clip(s.statusMessage, 120)) : ""}</span>` : ""}
      ${answer ? `<div class="obs-gist">${esc(gist(answer))}</div>` : ""}</summary>
    ${at["gen_ai.using"] ? `<p class="note">Read: ${esc(attrValue(at["gen_ai.using"]))}</p>` : ""}
    <div class="obs-io"><div class="ak">Prompt${at["gen_ai.request.message_count"] ? ` · ${esc(at["gen_ai.request.message_count"])} messages sent` : ""}</div><pre>${esc(attrValue(at["gen_ai.prompt"]) || (s.name === "gen_ai.chat" ? "Not recorded: turns before Dec 29 didn't save this." : "—"))}</pre></div>
    <div class="obs-io"><div class="ak">Answer</div><pre>${esc(answer || (at["gen_ai.response.tool_call_count"] ? "(no text, only tool calls)" : "—"))}</pre></div>
  </details>`;
}
function llmCalls(calls) {
  if (!calls.length) return "";
  const sum = k => calls.reduce((n, s) => n + (Number(s.attributes?.[k]) || 0), 0);
  const total = sum("gen_ai.usage.input_tokens") ? ` · ${tokens({ "gen_ai.usage.input_tokens": sum("gen_ai.usage.input_tokens"), "gen_ai.usage.output_tokens": sum("gen_ai.usage.output_tokens") })} in total` : "";
  return `<div class="obs-calls"><div class="ak">${calls.length} LLM call${calls.length === 1 ? "" : "s"} inside this tool<span class="muted">${esc(total)}</span></div>${calls.map(s => llmCall(s)).join("")}</div>`;
}
// Every model call the message caused, in order, wherever it was made.
function allCalls(spans) {
  const calls = spans.filter(s => ["gen_ai.chat", "gen_ai.json", "gen_ai.generate"].includes(s.name)).sort((x, y) => x.startedAt - y.startedAt);
  if (!calls.length) return `<div class="obs-all"><h4>No LLM calls</h4><p class="note">Muse handled this one in code, without asking a model.</p></div>`;
  const byId = new Map(spans.map(s => [s.spanId, s]));
  const where = s => {
    if (s.attributes?.["gen_ai.purpose"] === "Find facts to remember") return "auto memory";
    for (let p = byId.get(s.parentSpanId), i = 0; p && i < 20; p = byId.get(p.parentSpanId), i++)
      if (String(p.name).startsWith("tool.")) return "inside " + (p.attributes?.["tool.name"] || p.name.slice(5));
    return s.name === "gen_ai.json" ? "workflow" : "";
  };
  const sum = k => calls.reduce((n, s) => n + (Number(s.attributes?.[k]) || 0), 0);
  const total = tokens({ "gen_ai.usage.input_tokens": sum("gen_ai.usage.input_tokens"), "gen_ai.usage.output_tokens": sum("gen_ai.usage.output_tokens") });
  return `<div class="obs-all"><h4>${calls.length} LLM call${calls.length === 1 ? "" : "s"} <span class="muted">${esc(total)}</span></h4>
    <ol>${calls.map(s => `<li>${llmCall(s, where(s))}</li>`).join("")}</ol></div>`;
}

/* ---------- the open turn: story first, timing on request ---------- */
function story(spans) {
  const root = spans.find(s => s.name === "agent.turn" && !s.parentSpanId) || spans.find(s => s.name === "agent.turn") || {};
  const a = root.attributes || {};
  const byTime = (x, y) => x.startedAt - y.startedAt;
  const toolIds = new Set(spans.filter(s => String(s.name).startsWith("tool.")).map(s => s.spanId));
  const inner = [...spans].filter(s => s.name === "gen_ai.json").sort(byTime);
  // A model call no tool made (the memory pass after the reply) is its own step.
  const steps = [...spans].filter(s => s.name === "gen_ai.chat" || String(s.name).startsWith("tool.") || (s.name === "gen_ai.json" && !toolIds.has(s.parentSpanId))).sort(byTime);
  const row = turns.find(t => t.traceId === root.traceId);
  const prompt = a["agent.input.text"] != null ? attrValue(a["agent.input.text"]) : row?.prompt ?? null;
  const reply = a["agent.output.text"] != null ? attrValue(a["agent.output.text"])
    : attrValue([...steps].reverse().find(s => s.name === "gen_ai.chat" && s.attributes?.["gen_ai.response.content"])?.attributes?.["gen_ai.response.content"]) || row?.reply || "";
  const items = steps.map(s => {
    const at = s.attributes || {};
    if (s.name === "gen_ai.chat") {
      const n = at["gen_ai.response.tool_call_count"] || 0;
      const tok = at["gen_ai.usage.input_tokens"] != null ? ` · ${at["gen_ai.usage.input_tokens"]} in / ${at["gen_ai.usage.output_tokens"] ?? "?"} out tokens` : "";
      return `<li class="obs-step model">Muse thinks${n ? ` and calls ${n} tool${n > 1 ? "s" : ""}` : " and answers"} <span class="muted">${ms(s.durationMs)}${esc(tok)}</span></li>`;
    }
    if (s.name === "gen_ai.json") return `<li class="obs-step">${llmCall(s)}</li>`;
    const name = at["tool.name"] || s.name.slice(5);
    const bad = s.status === "error";
    return `<li class="obs-step tool${bad ? " bad" : ""}">
      <div class="obs-step-h"><span class="obs-tool${bad ? " bad" : ""}">${esc(name)}</span>${bad ? `<span class="obs-flag error">failed${s.statusMessage ? ": " + esc(clip(s.statusMessage, 120)) : ""}</span>` : ""}<span class="muted">${ms(s.durationMs)}</span></div>
      <div class="obs-io"><div class="ak">Input</div><pre>${esc(attrValue(at["tool.input"]) || "—")}</pre></div>
      ${llmCalls(inner.filter(j => j.parentSpanId === s.spanId))}
      <div class="obs-io"><div class="ak">Output</div><pre>${esc(attrValue(at["tool.output"]) || "—")}</pre></div>
    </li>`;
  }).join("");
  const approvals = Array.isArray(a["agent.output.approvals"]) ? a["agent.output.approvals"] : [];
  return `<div class="obs-story">
    ${prompt != null ? `<div class="obs-bubble user"><div class="ak">${esc(a["agent.input.kind"] === "checkin" ? "Check-in" : "Prompt")}</div>${esc(prompt)}</div>` : ""}
    ${items ? `<ol class="obs-steps">${items}</ol>` : `<p class="empty">No model or tool steps on this trace.</p>`}
    ${approvals.length ? `<p class="note">Waiting on your approval: ${approvals.map(x => esc(x.tool)).join(", ")}</p>` : ""}
    ${reply ? `<div class="obs-bubble muse"><div class="ak">Reply</div>${esc(reply)}</div>` : ""}
    ${a["agent.output.error"] ? `<div class="attr-big err"><div class="ak">error</div><pre>${esc(attrValue(a["agent.output.error"]))}</pre></div>` : ""}
  </div>`;
}

// Lay spans out as a waterfall relative to the root's start/duration.
function waterfall(spans, root) {
  const t0 = root.startedAt;
  const total = Math.max(1, root.durationMs || (root.endedAt - root.startedAt) || 1);
  const byId = new Map(spans.map(s => [s.spanId, s]));
  const depth = s => { let d = 0, cur = s; while (cur && cur.parentSpanId && byId.get(cur.parentSpanId)) { d++; cur = byId.get(cur.parentSpanId); if (d > 20) break; } return d; };
  const ordered = [...spans].sort((a, b) => a.startedAt - b.startedAt);
  return ordered.map(s => {
    const left = Math.max(0, Math.min(100, ((s.startedAt - t0) / total) * 100));
    const width = Math.max(0.5, Math.min(100 - left, ((s.durationMs || 0) / total) * 100));
    return `<div class="span-row" style="padding-left:${depth(s) * 16}px">
      <div class="span-head">${statusDot(s.status)}<span class="span-name ${kindClass(s.kind)}">${esc(s.name)}</span><span class="span-dur">${ms(s.durationMs)}</span></div>
      <div class="span-bar"><span class="bar ${kindClass(s.kind)}" style="left:${left}%;width:${width}%"></span></div>
      ${spanDetail(s)}
    </div>`;
  }).join("");
}

function spanDetail(s) {
  const attrs = s.attributes || {};
  const big = BIG_ATTRS.filter(k => attrs[k] != null).map(k =>
    `<div class="attr-big"><div class="ak">${esc(k)}</div><pre>${esc(attrValue(attrs[k]))}</pre></div>`).join("");
  const small = Object.entries(attrs).filter(([k]) => !BIG_ATTRS.includes(k))
    .map(([k, v]) => `<span class="chip"><b>${esc(k)}</b> ${esc(attrValue(v))}</span>`).join("");
  const events = (s.events || []).map(e => `<span class="chip ev">${esc(e.name)}${e.attributes && e.attributes.names ? " · " + esc(String(e.attributes.names)) : ""}</span>`).join("");
  const err = s.status === "error" && s.statusMessage ? `<div class="attr-big err"><div class="ak">error</div><pre>${esc(s.statusMessage)}</pre></div>` : "";
  if (!big && !small && !events && !err) return "";
  return `<div class="span-attrs">${err}${big}${small ? `<div class="chips">${small}</div>` : ""}${events ? `<div class="chips">${events}</div>` : ""}</div>`;
}

function renderDetail() {
  const el = $("obsDetail");
  if (!el) return;
  if (!cache) { el.innerHTML = `<p class="empty">Loading trace…</p>`; return; }
  const { trace, spans } = cache;
  if (!trace) { el.innerHTML = `<p class="empty">Trace not found.</p>`; return; }
  const root = spans.find(s => !s.parentSpanId) || spans[0] || trace;
  const hasTools = spans.some(s => String(s.name).startsWith("tool."));
  const row = turns.find(t => t.traceId === trace.traceId);
  const grade = row?.grade ? `<div class="obs-grade ${row.grade.verdict === "pass" ? "good" : "warn"}"><b>Eval judge: ${esc(row.grade.verdict)}</b>${row.grade.authorVerdict ? ` · you: ${esc(row.grade.authorVerdict)}` : ""}<div>${esc(row.grade.summary)}</div></div>` : "";
  el.innerHTML = `<div class="obs-dh">
      <div><h3>${esc(trace.name)}</h3><span class="rk">${esc(trace.rootKind || "")}</span> · ${esc(when(trace.startedAt))} · ${ms(trace.durationMs)} · <span class="mono">${esc(trace.traceId)}</span></div>
      <div class="obs-flags">${statusDot(trace.status)} ${spans.length} spans · ${hasTools ? "ran tools" : "no tool calls"}</div>
    </div>
    ${grade}
    ${allCalls(spans)}
    <h4 class="obs-h">Step by step</h4>
    ${story(spans)}
    <div class="obs-timing"><button class="btn small" data-obs-timing="1">${timing ? "Hide timing" : "Show timing"}</button></div>
    ${timing ? `<div class="waterfall">${waterfall(spans, root)}</div>` : ""}`;
}

async function openTrace(id) {
  if (selected === id) { selected = null; cache = null; renderTable(); return; }
  selected = id; cache = null; timing = false;
  renderTable();
  try { cache = await getTrace(id); }
  catch (e) { cache = { trace: null, spans: [] }; }
  if (selected === id) renderDetail();
}

onClick("obsRefresh", () => loadList());
onClick("obsTiming", () => { timing = !timing; renderDetail(); });
onClick("obsFlagged", () => { filter.flagged = !filter.flagged; $("obsFlaggedBtn")?.setAttribute("aria-pressed", String(filter.flagged)); renderTable(); });
document.addEventListener("input", e => {
  if (e.target.id === "obsSearch") { filter.q = e.target.value; renderTable(); }
});
document.addEventListener("change", e => {
  if (e.target.id === "obsScope") { filter.scope = e.target.value; renderTable(); }
});
// Rows open with the keyboard too.
document.addEventListener("keydown", e => {
  const tr = e.target.closest?.("tr[data-obs-trace]");
  if (tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openTrace(tr.dataset.obsTrace); }
});
// Rows are <tr>, not buttons, so the shared button delegate doesn't see them.
document.addEventListener("click", e => {
  if (e.target.closest("button, a, pre, .obs-detail")) return;
  const tr = e.target.closest("tr[data-obs-trace]");
  if (tr) openTrace(tr.dataset.obsTrace);
});

defineFeature({
  id: "observability",
  render() {},                 // list is populated on show / refresh, not on every state change
  onShow() { loadList(); }
});
