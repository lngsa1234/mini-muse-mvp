/*
 * Eval scoreboard: how Muse is doing on its evals, over time.
 * ---------------------------------------------------------------------------
 * Reads what the eval runs saved to Neon (server/eval-store.js) through
 * /api/trace?view=evals:
 *   - trajectory tier: real turns graded from their traces by the LLM judge
 *     (npm run evals:traces, daily in CI): pass rate by day, judge scores per
 *     dimension, pass rate per skill, the worst turns this week
 *   - golden / smoke / judged / older checks (npm run evals, on agent PRs):
 *     latest pass rate per tier, and per run what newly failed or got fixed
 *   - the judge checked against you: give your own pass/fail on any result
 *     and the agreement rate updates
 * Each result keeps a snapshot of the trajectory, so it still opens after the
 * trace itself is purged.
 */
import { $, esc } from "../../core/dom.js";
import { defineFeature, onClick } from "../../core/registry.js";
import { evalScoreboard, evalRun, evalVerdict, evalGrade } from "../../core/api.js";

let board = null;       // last scoreboard
let run = null;         // open run { run, results, previousRunId }
let openResult = null;  // id of the expanded result
let allRuns = false;    // show every run, not just the latest

const TIER_LABEL = { trajectory: "Trajectory", golden: "Golden", smoke: "Smoke", plan: "Plan evals", planning: "Planning (real goals)", judged: "Author-judged", product: "Product checks", general: "General checks" };
const pct = r => (r == null ? "—" : Math.round(r * 100) + "%");
const when = t => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const short = s => (s ? String(s).slice(0, 7) : "");
const delta = (now, before, unit = "pts", scale = 100) => {
  if (now == null || before == null) return "";
  const d = (now - before) * scale;
  const r = Math.round(d * 10) / 10;
  if (!r) return `<span class="ev-delta">no change</span>`;
  return `<span class="ev-delta ${r > 0 ? "up" : "down"}">${r > 0 ? "▲" : "▼"} ${Math.abs(r)} ${unit}</span>`;
};

/* ---------- tiles ---------- */
function tiles(b) {
  const t = b.trajectory;
  const tier = name => b.tiers.find(x => x.tier === name);
  const tile = (label, value, sub, extra = "") => `<div class="ev-tile"><div class="ev-k">${esc(label)}</div><div class="ev-v">${value}</div><div class="ev-sub">${sub}</div>${extra}</div>`;
  const tierTile = name => {
    const x = tier(name);
    return x ? tile(TIER_LABEL[name], pct(x.rate), `${x.latest.passed}/${x.latest.total} · ${esc(when(x.latest.startedAt))}`, delta(x.rate, x.previousRate))
      : tile(TIER_LABEL[name], "—", "no runs yet");
  };
  const a = b.agreement;
  return `<div class="ev-tiles">
    ${tile("Trajectory, last 7 days", pct(t.week.rate), `${t.week.passed}/${t.week.total} real turns passed`, delta(t.week.rate, t.priorWeek.rate))}
    ${tierTile("golden")}
    ${tierTile("smoke")}
    ${tierTile("plan")}
    ${tile("Judge agrees with you", pct(a.rate), a.reviewed ? `on ${a.agreed}/${a.reviewed} you reviewed` : "review a few turns below",
      a.judgePassedAuthorFailed ? `<span class="ev-delta down">${a.judgePassedAuthorFailed} passed that you failed</span>` : "")}
    ${tile("Waiting for your review", String(b.pendingReview), "graded turns and judged replies, last 7 days")}
  </div>`;
}

/* ---------- trend: daily trajectory pass rate (one series, so no legend) ---------- */
function trendChart(points) {
  if (!points.length) return `<p class="empty">No graded turns yet. Press <b>Grade new turns</b> above to have the judge grade this week's real turns.</p>`;
  const W = 640, H = 180, L = 36, R = 40, T = 10, B = 24;
  const x = i => L + (points.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (points.length - 1));
  const y = r => T + (1 - r) * (H - T - B);
  const grid = [0, 0.5, 1].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="ev-grid"/><text x="${L - 6}" y="${y(v) + 4}" class="ev-axis" text-anchor="end">${v * 100}%</text>`).join("");
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.rate).toFixed(1)}`).join("");
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  const xl = points.map((p, i) => (i % labelEvery === 0 || i === points.length - 1)
    ? `<text x="${x(i)}" y="${H - 6}" class="ev-axis" text-anchor="middle">${esc(p.day.slice(5))}</text>` : "").join("");
  const dots = points.map((p, i) => `<g class="ev-pt"><rect x="${x(i) - 14}" y="${T}" width="28" height="${H - T - B}" class="ev-hit"/>
      <circle cx="${x(i)}" cy="${y(p.rate)}" r="4" class="ev-dot"/>
      <title>${esc(p.day)}: ${pct(p.rate)} (${p.passed}/${p.total} turns passed)</title></g>`).join("");
  const last = points.at(-1);
  return `<svg class="ev-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Trajectory pass rate by day, latest ${pct(last.rate)}">
    ${grid}${xl}<path d="${path}" class="ev-line"/>${dots}
    <text x="${x(points.length - 1) + 8}" y="${y(last.rate) + 4}" class="ev-endlabel">${pct(last.rate)}</text>
  </svg>`;
}

/* ---------- meters: judge dimensions and skills ---------- */
function dimensionRows(dims) {
  if (!dims.length) return `<p class="empty">No judge scores yet.</p>`;
  return dims.map(d => `<div class="ev-meter">
    <span class="ev-name">${esc(d.name.replace("_", " "))}</span>
    <span class="ev-track"><span class="ev-fill${d.now != null && d.now <= 3 ? " low" : ""}" style="width:${d.now == null ? 0 : ((d.now - 1) / 4) * 100}%"></span></span>
    <span class="ev-num">${d.now ?? "—"}</span>${delta(d.now, d.before, "", 1)}
  </div>`).join("");
}

function skillRows(skills) {
  if (!skills.length) return `<p class="empty">No graded turns in the last 7 days.</p>`;
  return skills.map(s => `<div class="ev-meter">
    <span class="ev-name">${esc(s.skill)}</span>
    <span class="ev-track"><span class="ev-fill${s.rate < 0.8 ? " low" : ""}" style="width:${(s.rate ?? 0) * 100}%"></span></span>
    <span class="ev-num">${pct(s.rate)}</span><span class="ev-delta">${s.passed}/${s.total}</span>
  </div>`).join("");
}

/* ---------- planning: real goals this week, and the plan evals ---------- */
function planningCard(p) {
  if (!p) return "";
  const w = p.week, b = p.priorWeek;
  const pctOrDash = v => (v == null ? "—" : Math.round(v * 100) + "%");
  const metric = (label, now, before, help, asPct = true) => `<div class="ev-meter" title="${esc(help)}">
    <span class="ev-name">${esc(label)}</span>
    <span class="ev-track"><span class="ev-fill${now != null && (asPct ? now : now / 100) < 0.8 ? " low" : ""}" style="width:${now == null ? 0 : (asPct ? now : now / 100) * 100}%"></span></span>
    <span class="ev-num">${asPct ? pctOrDash(now) : now == null ? "—" : Math.round(now) + "%"}</span>${delta(asPct ? now : now / 100, asPct ? before : before == null ? null : before / 100)}
  </div>`;
  const evals = p.evals ? `<button class="btn small" data-ev-run="${esc(p.evals.runId)}">Plan evals: ${p.evals.passed}/${p.evals.total} · ${esc(when(p.evals.startedAt))}</button>` : `<span class="note">No plan eval runs yet (npm run evals -- --plan).</span>`;
  const recent = p.recent.length ? p.recent.map(r => `<button class="ev-row" data-ev-open="${esc(r.runId + "|" + r.id)}">
      <div class="r1"><span class="dot ${r.verdict === "pass" ? "ok" : "err"}"></span><span class="nm">${esc(r.prompt || "(no prompt)")}</span><span class="tm">${esc(when(r.startedAt))}</span></div>
      <div class="r2">${esc(r.summary || "")}</div></button>`).join("") : "";
  return `<section class="ev-card"><div class="ev-head"><h3>Planning</h3><span class="note">${w.goals ? `${w.goals} goal${w.goals === 1 ? "" : "s"} created in the last 7 days` : "no goals created in the last 7 days"}</span>${evals}</div>
    ${metric("Facts first", w.gatheredFirst, b.gatheredFirst, "plan_context ran before create_goal")}
    ${metric("Saved first try", w.firstTry, b.firstTry, "create_goal accepted the plan on its first call")}
    ${metric("Muse's steps", w.museShare, b.museShare, "share of plan steps Muse's tools do itself", false)}
    ${metric("Started right away", w.started, b.started, "a working tool ran after the goal was created")}
    ${recent}
  </section>`;
}

/* ---------- worst turns and runs ---------- */
const scoreChips = scores => Object.entries(scores || {}).map(([k, v]) => `<span class="chip${v <= 2 ? " bad" : ""}"><b>${esc(k.replace("_", " "))}</b> ${esc(v)}</span>`).join("");

function worstList(worst) {
  if (!worst.length) return `<p class="empty">No failing turns in the last 7 days.</p>`;
  return worst.map(w => `<button class="ev-row" data-ev-open="${esc(w.runId + "|" + w.id)}">
    <div class="r1"><span class="dot err"></span><span class="nm">${esc(w.prompt || "(no prompt)")}</span><span class="tm">${esc(when(w.startedAt))}</span></div>
    <div class="r2">${esc(w.summary || "")}</div>
    <div class="chips">${scoreChips(w.scores)}${w.authorVerdict ? `<span class="chip ev">you: ${esc(w.authorVerdict)}</span>` : ""}</div>
  </button>`).join("");
}

function runRows(runs) {
  if (!runs.length) return `<p class="empty">No eval runs saved yet. Press <b>Grade new turns</b> above, or add the DATABASE_URL and OPENAI_API_KEY secrets to the GitHub repository so the daily Trace evals job saves its runs.</p>`;
  const shown = allRuns ? runs : runs.slice(0, 10);
  const more = runs.length > shown.length ? `<button class="btn small" data-ev-all-runs="1">Show all ${runs.length} runs</button>` : "";
  return `<table class="ev-table"><thead><tr><th>When</th><th>Tier</th><th>Where</th><th>Passed</th><th></th></tr></thead><tbody>
    ${shown.map(r => `<tr class="${run?.run.runId === r.runId ? "on" : ""}">
      <td>${esc(when(r.startedAt))}</td>
      <td>${esc(TIER_LABEL[r.tier] || r.tier)}</td>
      <td class="mono">${esc(r.source || "")}${r.gitRef ? " · " + esc(r.gitRef) : ""}${r.gitSha ? " · " + esc(short(r.gitSha)) : ""}</td>
      <td class="mono">${r.total ? `${r.passed}/${r.total} · ${pct(r.passed / r.total)}` : r.tier === "judged" ? "awaiting review" : "—"}</td>
      <td><button class="btn small" data-ev-run="${esc(r.runId)}">Open</button></td>
    </tr>`).join("")}
  </tbody></table>${more}`;
}

/* ---------- one run ---------- */
const CHANGE = { new_fail: ["newly failing", "bad"], fixed: ["fixed", "good"], new: ["new case", ""] };

function resultRow(r) {
  const tier = run.run.tier;
  const status = r.verdict === "pass" ? "ok" : r.verdict === "fail" ? "err" : "wait";
  const change = r.change && CHANGE[r.change] ? `<span class="ev-badge ${CHANGE[r.change][1]}">${CHANGE[r.change][0]}</span>` : "";
  const open = openResult === r.id;
  return `<div class="ev-result${open ? " open" : ""}">
    <button class="ev-row" data-ev-result="${esc(r.id)}">
      <div class="r1"><span class="dot ${status}"></span><span class="nm">${esc(r.prompt || r.caseId)}</span>${change}<span class="tm">${esc(r.verdict)}</span></div>
      <div class="r2 mono">${esc(r.toolPath.join(" → ") || "no tools")}</div>
    </button>
    ${open ? resultDetail(r, tier) : ""}
  </div>`;
}

function resultDetail(r, tier) {
  const snap = r.snapshot || {};
  const steps = (snap.steps || []).map((s, i) => s.type === "tool"
    ? `<li><b class="mono">${esc(s.name)}</b> <span class="muted">[${esc(s.skill)}]</span>${s.ok === false ? ` <span class="ev-badge bad">failed</span>` : ""}
        <pre>in:  ${esc(String(s.input || "").slice(0, 600))}\nout: ${esc(String(s.output || "").slice(0, 900))}</pre></li>`
    : `<li class="muted">model ${s.toolCalls ? `→ ${esc(s.toolCalls)} tool call(s)` : "answered"}</li>`).join("");
  const calls = !steps && snap.calls ? snap.calls.map(c => `<li><b class="mono">${esc(c.name)}</b><pre>${esc(JSON.stringify(c.input || {}).slice(0, 600))}</pre></li>`).join("") : "";
  const rubric = (snap.rubric || []).map(l => `<li>${esc(l)}</li>`).join("");
  const mine = r.authorVerdict;
  const ask = tier === "judged" ? "Your grade" : tier === "trajectory" ? "Your verdict (checks the judge)" : "";
  const plan = (snap.plan || []).length ? `<div class="ev-k">Plan</div><ol class="ev-plan">${snap.plan.map(s => `<li>${esc(s.text || s)}${s.owner ? ` <span class="ev-badge ${s.owner === "user" ? "" : "good"}">${s.owner === "user" ? "you" + (s.why ? ": " + esc(s.why.replace("_", " ")) : "") : "Muse: " + esc((s.tools || []).join(", "))}</span>` : ""}${s.done_when || s.doneWhen ? `<div class="muted">done when ${esc(s.done_when || s.doneWhen)}</div>` : ""}</li>`).join("")}</ol>` : "";
  return `<div class="ev-detail">
    ${r.summary ? `<p><b>${tier === "trajectory" ? "Judge" : "Why"}:</b> ${esc(r.summary)}</p>` : ""}
    ${Object.keys(r.scores || {}).length ? `<div class="chips">${scoreChips(r.scores)}</div>` : ""}
    ${(r.issues || []).length && r.issues.map(i => i.problem).join("; ") !== r.summary ? `<ul class="ev-issues">${r.issues.map(i => `<li>${i.step != null ? `step ${esc(i.step)}: ` : ""}${esc(i.problem)}</li>`).join("")}</ul>` : ""}
    ${r.expectedPath?.length ? `<p class="mono"><b>expected:</b> ${esc(r.expectedPath.join(" → "))}<br><b>actual:</b> ${esc(r.toolPath.join(" → ") || "no tools")}</p>` : ""}
    ${rubric ? `<div class="ev-k">Rubric</div><ul>${rubric}</ul>` : ""}
    ${plan}
    ${steps || calls ? `<div class="ev-k">Trajectory</div><ol class="ev-steps">${steps || calls}</ol>` : ""}
    ${snap.reply ? `<div class="ev-k">${snap.reference ? "Mini Muse's reply" : "Reply"}</div><pre class="ev-reply">${esc(snap.reply)}</pre>` : ""}
    ${snap.reference ? `<div class="ev-k">Reference answer (the bar to meet)</div><pre class="ev-reply">${esc(snap.reference)}</pre>` : ""}
    ${tier === "trajectory" ? `<p class="note">Trace <span class="mono">${esc(r.caseId)}</span> (open it in Observability while it's kept)</p>` : ""}
    ${ask ? `<div class="ev-verdict"><span>${ask}:</span>
      <button class="btn small${mine === "pass" ? " primary" : ""}" data-ev-pass="${esc(r.id)}">Pass</button>
      <button class="btn small${mine === "fail" ? " primary" : ""}" data-ev-fail="${esc(r.id)}">Fail</button>
      ${mine ? `<span class="note">saved${r.authorNote ? ": " + esc(r.authorNote) : ""}</span>` : ""}</div>` : ""}
  </div>`;
}

function renderRun() {
  const el = $("evRunDetail");
  if (!el) return;
  if (!run) { el.innerHTML = ""; return; }
  const order = { new_fail: 0, fixed: 2 };
  const results = [...run.results].sort((a, b) =>
    (order[a.change] ?? 1) - (order[b.change] ?? 1) || (a.verdict === "fail" ? 0 : a.verdict === "pending" ? 1 : 2) - (b.verdict === "fail" ? 0 : b.verdict === "pending" ? 1 : 2));
  const r = run.run;
  const newFails = run.results.filter(x => x.change === "new_fail").length, fixed = run.results.filter(x => x.change === "fixed").length;
  el.innerHTML = `<section class="ev-card">
    <div class="ev-head"><h3>${esc(TIER_LABEL[r.tier] || r.tier)} run · ${esc(when(r.startedAt))}</h3>
      <span class="note">${r.total ? `${r.passed}/${r.total} passed` : ""}${r.judgeModel ? " · judge " + esc(r.judgeModel) : r.model ? " · " + esc(r.model) : ""}${r.gitSha ? " · " + esc(short(r.gitSha)) : ""}</span>
      <button class="btn small" data-ev-close="1">Close</button></div>
    ${run.previousRunId ? `<p class="note">Against the previous ${esc(r.tier)} run: ${newFails} newly failing, ${fixed} fixed.</p>` : ""}
    ${results.map(resultRow).join("")}
  </section>`;
}

/* ---------- page ---------- */
function render() {
  const el = $("evBoard");
  if (!el || !board) return;
  el.innerHTML = `${tiles(board)}
    <section class="ev-card"><div class="ev-head"><h3>Trajectory pass rate by day</h3><span class="note">real turns graded by the LLM judge, last ${board.days} days</span></div>${trendChart(board.trend)}</section>
    <div class="ev-two">
      <section class="ev-card"><div class="ev-head"><h3>Judge scores</h3><span class="note">1–5, last 7 days vs the week before</span></div>${dimensionRows(board.dimensions)}</section>
      <section class="ev-card"><div class="ev-head"><h3>Pass rate by skill</h3><span class="note">last 7 days, weakest first</span></div>${skillRows(board.skills)}</section>
    </div>
    ${planningCard(board.planning)}
    <section class="ev-card"><div class="ev-head"><h3>Worst turns this week</h3><span class="note">failures, lowest scores first</span></div>${worstList(board.worst)}</section>
    <section class="ev-card"><div class="ev-head"><h3>Runs</h3></div>${runRows(board.runs)}</section>`;
  renderRun();
}

async function load() {
  $("evNote").textContent = "Loading…";
  try {
    board = await evalScoreboard(30);
    $("evNote").textContent = "";
    render();
  } catch (e) {
    $("evBoard").innerHTML = "";
    $("evNote").textContent = "Couldn't load the scoreboard. Is the database configured?";
  }
}

async function openRun(runId, resultId = null) {
  openResult = resultId;
  try { run = await evalRun(runId); } catch { run = null; $("evNote").textContent = "Couldn't load that run."; }
  render();
  $("evRunDetail")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function verdict(id, v) {
  const note = v === "fail" ? (prompt("What was wrong? (optional)") || "") : "";
  try {
    await evalVerdict(id, v, note);
    const r = run?.results.find(x => x.id === id);
    if (r) { r.authorVerdict = v; r.authorNote = note || null; if (run.run.tier === "judged") r.verdict = v; }
    board = await evalScoreboard(30).catch(() => board);
    render();
  } catch (e) { $("evNote").textContent = "Couldn't save your verdict: " + e.message; }
}

// "Grade new turns": the judge grades this week's ungraded real turns on the
// server, a few per request, until none are left; the board updates as it goes.
// (The daily GitHub Action does the same when its secrets are set.)
let grading = false;
async function gradeNow() {
  if (grading) return;
  grading = true;
  const btn = $("evGrade"), note = $("evNote");
  if (btn) btn.disabled = true;
  let runId = null, graded = 0, passed = 0, first = true;
  try {
    for (let i = 0; i < 40; i++) {
      note.textContent = first ? "Finding turns to grade…" : `Graded ${graded} turn${graded === 1 ? "" : "s"} (${passed} passed)…`;
      const out = await evalGrade(runId, 7);
      first = false;
      runId = out.runId; graded += out.graded; passed += out.passed;
      if (out.graded) { board = await evalScoreboard(30).catch(() => board); render(); }
      if (out.stuck) { note.textContent = `Stopped: the judge failed (${(out.errors || [])[0] || "unknown error"}).`; return; }
      if (!out.remaining) break;
    }
    note.textContent = graded ? `Done: graded ${graded} turn${graded === 1 ? "" : "s"} from the last 7 days, ${passed} passed.` : "Nothing new to grade: every turn from the last 7 days is on the board.";
  } catch (e) {
    note.textContent = "Couldn't grade: " + e.message;
  } finally {
    grading = false;
    if (btn) btn.disabled = false;
  }
}

onClick("evRefresh", () => load());
onClick("evGrade", () => gradeNow());
onClick("evAllRuns", () => { allRuns = true; render(); });
onClick("evRun", id => openRun(id));
onClick("evOpen", v => { const [runId, id] = v.split("|"); openRun(runId, id); });
onClick("evResult", id => { openResult = openResult === id ? null : id; renderRun(); });
onClick("evClose", () => { run = null; openResult = null; render(); });
onClick("evPass", id => verdict(id, "pass"));
onClick("evFail", id => verdict(id, "fail"));

defineFeature({
  id: "evals",
  render() {},          // loaded on show / refresh, not on every state change
  onShow() { load(); }
});
