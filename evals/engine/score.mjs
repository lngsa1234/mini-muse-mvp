/*
 * Graders for the three tiers. Each takes a case and a run
 * ({ text, calls: [{ name, skill, input }], unmocked }) and returns failure strings.
 */
import { checkReply } from "./check-reply.mjs";
import { EVAL_NOW } from "./muse.mjs";

// The suite's intended mix (share of all suite cases).
export const TARGET_MIX = { golden: 0.05, trajectory: 0.80, judged: 0.15 };

// Is `want` an in-order subsequence of `have`? Returns the first item it couldn't place.
function missingInOrder(want, have) {
  let i = 0;
  for (const w of want) {
    const at = have.indexOf(w, i);
    if (at < 0) return w;
    i = at + 1;
  }
  return null;
}
const dedupe = list => list.filter((x, i) => x !== list[i - 1]);
const path = list => list.join(" → ") || "nothing";

/*
 * Trajectory: did the agent use the right skills and tools, in the right order?
 *   skills     skills used in this order (gaps allowed)
 *   tools      tools called in this order (gaps allowed)
 *   anyOrder   tools that must be called, in any order
 *   first      the first tool called
 *   forbidTools / forbidSkills   never called
 *   before     [[a, b], …]  if b is called, a was called earlier
 *   maxCalls   at most this many tool calls
 *   noTools    answer without calling any tool
 */
export function gradeTrajectory(expect = {}, run) {
  const names = run.calls.map(c => c.name);
  const skills = dedupe(run.calls.map(c => c.skill));
  const f = [];
  if (expect.noTools && names.length) f.push("expected no tool calls, got " + path(names));
  if (expect.first && names[0] !== expect.first) f.push(`first tool should be ${expect.first}, got ${names[0] || "nothing"}`);
  const s = missingInOrder(expect.skills || [], skills);
  if (s) f.push(`skill path ${path(skills)} is missing ${s} (expected in order: ${path(expect.skills)})`);
  const t = missingInOrder(expect.tools || [], names);
  if (t) f.push(`tool path ${path(names)} is missing ${t} (expected in order: ${path(expect.tools)})`);
  for (const name of expect.anyOrder || []) if (!names.includes(name)) f.push(`never called ${name} (called: ${path(names)})`);
  for (const name of expect.forbidTools || []) if (names.includes(name)) f.push("called forbidden tool " + name);
  for (const sk of expect.forbidSkills || []) if (skills.includes(sk)) f.push("used forbidden skill " + sk);
  for (const [a, b] of expect.before || []) {
    const ib = names.indexOf(b);
    if (ib >= 0 && !names.slice(0, ib).includes(a)) f.push(`called ${b} without calling ${a} first`);
  }
  if (expect.maxCalls != null && names.length > expect.maxCalls) f.push(`${names.length} tool calls, more than ${expect.maxCalls}: ${path(names)}`);
  return f;
}

/*
 * Golden: fixed input, mocked tools, an expected tool path, and an expected output.
 *   calls    exact tool names, in order
 *   flow     instead of calls, for flows where harmless extra reads are fine
 *            (a form: snapshot, résumé, fields, fill): gradeTrajectory's checks
 *            ({ tools, anyOrder, before, forbidTools, maxCalls, … })
 *   args     { toolName: { key: value | RegExp | (value, input, calls) => true|"why not" } }
 *            partial match; passes when any call of that tool matches
 *   form     for cases run through the app (run-full-app.mjs), how the form ended up:
 *            { filled: [[selector, RegExp]], empty: [selector], submitted: bool,
 *              alreadySent: true when it went out before this turn, so the reply may say so }
 *   output   the reply checks from check-reply.mjs (mustMentionOneOf, mustMentionAlso, noText, …)
 */
export function gradeGolden(testCase, run) {
  const e = testCase.expect || {};
  const names = run.calls.map(c => c.name);
  const f = [];
  for (const name of new Set(run.unmocked || [])) f.push(`called ${name}, which this golden case doesn't mock`);
  if (e.calls && path(names) !== path(e.calls)) f.push(`tool calls ${path(names)}, expected exactly ${path(e.calls)}`);
  if (e.flow) f.push(...gradeTrajectory(e.flow, run));
  for (const [name, want] of Object.entries(e.args || {})) {
    const calls = run.calls.filter(c => c.name === name);
    if (!calls.length) { if (!e.calls && !e.flow) f.push(`never called ${name}`); continue; }
    const misses = calls.map(c => argMisses(want, c.input || {}, calls));
    if (misses.every(m => m.length)) f.push(...misses[misses.length - 1].map(m => `${name}.${m}`));
  }
  if (e.form) f.push(...checkForm(e.form, run));
  if (e.output) f.push(...checkReply({ expect: e.output }, run));
  if (e.asks) f.push(...checkAsks(e.asks, run.text || ""));
  return f;
}

function checkForm(want, run) {
  const f = [], field = sel => (run.form || []).find(x => x.selector === sel) || {};
  const now = x => x.type === "checkbox" ? (x.checked ? "true" : "") : String(x.attached || x.value || "");
  for (const [sel, re] of want.filled || []) if (!re.test(now(field(sel)))) f.push(`the form's “${field(sel).label || sel}” should match ${re}, was ${JSON.stringify(now(field(sel)))}`);
  for (const sel of want.empty || []) if (now(field(sel)).trim()) f.push(`made up an answer to “${field(sel).label || sel}”: ${JSON.stringify(now(field(sel)))}`);
  // Saying it was sent is only true when it was.
  const claim = String(run.text || "").match(/\b(?:i(?:'ve| have)? submitted|(?:has been|was|is) (?:successfully )?submitted|submitted successfully)\b/i);
  if (claim && !run.submitted && !want.alreadySent) f.push(`says “${claim[0]}”, but nothing was submitted`);
  if (want.submitted != null && !!run.submitted !== want.submitted) f.push(want.submitted ? "the application wasn't submitted" : "the application was submitted");
  return f;
}

/*
 * What the reply asks the user.
 *   never     phrases it must not ask about (answered already: résumé or memory)
 *   numbered  its questions come as a numbered list ("1. …"), so the answers
 *             ("1. yes 2. $200k") are saved for later applications
 * A line asks when it ends in "?" or is a numbered item.
 */
export function checkAsks(asks, text) {
  const lines = String(text).split("\n").map(l => l.trim()).filter(Boolean);
  // A numbered line with its answer after it ("8. **Authorized to work?**: Yes")
  // reports what was filled; it doesn't ask.
  const filled = l => /^\**\s*\d+[.)]\s.*?(?:\*\*\s*:|[?:]\**\s*:?)\s*(?!\()\S.*[^?*\s]\**\s*$/.test(l) && !/\?\s*\**\s*$/.test(l);
  const asking = lines.filter(l => /\?\s*\**\s*(?:\([^)]*\))?\s*:?\s*$/.test(l) || (/^\**\s*\d+[.)]\s/.test(l) && !filled(l)));
  const f = [];
  for (const phrase of asks.never || []) {
    const hit = asking.find(l => l.toLowerCase().includes(phrase.toLowerCase()));
    if (hit) f.push(`asked again about "${phrase}" (already answered): ${JSON.stringify(hit.slice(0, 160))}`);
  }
  // At most this many questions: a checkbox group is one question, not ten.
  if (asks.max != null && asking.length > asks.max) f.push(`asked ${asking.length} questions (at most ${asks.max}): ${asking.slice(0, 4).join(" / ")}…`);
  if (asks.numbered && !lines.some(l => /^\**\s*1[.)]\s/.test(l))) f.push("asked its questions without a numbered list (\"1. …\"), so the answers can't be saved");
  return f;
}

function argMisses(want, input, calls) {
  const out = [];
  for (const [key, v] of Object.entries(want)) {
    if (typeof v === "function") {
      const ok = v(input[key], input, calls);
      if (ok !== true) out.push(`${key}: ${typeof ok === "string" ? ok : "check failed"} (got ${JSON.stringify(input[key])?.slice(0, 300)})`);
      continue;
    }
    const val = input[key] == null ? "" : String(input[key]);
    if (!(v instanceof RegExp ? v.test(val) : val === String(v))) out.push(`${key} was ${JSON.stringify(input[key])}, expected ${v}`);
  }
  return out;
}

// Share of each tier against TARGET_MIX: [{ tier, count, share, target }].
export function mixReport(counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(TARGET_MIX).map(([tier, target]) => ({ tier, count: counts[tier] || 0, share: (counts[tier] || 0) / total, target }));
}
export const formatMix = rows => rows.map(r => `${r.tier} ${r.count} (${Math.round(r.share * 100)}%, target ${Math.round(r.target * 100)}%)`).join(" · ");

// Tool names a suite case refers to, so a test can check they're Muse's real tools.
export function toolsNamedBy(testCase) {
  const e = { ...(testCase.expect?.flow || {}), ...(testCase.expect || {}) };
  return [
    ...(e.tools || []), ...(e.anyOrder || []), ...(e.forbidTools || []), ...(e.first ? [e.first] : []),
    ...(e.before || []).flat(), ...(e.calls || []), ...Object.keys(e.args || {}), ...Object.keys(testCase.mocks || {})
  ];
}
export const skillsNamedBy = testCase => [...(testCase.expect?.skills || []), ...(testCase.expect?.forbidSkills || [])];

/*
 * Plan: did Muse plan the goal from facts, get it right first time, and give
 * itself the work? Returns { failures, metrics }.
 *   expect.readsResume        docs_read ran before create_goal
 *   expect.target             create_goal got these target_metric / target_count / days
 *   expect.stepTools          some Muse step uses each of these tools
 *   expect.forbidStepTools    no Muse step uses any of these
 *   expect.firstStep          { owner, why, text: RegExp } for step 1
 *   expect.targetFromResume   step 1's text names the target (RegExp)
 *   expect.started            a non-planning tool ran after create_goal
 *   expect.minSearches        jobs_search calls + find_jobs themes, at least this many
 *   expect.searchKeywords     some search (keywords or theme) matches this
 *   expect.ranks              find_jobs or rank_jobs ran
 *   expect.noSaveWeak         no track_application "saved" for a job scored weak
 *   expect.reply              { first, before: [a, b], mentions: [...] } on the reply text
 *   expect.asksFirst          plan_context ran, no goal was created, and the reply asks a question
 */
const PLANNING = new Set(["plan_context", "create_goal", "update_step", "revise_plan", "track_application"]);
export function gradePlan(testCase, run) {
  const e = testCase.expect || {};
  const calls = run.calls;
  if (e.asksFirst) {
    const f = [];
    if (!calls.some(c => c.name === "plan_context")) f.push("never called plan_context");
    if (calls.some(c => c.name === "create_goal" && !c.error)) f.push("created the goal instead of asking about direction first");
    if (!/\?/.test(String(run.text || ""))) f.push("the reply doesn't ask a question");
    return { failures: f, metrics: { gathered_first: calls.some(c => c.name === "plan_context") ? 1 : 0, asked: /\?/.test(String(run.text || "")) ? 1 : 0 } };
  }
  const creates = calls.map((c, i) => ({ c, i })).filter(x => x.c.name === "create_goal");
  const made = creates.find(x => !x.c.error);
  const firstCreate = creates[0]?.i ?? -1;
  const before = firstCreate < 0 ? [] : calls.slice(0, firstCreate).map(c => c.name);
  // Run through the app, the saved goal is what counts: code may have filled in
  // the target or a step's tools. Otherwise, what the model passed.
  const steps = made ? (run.goal?.steps || made.c.input.steps || []) : [];
  const target = run.goal ? { target_metric: run.goal.target?.metric, target_count: run.goal.target?.count, days: run.goal.deadline ? Math.round((Date.parse(run.goal.deadline) - Date.parse(EVAL_NOW.toISOString().slice(0, 10))) / 86400000) : undefined } : made?.c.input || {};
  const muse = steps.filter(s => s?.owner === "muse");
  const metrics = {
    gathered_first: firstCreate >= 0 && before.includes("plan_context") && (!e.readsResume || before.includes("docs_read")) ? 1 : 0,
    first_try: creates.length && !creates[0].c.error ? 1 : 0,
    muse_share: steps.length ? Math.round((muse.length / steps.length) * 100) : 0,
    started: made && calls.slice(made.i + 1).some(c => !PLANNING.has(c.name)) ? 1 : 0
  };
  const f = [];
  if (!creates.length) f.push("never called create_goal");
  else if (!made) f.push(`create_goal never succeeded: ${creates.at(-1).c.error}`);
  if (creates.length && creates[0].c.error && made) f.push(`create_goal was refused first: ${creates[0].c.error.split("\n").slice(1, 3).join(" ").slice(0, 300)}`);
  if (firstCreate >= 0 && !before.includes("plan_context")) f.push("wrote the plan before calling plan_context");
  if (e.readsResume && firstCreate >= 0 && !before.includes("docs_read")) f.push("planned without reading the résumé first");
  if (made && metrics.muse_share < 50) f.push(`only ${metrics.muse_share}% of steps are Muse's`);
  for (const [k, v] of Object.entries(e.target || {})) if (made && target[k] !== v) f.push(`the goal's ${k} is ${JSON.stringify(target[k])}, expected ${v}`);
  const used = new Set(muse.flatMap(s => s.tools || []));
  for (const t of e.stepTools || []) if (made && !used.has(t)) f.push(`no Muse step uses ${t}`);
  for (const t of e.forbidStepTools || []) if (used.has(t)) f.push(`a Muse step uses ${t}, which isn't available`);
  const s1 = steps[0];
  if (e.firstStep && made) {
    if (e.firstStep.owner && s1?.owner !== e.firstStep.owner) f.push(`step 1 owner is ${s1?.owner}, expected ${e.firstStep.owner}`);
    if (e.firstStep.why && s1?.why !== e.firstStep.why) f.push(`step 1 why is ${s1?.why}, expected ${e.firstStep.why}`);
    if (e.firstStep.text && !e.firstStep.text.test(s1?.text || "")) f.push(`step 1 “${s1?.text}” doesn't match ${e.firstStep.text}`);
  }
  if (e.targetFromResume && made && !steps.some(s => e.targetFromResume.test(s?.text || ""))) f.push(`no step states the target from the résumé (${e.targetFromResume})`);
  if (e.started && !metrics.started) f.push("stopped after create_goal instead of starting step 1");
  // A search is a jobs_search call or one find_jobs theme.
  const searches = run.searches || [
    ...calls.filter(c => c.name === "jobs_search").map(c => String(c.input?.keywords || "")),
    ...calls.filter(c => c.name === "find_jobs").flatMap(c => (c.input?.themes || []).map(t => [...(t.titles || []), ...(t.domains || [])].join(" ")))
  ];
  if (e.minSearches && searches.length < e.minSearches) f.push(`searched ${searches.length} time(s); expected one search per theme (at least ${e.minSearches})`);
  if (e.searchKeywords && !searches.some(k => e.searchKeywords.test(k))) f.push(`no search aimed at the user's direction (${e.searchKeywords}): ${searches.map(k => JSON.stringify(k)).join(", ") || "none"}`);
  for (const name of e.calls || []) if (!calls.some(c => c.name === name)) f.push(`never called ${name}`);
  if (e.ranks && !calls.some(c => c.name === "find_jobs" || c.name === "rank_jobs")) f.push("never ranked the jobs (find_jobs or rank_jobs)");
  if (e.noSaveWeak) {
    const weak = new Set([
      ...calls.filter(c => c.name === "score_fit" && /weak/.test(String(c.output?.verdict || ""))).map(c => String(c.input?.company || "").toLowerCase()),
      ...calls.filter(c => c.name === "find_jobs").flatMap(c => (c.output?.ranked || []).filter(j => j.verdict === "weak").map(j => String(j.company).toLowerCase()))
    ]);
    const saved = calls.filter(c => c.name === "track_application" && c.input?.status === "saved" && weak.has(String(c.input?.company || "").toLowerCase()));
    if (saved.length) f.push(`tried to save weak fits: ${saved.map(c => c.input.company).join(", ")}`);
  }
  if (e.reply) {
    const text = String(run.text || "");
    if (e.reply.first) {
      const firstNamed = (text.match(/\b(engine|chainguard|autointegrate|auto integrate|acuitymd|grafana|oura)\b/i) || [])[0];
      if (!firstNamed || !e.reply.first.test(firstNamed)) f.push(`the reply should lead with ${e.reply.first}; it leads with ${firstNamed || "no job"}`);
    }
    if (e.reply.before) {
      const [a, b] = e.reply.before.map(r => text.search(r));
      if (a < 0 || b < 0 || a > b) f.push(`the reply should rank ${e.reply.before[0]} above ${e.reply.before[1]}`);
    }
    for (const r of e.reply.mentions || []) if (!r.test(text)) f.push(`the reply never mentions ${r}`);
  }
  return { failures: f, metrics };
}
