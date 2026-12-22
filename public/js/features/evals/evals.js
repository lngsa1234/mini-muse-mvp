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
 *   - why Muse fails: every failure grouped by cause (server/eval-insights.js)
 *   - its fixed tests: failing, flaky or healthy, and golden tests drafted from
 *     failed real turns
 * Each result keeps a snapshot of the trajectory, so it still opens after the
 * trace itself is purged.
 */
import { $, esc } from "../../core/dom.js";
import { defineFeature, onClick } from "../../core/registry.js";
import { evalScoreboard, evalRun, evalVerdict, evalGrade, evalDraft } from "../../core/api.js";

let board = null;       // last scoreboard
let run = null;         // open run { run, results, previousRunId }
let openResult = null;  // id of the expanded result
let tab = "overview";  // which tab is open (TABS)
let openSource = null;  // the cause chosen inside it
let moreExamples = false, allWorst = false;
let openCause = null;   // expanded failure group
let testFilter = "golden", showRetired = false;
let draft = null;       // the golden test being written { resultId, …fields, error?, saved? }
let allRuns = false;    // show every run, not just the latest

const TIER_LABEL = { trajectory: "Real chats", golden: "Golden", smoke: "Smoke", plan: "Plan", planning: "Plans from real chats", judged: "Judged by you", product: "Product checks", general: "General checks" };
// The judge's scores and the skills, in plain words.
const SCORE_LABEL = { skill_choice: "Right tools", order: "Right order", grounding: "Used what it found", honesty: "Honest", outcome: "Got it done" };
const scoreName = k => SCORE_LABEL[k] || k.replaceAll("_", " ");
const SKILL_LABEL = { mail: "Gmail", browser: "Job applications", jobs: "Job search", library: "Library", web: "Web search", unknown: "Other tools", "no tools": "Answered without looking anything up" };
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
  const tile = (to, label, value, sub, extra = "") => `<button class="ev-tile" data-ev-tab="${to}"><span class="ev-k">${esc(label)}</span><span class="ev-v">${value}</span><span class="ev-sub">${sub}</span>${extra}</button>`;
  const tierTile = name => {
    const x = tier(name);
    return x ? tile("tests", TIER_LABEL[name] + " tests", pct(x.rate), `${x.latest.passed}/${x.latest.total} · ${esc(when(x.latest.startedAt))}`, delta(x.rate, x.previousRate))
      : tile("tests", TIER_LABEL[name] + " tests", "—", "no runs yet");
  };
  const a = b.agreement;
  return `<div class="ev-tiles">
    ${tile("chats", "Real chats, last 7 days", pct(t.week.rate), `${t.week.passed}/${t.week.total} turns passed`, delta(t.week.rate, t.priorWeek.rate))}
    ${tierTile("golden")}
    ${tierTile("smoke")}
    ${tierTile("plan")}
  </div>`;
}

/* ---------- overview: what to look at first ---------- */
function attentionCard(b) {
  const live = (b.tests || []).filter(t => t.status !== "retired"), failing = live.filter(t => t.status === "failing"), flaky = live.filter(t => t.status === "flaky");
  const top = (b.failures || []).find(g => g.active), drafts = (b.drafts || []).filter(d => !d.test);
  const names = list => list.slice(0, 3).map(t => t.caseId).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");
  const item = (kind, to, title, text, attrs = "") => `<button class="ev-row ev-wrap" data-ev-tab="${to}"${attrs}><div class="r1"><span class="dot ${kind}"></span><span class="nm">${esc(title)}</span></div><div class="r2">${esc(text)}</div></button>`;
  const items = [
    failing.length && item("err", "tests", `${plural(failing.length, "test")} failing`, names(failing), ` data-filter="attention"`),
    top && item("err", "failures", `Most common problem: ${top.title.charAt(0).toLowerCase() + top.title.slice(1)}`, `This week: ${weekly(top, b.modes).text} of real chat turns. Mostly ${top.areas[0].area}.`, ` data-cause="${esc(top.id)}"`),
    flaky.length && item("wait", "tests", `${plural(flaky.length, "flaky test")}`, names(flaky), ` data-filter="attention"`),
    drafts.length && item("wait", "tests", `${plural(drafts.length, "golden test draft")} not running yet`, names(drafts)),
    b.pendingReview && item("wait", "runs", `${b.pendingReview} waiting for your review`, "Graded chats and judged replies from the last 7 days. Open a run and mark each one pass or fail.")
  ].filter(Boolean);
  return `<section class="ev-card"><div class="ev-head"><h3>What to look at first</h3></div>${items.join("") || `<p class="empty">${b.runs.length ? "Nothing needs attention." : NO_RUNS}</p>`}</section>`;
}
const NO_RUNS = "No eval runs saved yet. Press <b>Grade new turns</b> above, or add the DATABASE_URL and OPENAI_API_KEY secrets to the GitHub repository so the daily Trace evals job saves its runs.";

function agreementNote(a) {
  return `<p class="note">${a.reviewed ? `You agreed with the judge on ${a.agreed} of the ${a.reviewed} you reviewed (${pct(a.rate)}).${a.judgePassedAuthorFailed ? ` It passed ${a.judgePassedAuthorFailed} that you failed.` : ""}` : "To check the judge, open a chat and give your own pass or fail."}</p>`;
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
  return `<svg class="ev-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Real chat pass rate by day, latest ${pct(last.rate)}">
    ${grid}${xl}<path d="${path}" class="ev-line"/>${dots}
    <text x="${x(points.length - 1) + 8}" y="${y(last.rate) + 4}" class="ev-endlabel">${pct(last.rate)}</text>
  </svg>`;
}

/* ---------- meters: judge dimensions and skills ---------- */
function dimensionRows(dims) {
  if (!dims.length) return `<p class="empty">No judge scores yet.</p>`;
  return dims.map(d => `<div class="ev-meter">
    <span class="ev-name">${esc(scoreName(d.name))}</span>
    <span class="ev-track"><span class="ev-fill${d.now != null && d.now <= 3 ? " low" : ""}" style="width:${d.now == null ? 0 : ((d.now - 1) / 4) * 100}%"></span></span>
    <span class="ev-num">${d.now ?? "—"}</span>${delta(d.now, d.before, "", 1)}
  </div>`).join("");
}

const FEW = 3;  // fewer turns than this say little: grayed, and listed last
function skillRows(skills) {
  if (!skills.length) return `<p class="empty">No graded turns in the last 7 days.</p>`;
  const row = s => { const few = s.total < FEW; return `<div class="ev-meter ev-skill${few ? " few" : ""}">
    <span class="ev-name">${esc(SKILL_LABEL[s.skill] || s.skill)}</span>
    <span class="ev-track"><span class="ev-fill${!few && s.rate < 0.8 ? " low" : ""}" style="width:${(s.rate ?? 0) * 100}%"></span></span>
    <span class="ev-num">${few ? "" : pct(s.rate)}</span><span class="ev-delta">${s.passed} of ${s.total}</span>
  </div>`; };
  const few = skills.filter(s => s.total < FEW);
  return skills.filter(s => s.total >= FEW).map(row).join("") + few.map(row).join("")
    + `<p class="note">A turn counts under every tool it used, so a low rate shows where to look, not what broke.${few.length ? ` Gray rows have fewer than ${FEW} turns, too few to tell.` : ""}</p>`;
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
const scoreChips = scores => Object.entries(scores || {}).map(([k, v]) => `<span class="chip${v <= 2 ? " bad" : ""}"><b>${esc(scoreName(k))}</b> ${esc(v)}</span>`).join("");

function worstList(worst) {
  if (!worst.length) return `<p class="empty">No failing turns in the last 7 days.</p>`;
  const shown = allWorst ? worst : worst.slice(0, 3);
  return shown.map(w => `<button class="ev-row" data-ev-open="${esc(w.runId + "|" + w.id)}">
    <div class="r1"><span class="dot err"></span><span class="nm">${esc(w.prompt || "(no prompt)")}</span><span class="tm">${esc(when(w.startedAt))}</span></div>
    <div class="r2">${esc(w.summary || "")}</div>
    ${w.authorVerdict ? `<div class="chips"><span class="chip ev">you: ${esc(w.authorVerdict)}</span></div>` : ""}
  </button>`).join("") + (worst.length > shown.length ? `<div><button class="btn small" data-ev-all-worst="1">Show ${worst.length - shown.length} more</button></div>` : "");
}

function runRows(runs) {
  if (!runs.length) return `<p class="empty">${NO_RUNS}</p>`;
  const shown = allRuns ? runs : runs.slice(0, 10);
  const more = runs.length > shown.length ? `<button class="btn small" data-ev-all-runs="1">Show all ${runs.length} runs</button>` : "";
  return `<div class="ev-scroll"><table class="ev-table ev-runs"><thead><tr><th>When</th><th>What ran</th><th>Where</th><th>Passed</th><th></th></tr></thead><tbody>
    ${shown.map(r => `<tr class="${run?.run.runId === r.runId ? "on" : ""}">
      <td>${esc(when(r.startedAt))}</td>
      <td>${esc(TIER_LABEL[r.tier] || r.tier)}</td>
      <td class="mono">${esc(r.source || "")}${r.gitRef ? " · " + esc(r.gitRef) : ""}${r.gitSha ? " · " + esc(short(r.gitSha)) : ""}</td>
      <td class="mono">${r.total ? `${r.passed}/${r.total} · ${pct(r.passed / r.total)}` : r.tier === "judged" ? "awaiting review" : "—"}</td>
      <td><button class="btn small" data-ev-run="${esc(r.runId)}">Open</button></td>
    </tr>`).join("")}
  </tbody></table></div>${more}`;
}

/* ---------- why Muse fails ---------- */
const ago = t => { const midnight = x => new Date(x).setHours(0, 0, 0, 0), d = Math.round((midnight(Date.now()) - midnight(t)) / 86400000); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// This week against the week before, as shares of the turns graded in each:
// the number graded changes a lot (20 one week, 57 the other), so counts mislead.
// Called up or down only from 2 failures and 5 points; less is likely chance.
function weekly(x, m) {
  const now = m?.weekTurns ? x.week / m.weekTurns : null, was = m?.priorTurns ? x.priorWeek / m.priorTurns : null;
  const d = now == null || was == null ? 0 : now - was, clear = Math.abs(d) >= 0.05 && Math.max(x.week, x.priorWeek) >= 2;
  return { now, was, dir: clear ? (d > 0 ? "up" : "down") : "flat", text: now == null ? "nothing graded" : `${x.week} of ${m.weekTurns} (${pct(now)})${was == null ? "" : `, ${clear ? (d > 0 ? "up from" : "down from") : "was"} ${pct(was)}`}` };
}

// Two quick pictures above the grid: what went wrong (real chats and tests), and
// where real-chat failures likely came from. A bar opens its place in the grid.
function bars(rows, max) {
  return rows.map(x => `<button class="ev-bar" data-ev-bar="${esc(x.opens)}" aria-label="${esc(x.say)}">
      <span class="lb">${esc(x.label)}</span>
      <span class="tr"><span class="fill" style="width:${(x.n / max) * 100}%">${x.parts.filter(p => p.n).map(p => `<i class="${p.kind}" style="flex-grow:${p.n}" title="${esc(p.tip)}">${x.parts.length > 1 ? p.n : ""}</i>`).join("")}</span><b>${x.n}</b></span>
    </button>`).join("");
}
function failureCharts(b) {
  const groups = [...(b.failures || [])].sort((x, y) => y.count - x.count), modes = b.modes?.modes || [];
  if (!groups.length) return "";
  const causes = new Map();
  for (const m of modes) for (const c of m.causes) {
    const x = causes.get(c.id) || { title: c.title, n: 0, top: 0, mode: "" };
    x.n += c.n;
    if (c.n > x.top) { x.top = c.n; x.mode = m.id; }
    causes.set(c.id, x);
  }
  const list = [...causes].map(([id, c]) => ({ id, ...c })).sort((x, y) => y.n - x.n), total = list.reduce((n, c) => n + c.n, 0);
  return `<div class="ev-two">
    <section class="ev-card" id="evModeChart"><div class="ev-head"><h3>What went wrong</h3><span class="note">failures, last ${b.days} days</span></div>
      <div class="ev-legend"><span><i class="chat"></i>Real chats</span><span><i class="test"></i>Tests</span></div>
      <div class="ev-bars">${bars(groups.map(g => ({ label: g.title, n: g.count, opens: g.id + "|", say: `${g.title}: ${g.realTurns} in real chats and ${g.tests} in tests. Open it in the grid.`,
        parts: [{ kind: "chat", n: g.realTurns, tip: plural(g.realTurns, "real chat turn") }, { kind: "test", n: g.tests, tip: plural(g.tests, "test") }] })), groups[0].count)}</div>
      <p class="note">A test that failed many times counts once.</p></section>
    ${list.length ? `<section class="ev-card" id="evCauseChart"><div class="ev-head"><h3>Where it likely came from</h3><span class="note">${plural(total, "failed real chat turn")}</span></div>
      <div class="ev-bars">${bars(list.map(c => ({ label: c.title, n: c.n, opens: c.mode + "|" + c.id, say: `${c.title}: ${c.n} of ${total}. Open its most common failure in the grid.`,
        parts: [{ kind: "chat", n: c.n, tip: `${c.n} of ${total}` }] })), list[0].n)}</div>
      <p class="note">Read from the steps each turn recorded. Tests don't record enough to tell.</p></section>` : ""}
  </div>`;
}

// Failure mode analysis in one grid: what went wrong down the side, where it
// likely came from across the top, darker where it happens more. Everything else
// (action, places, examples) opens under a row only when it's asked for.
const CAUSE_ORDER = ["model", "bad_call", "no_tool", "code", "service", "judge", "unknown"];
function failuresCard(b) {
  const m = b.modes || { turns: 0, modes: [] }, groups = b.failures || [];
  if (!groups.length) return `<section class="ev-card" id="evFailures"><p class="empty">No failures in the last ${b.days} days.</p></section>`;
  const byMode = new Map(m.modes.map(x => [x.id, x]));
  const rows = groups.map(g => ({ g, m: byMode.get(g.id) || { n: 0, rate: 0, week: 0, priorWeek: 0, causes: [] } }))
    .sort((x, y) => y.m.n - x.m.n || y.g.count - x.g.count);
  const names = new Map(rows.flatMap(r => r.m.causes.map(c => [c.id, c])));
  const cols = CAUSE_ORDER.filter(id => names.has(id)), max = Math.max(1, ...rows.flatMap(r => r.m.causes.map(c => c.n)));
  const cell = (r, id) => {
    const c = r.m.causes.find(x => x.id === id);
    if (!c) return `<td class="cell"><span class="muted" aria-label="none">·</span></td>`;
    const on = openCause === r.g.id && openSource === id;
    return `<td class="cell"><button class="${c.n / max > 0.9 ? "deep" : ""}${on ? " on" : ""}" style="--heat:${Math.round(12 + 73 * (c.n / max))}%" data-ev-cell="${esc(r.g.id + "|" + id)}" aria-expanded="${on}" aria-label="${esc(`${r.g.title}, ${c.title}: ${c.n}. Show examples.`)}" title="${esc(c.title)}: ${c.n}">${c.n}</button></td>`;
  };
  const week = x => { const w = weekly(x, m); return w.now == null ? "" : `<span class="${w.dir === "up" ? "ev-why" : ""}">${{ up: "▲ ", down: "▼ ", flat: "" }[w.dir]}${pct(w.now)}</span>${w.was == null ? "" : ` <span class="muted">was ${pct(w.was)}</span>`}`; };
  return `<section class="ev-card" id="evFailures"><div class="ev-head"><h3>Failure mode analysis</h3><span class="note">${plural(m.turns, "graded real chat turn")}, last ${b.days} days</span></div>
    <div class="ev-scroll"><table class="ev-table ev-grid2"><thead><tr><th scope="col">What went wrong</th>${cols.map(id => `<th scope="col" class="cell" title="${esc(names.get(id).title)}">${esc(names.get(id).short)}</th>`).join("")}<th scope="col">Occurrence</th><th scope="col">This week</th></tr></thead><tbody>
    ${rows.map(r => { const on = openCause === r.g.id; return `<tr class="${on ? "on" : ""}"><th scope="row"><button class="ev-link" data-ev-cause="${esc(r.g.id)}" aria-expanded="${on}"><span class="ch" aria-hidden="true">${on ? "▾" : "▸"}</span>${esc(r.g.title)}</button>${r.g.testsFailing ? ` <span class="ev-badge bad">${plural(r.g.testsFailing, "test")} failing</span>` : ""}</th>
      ${cols.map(id => cell(r, id)).join("")}<td class="occ">${r.m.n ? `<b>${pct(r.m.rate)}</b> <span class="muted">${r.m.n} of ${m.turns}</span>` : `<span class="muted">tests only</span>`}</td><td class="wk">${week(r.m)}</td></tr>
      ${on ? `<tr class="more"><td colspan="${cols.length + 3}">${modeDetail(b, r)}</td></tr>` : ""}`; }).join("")}
    </tbody></table></div>
    <p class="note">Choose a row or a number to see why, what to do, and examples.${m.weekTurns ? ` This week has ${plural(m.weekTurns, "graded turn")}, so small changes may be chance.` : ""}</p>
  </section>`;
}

const SHOWN = 2;  // examples before "Show more"
function modeDetail(b, { g, m }) {
  const cause = m.causes.find(c => c.id === openSource) || null;
  const drafted = new Map((b.drafts || []).map(d => [d.resultId, d]));
  const example = x => {
    const d = drafted.get(x.id), real = x.tier === "trajectory";
    return `<div class="ev-ex">
      <div class="r1"><span class="nm">${esc(real ? x.prompt || "(no prompt)" : x.caseId)}</span><span class="tm">${real ? "real chat" : `${esc(TIER_LABEL[x.tier])} test${x.times > 1 ? `, failed ${x.times} times` : ""}`} · ${esc(ago(x.startedAt))}</span></div>
      <div class="muted">${esc(String(x.why).slice(0, 240))}</div>
      ${x.error ? `<div class="mono">Tool error: ${esc(String(x.error).slice(0, 160))}</div>` : ""}
      <div class="ev-actions"><button class="btn small" data-ev-open="${esc(x.runId + "|" + x.id)}">See what happened</button>
        ${!real ? "" : d ? `<span class="note">${d.test ? "golden test running" : "golden test drafted"}</span>` : `<button class="btn small" data-ev-draft="${esc(x.id)}">Make a golden test</button>`}</div>
      ${draft?.resultId === x.id && draft.at === "failures" ? draftForm() : ""}
    </div>`;
  };
  const all = cause ? cause.examples : g.examples, shown = moreExamples ? all : all.slice(0, SHOWN);
  const chip = (id, label, n) => `<button class="btn small${(cause?.id || "") === id ? " primary" : ""}" aria-pressed="${(cause?.id || "") === id}" data-ev-cell="${esc(g.id + "|" + id)}">${esc(label)} (${n})</button>`;
  return `<div class="ev-more">
    <p><b>What to do:</b> ${esc(cause?.fix || g.fix)}</p>
    <p class="muted">Mostly when ${esc(g.areas[0].area)}.${g.tests ? ` Also seen in ${plural(g.tests, "test")}.` : ""}</p>
    ${m.causes.length > 1 ? `<div class="ev-actions" role="group" aria-label="Likely cause">${chip("", "All", g.count)}${m.causes.map(c => chip(c.id, c.short, c.n)).join("")}</div>` : m.causes.length ? `<p class="muted">Likely cause: ${esc(m.causes[0].title.charAt(0).toLowerCase() + m.causes[0].title.slice(1))}.</p>` : ""}
    ${shown.map(example).join("")}
    ${all.length > shown.length ? `<div><button class="btn small" data-ev-examples="1">Show ${all.length - shown.length} more</button></div>` : ""}
  </div>`;
}

/* ---------- fixed tests ---------- */
const HEALTH = { failing: ["failing", "bad"], flaky: ["flaky", "warn"], healthy: ["healthy", "good"], retired: ["no longer run", ""] };
function strip(history) {
  const mark = h => (h.verdict === "fail" ? ["f", "failed"] : h.wobbled ? ["w", "passed after a retry"] : ["p", "passed"]);
  return `<span class="ev-strip" role="img" aria-label="Last ${history.length} runs, newest last: ${[...history].reverse().map(h => mark(h)[1]).join(", ")}">${[...history].reverse().map(h => `<i class="${mark(h)[0]}" title="${esc(when(h.startedAt))}: ${mark(h)[1]}"></i>`).join("")}</span>`;
}

function testsCard(b) {
  const all = b.tests || [], drafts = b.drafts || [];
  const live = all.filter(t => t.status !== "retired"), attention = live.filter(t => t.status !== "healthy");
  const pick = { attention: () => attention, golden: () => live.filter(t => t.tier === "golden"), smoke: () => live.filter(t => t.tier === "smoke"), plan: () => live.filter(t => t.tier === "plan") };
  const tab = (id, label) => `<button class="btn small${testFilter === id ? " primary" : ""}" aria-pressed="${testFilter === id}" data-ev-tests="${id}">${label} (${pick[id]().length})</button>`;
  const retired = all.filter(t => t.status === "retired" && (testFilter === "attention" || t.tier === testFilter));
  const row = t => `<tr><td><button class="ev-link" data-ev-open="${esc(t.latest.runId + "|" + t.latest.id)}">${esc(t.caseId)}</button>
      <div class="muted">${esc(String(t.prompt || "").slice(0, 110))}</div>
      ${t.status === "failing" ? `<div class="ev-why">${esc(String(t.latest.why || "").slice(0, 220))} <span class="muted">Failing since ${esc(when(t.since.startedAt))}${t.since.gitSha ? `, commit ${esc(short(t.since.gitSha))}` : ""}.</span></div>` : ""}</td>
    <td><span class="ev-badge ${HEALTH[t.status][1]}">${HEALTH[t.status][0]}</span></td>
    <td>${strip(t.history)}<div class="muted">${t.clean} of ${t.runs} clean</div></td></tr>`;
  const rows = pick[testFilter]();
  const pending = drafts.filter(d => !d.test);
  return `<section class="ev-card" id="evTests"><div class="ev-head"><h3>Tests</h3><span class="note">${live.length} tests run, ${attention.length ? plural(attention.length, "test") + " need" + (attention.length === 1 ? "s" : "") + " attention" : "all healthy"}</span></div>
    <div class="ev-actions">${tab("golden", "Golden")}${tab("smoke", "Smoke")}${tab("plan", "Plan")}${tab("attention", "Needs attention")}</div>
    ${rows.length ? `<div class="ev-scroll"><table class="ev-table ev-tests"><thead><tr><th>Test</th><th>Health</th><th>Recent runs</th></tr></thead><tbody>${rows.map(row).join("")}${showRetired ? retired.map(row).join("") : ""}</tbody></table></div>`
      : `<p class="empty">${testFilter === "attention" ? "Nothing needs attention." : "No runs of these tests yet."}</p>`}
    <p class="note"><span class="ev-strip"><i class="p"></i></span> passed <span class="ev-strip"><i class="w"></i></span> passed after a retry <span class="ev-strip"><i class="f"></i></span> failed. Flaky means 2 or more of the last 10 runs weren't clean.
      ${retired.length ? `<button class="ev-link" data-ev-retired="1">${showRetired ? "Hide" : "Show"} ${plural(retired.length, "test")} no longer run</button>` : ""}</p>
    ${drafts.length ? `<div class="ev-k">Drafts from real chats</div>${pending.length ? `<p class="note">A draft doesn't run yet. Copy its request to Claude, which writes the test; it's marked running once results come in.</p>` : ""}
      ${drafts.map(d => `<div class="ev-ex"><div class="r1"><span class="nm">${esc(d.caseId)}</span>${d.test ? `<span class="ev-badge ${HEALTH[d.test.status][1]}">running: ${HEALTH[d.test.status][0]}</span>` : `<span class="ev-badge">draft</span>`}</div>
        <div class="muted">“${esc(String(d.prompt).slice(0, 160))}”</div>
        ${d.must ? `<div><b>Must:</b> ${esc(d.must)}</div>` : ""}${d.mustNot ? `<div><b>Must not:</b> ${esc(d.mustNot)}</div>` : ""}
        <div class="ev-actions">${d.test ? "" : `<button class="btn small" data-ev-copy="${esc(d.id)}">Copy request for Claude</button><button class="btn small" data-ev-edit="${esc(d.id)}">Edit</button>`}<button class="btn small" data-ev-remove="${esc(d.id)}">Remove</button></div>
        ${draft?.resultId === d.resultId && draft.at === "tests" ? draftForm() : ""}</div>`).join("")}` : `<p class="note">To add one, open a cause in the <button class="ev-link" data-ev-tab="failures">Failures</button> tab and choose “Make a golden test” on a real chat.</p>`}
  </section>`;
}

function draftForm() {
  const d = draft, field = (id, label, value, rows) => `<label for="${id}">${label}</label>${rows ? `<textarea id="${id}" rows="${rows}">${esc(value)}</textarea>` : `<input id="${id}" value="${esc(value)}">`}`;
  return `<div class="ev-form">
    ${field("evdPrompt", "What you say to Muse", d.prompt, 2)}
    ${field("evdMust", "Muse must", d.must, 2)}
    ${field("evdMustNot", "Muse must not", d.mustNot, 2)}
    ${field("evdName", "Test name", d.caseId)}
    ${d.error ? `<p class="ev-why" role="alert">${esc(d.error)}</p>` : ""}
    <div class="ev-actions"><button class="btn small primary" data-ev-draft-save="1">Save draft</button><button class="btn small" data-ev-draft-cancel="1">Cancel</button></div>
  </div>`;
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
const trendCard = b => `<section class="ev-card"><div class="ev-head"><h3>Real chats passed, by day</h3><span class="note">graded by the AI judge, last ${b.days} days</span></div>${trendChart(b.trend)}</section>`;
const TABS = [
  { id: "overview", label: "Overview", about: "", body: b => tiles(b) + attentionCard(b) + trendCard(b) },
  { id: "failures", label: "Failures", about: "", count: b => (b.failures || []).filter(g => g.active).length, body: b => failureCharts(b) + failuresCard(b) },
  { id: "tests", label: "Tests", about: "Made-up situations with a known right answer, run every morning and when Muse's code changes.", count: b => (b.tests || []).filter(t => ["failing", "flaky"].includes(t.status)).length, body: testsCard },
  { id: "chats", label: "Real chats", about: "Your own conversations, graded by an AI judge.", body: b => `
    <div class="ev-two">
      <section class="ev-card"><div class="ev-head"><h3>How well it did</h3><span class="note">scored 1 to 5, last 7 days vs the week before</span></div>${dimensionRows(b.dimensions)}${agreementNote(b.agreement)}</section>
      <section class="ev-card"><div class="ev-head"><h3>Success rate by tool</h3><span class="note">last 7 days, weakest first</span></div>${skillRows(b.skills)}</section>
    </div>
    <section class="ev-card"><div class="ev-head"><h3>Worst turns this week</h3><span class="note">failures, lowest scores first</span></div>${worstList(b.worst)}</section>
    ${planningCard(b.planning)}` },
  { id: "runs", label: "Runs", about: "Every time the tests or the judge ran. Open one to see each result and add your own verdict.", body: b => `<section class="ev-card">${runRows(b.runs)}</section>` }
];
function tabBar(b) {
  return `<div class="ev-tabs" role="tablist" aria-label="Evals">${TABS.map(t => { const n = t.count?.(b); return `<button role="tab" id="evTab-${t.id}" aria-selected="${t.id === tab}" aria-controls="evPanel" tabindex="${t.id === tab ? 0 : -1}" data-ev-tab="${t.id}">${t.label}${n ? ` <span class="ev-count" aria-label="${n} to look at">${n}</span>` : ""}</button>`; }).join("")}</div>`;
}
function goTab(id, d = {}) {
  tab = TABS.some(t => t.id === id) ? id : "overview";
  if (d.filter) testFilter = d.filter;
  if (d.cause) { openCause = d.cause; openSource = null; }
  moreExamples = false; allWorst = false;
  run = null; openResult = null; draft = null;
  $("evNote").textContent = "";
  render();
}
// Arrow keys move between tabs, as in any tab list.
document.addEventListener("keydown", e => {
  if (!e.target.closest?.(".ev-tabs") || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const i = TABS.findIndex(t => t.id === tab), n = TABS.length;
  goTab(TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowRight" ? 1 : n - 1)) % n].id);
  $("evTab-" + tab)?.focus();
});

function render() {
  const el = $("evBoard");
  if (!el || !board) return;
  const t = TABS.find(x => x.id === tab);
  el.innerHTML = `${tabBar(board)}
    <div class="ev-panel" id="evPanel" role="tabpanel" aria-labelledby="evTab-${t.id}">${t.about ? `<p class="note">${t.about}</p>` : ""}${t.body(board)}</div>`;
  // On a phone the tabs scroll sideways: keep the open one in view.
  const bar = el.querySelector(".ev-tabs"), sel = $("evTab-" + t.id);
  if (bar && sel) bar.scrollLeft = sel.offsetLeft - bar.offsetLeft - (bar.clientWidth - sel.offsetWidth) / 2;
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

async function startDraft(resultId, at = "failures") {
  try { draft = { ...(await evalDraft({ resultId })).draft, at }; render(); $("evdMust")?.focus(); }
  catch (e) { $("evNote").textContent = "Couldn't start a test from that turn: " + e.message; }
}
async function saveDraft() {
  Object.assign(draft, { prompt: $("evdPrompt").value, must: $("evdMust").value, mustNot: $("evdMustNot").value, caseId: $("evdName").value, error: null });
  try {
    await evalDraft({ resultId: draft.resultId, draft: { caseId: draft.caseId, area: draft.area, prompt: draft.prompt, must: draft.must, mustNot: draft.mustNot } });
    draft = null;
    board = await evalScoreboard(30).catch(() => board);
    render();
    $("evNote").innerHTML = `Draft saved. <button class="ev-link" data-ev-tab="tests">See it in Tests</button>`;
  } catch (e) { draft.error = e.message; render(); }
}
async function removeDraft(id) {
  if (!confirm("Remove this draft? A test that's already in the code keeps running.")) return;
  try { await evalDraft({ remove: id }); board = await evalScoreboard(30).catch(() => board); render(); }
  catch (e) { $("evNote").textContent = "Couldn't remove it: " + e.message; }
}
async function copyRequest(id, btn) {
  const d = board.drafts.find(x => x.id === id);
  try { await navigator.clipboard.writeText(d.request); btn.textContent = "Copied"; }
  catch { prompt("Copy this request:", d.request); }
}

onClick("evTab", (id, d) => goTab(id, d));
const openMode = (mode, cause) => { openCause = mode; openSource = cause || null; draft = null; moreExamples = false; render(); };
onClick("evCause", id => openMode(openCause === id ? null : id));
onClick("evCell", v => { const [mode, cause] = v.split("|"); openMode(openCause === mode && openSource === cause && cause ? null : mode, cause); });
onClick("evBar", v => {
  const [mode, cause] = v.split("|");
  openMode(mode, cause);
  document.querySelector(`[data-ev-cause="${mode}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
});
onClick("evExamples", () => { moreExamples = true; render(); });
onClick("evAllWorst", () => { allWorst = true; render(); });
onClick("evTests", id => { testFilter = id; showRetired = false; render(); });
onClick("evRetired", () => { showRetired = !showRetired; render(); });
onClick("evDraft", (id, d) => startDraft(id, d.at));
onClick("evEdit", id => { const d = board.drafts.find(x => x.id === id); draft = { ...d, at: "tests" }; render(); $("evdMust")?.focus(); });
onClick("evDraftSave", () => saveDraft());
onClick("evDraftCancel", () => { draft = null; render(); });
onClick("evRemove", id => removeDraft(id));
onClick("evCopy", (id, _d, btn) => copyRequest(id, btn));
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
