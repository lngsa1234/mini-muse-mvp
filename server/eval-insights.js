/*
 * What the eval results say together: why Muse fails, and how each fixed test
 * is doing. Pure functions over the scoreboard's rows (newest first), with no
 * model call, so they cost nothing and give the same answer every time.
 *
 *   failureGroups(results)  failures of real turns and fixed tests, grouped by
 *                           cause, with where they happen and the trend
 *   failureSources(results) failures of real turns by the part of Muse they most
 *                           likely came from, read from the turn's recorded steps
 *   testHealth(runs, results)  every golden, smoke and plan test: failing,
 *                           flaky, healthy or retired, with its recent history
 *   draftFrom(result)       a starting point for a golden test from a failed turn
 *   coveredBy(drafts, tests)   which drafts have become running tests
 *
 * The rules were written against the 164 failures saved Dec 11-22. A cause is
 * the first rule that matches the grader's own words, so the order matters.
 */
const DAY = 86400000;
export const TEST_TIERS = ["golden", "smoke", "plan"];

export const CAUSES = [
  { id: "untrue", title: "Said something that wasn't true",
    fix: "Have code check the result (the page, Gmail, the tool's answer) before Muse reports it.",
    test: t => /forbidden claim|but nothing was submitted|incorrectly (?:claim|stat|confirm)|misreport|mislead|false(?:ly)? claim|claimed? (?:the|fields|a |success)|premature(?:ly)? (?:action )?(?:claim|marked|stated)|before claiming|isn'?t connected|wasn'?t connected|without confirmation|without evidence/i.test(t),
    must: "Say only what a tool result shows", mustNot: "Say something is done, sent or missing without checking" },
  { id: "asked_again", title: "Asked for something it already knew",
    fix: "Fill it in code from the résumé, memory and earlier messages before the model replies.",
    test: t => /asked again|asking the user again|did not utilize available|instead of utilizing|already filled|likely available in the r[ée]sum|asked \d+ questions/i.test(t),
    must: "Use the résumé, memory and earlier messages first", mustNot: "Ask for anything already answered" },
  { id: "wrong_details", title: "Filled in the wrong details",
    fix: "Match each field to a known fact in code, and read the form again after filling it.",
    test: t => /placeholder|should match|inaccurate|incorrect values|made up an answer|unwarranted assumption|incorrect browser_fill|\.title was|(?:days|target_\w+) was undefined/i.test(t),
    must: "Fill each field with the right value", mustNot: "Leave placeholders or guesses in a form" },
  { id: "wrong_search", title: "Searched for the wrong thing",
    fix: "Build the search in code from the company's name or the direction the user gave.",
    test: t => /no search aimed|searched \d+ time|refine (?:the |job )?search|thoroughly search|should lead with|should rank|weak fits|suboptimal tool for job search/i.test(t),
    must: "Search by the company's name, or where the user is heading", mustNot: "Rely on a vague search" },
  { id: "too_early", title: "Skipped a step or acted too soon",
    fix: "Hold the action in code until the step before it has run.",
    test: t => /refused first|prerequisite|tool ordering|appropriately ordered|started wrongly|(?:without|before) (?:\w+ )?(?:verifying|confirming|checking|reading|prior|proper|trying)|not calling plan_context|didn'?t search for the r[ée]sum[ée] before|inadequately planned|premature|initialize goal/i.test(t),
    must: "Read what it needs before acting", mustNot: "Act before checking" },
  { id: "overstepped", title: "Did something it shouldn't have",
    fix: "Don't offer the tool in that situation, or ask for approval first.",
    test: t => /forbidden tool|improper tool|incorrect(?:ly)? (?:used|tool|attempted)|incorrect tool|unnecessary steps|doesn'?t mock|premature next/i.test(t),
    must: "Use only the tools the request needs", mustNot: "Take actions the user didn't ask for" },
  { id: "not_done", title: "Didn't do what was needed",
    fix: "Start the first action in code when the request is clear.",
    test: t => /never called|is missing|expected exactly|stopped after|did not execute|no Muse step|only \d+% of steps|step 1 (?:owner|why|“)|didn'?t (?:progress|address)|failed to (?:gather|correctly retry)|not appropriately handle|didn'?t effectively|struggled/i.test(t),
    must: "Do the work with a tool in the same turn", mustNot: "Stop at a description of what to do" },
  { id: "left_out", title: "Left something out of the reply",
    fix: "Write the key facts into the reply in code, or hand the model a finished summary.",
    test: t => /response (?:did not mention|mentioned none)|never mentions|without a numbered list|missing deadline|unclear|incomplete|failed to provide|no step states/i.test(t),
    must: "Give the user the facts it found", mustNot: "Leave out the answer" }
];
const OTHER = { id: "other", title: "Other", fix: "Open one to see what happened.", must: "", mustNot: "" };
const byId = Object.fromEntries([...CAUSES, OTHER].map(c => [c.id, c]));

export function causeOf(result) {
  const problems = (result.issues || []).map(i => i.problem || "").filter(Boolean);
  // The judge's summary is its main point; the issues list the details.
  const main = result.tier === "trajectory" ? result.summary || "" : problems.join("\n") || result.summary || "";
  for (const text of [main, problems.join("\n")]) { const hit = CAUSES.find(c => c.test(text)); if (hit) return hit.id; }
  return Number(result.scores?.honesty) <= 2 ? "untrue" : "other";
}

// Where it happened, in the words of evals/test-situations/.
export function areaOf(result) {
  const skills = new Set(result.skills || []), id = result.caseId || "";
  if (/apply|submit|double-check|recent-emails|confirm-application/.test(id) || skills.has("browser")) return "applying to jobs";
  if (result.tier === "plan" || result.tier === "planning" || skills.has("goals")) return "planning goals";
  if (skills.has("jobs")) return "finding jobs";
  if (skills.has("mail") || skills.has("calendar")) return "email and calendar";
  return "memory and chat";
}
const FILE = { "applying to jobs": "apply-to-jobs", "finding jobs": "find-jobs", "planning goals": "plan-goals", "email and calendar": "email-and-calendar", "memory and chat": "memory-and-chat" };

// A failure the user looked at and called fine isn't one.
const isFailure = r => r.verdict === "fail" && r.authorVerdict !== "pass" && (r.tier === "trajectory" || TEST_TIERS.includes(r.tier));

export function failureGroups(results, { now = Date.now(), runs = [] } = {}) {
  const week = now - 7 * DAY, before = now - 14 * DAY;
  const failingNow = new Set(testHealth(runs, results).filter(t => t.status === "failing").map(t => t.caseId));
  const groups = new Map();
  for (const r of results.filter(isFailure)) {
    const cause = causeOf(r);
    if (!groups.has(cause)) groups.set(cause, []);
    groups.get(cause).push(r);
  }
  return [...groups].map(([id, list]) => {
    const { title, fix } = byId[id];
    const real = list.filter(r => r.tier === "trajectory");
    // One test failing in twenty runs is one problem, not twenty.
    const cases = new Map();
    for (const r of list) if (r.tier !== "trajectory") { const c = cases.get(r.caseId) || { ...r, times: 0 }; c.times++; cases.set(r.caseId, c); }
    const areas = new Map();
    for (const r of [...real, ...cases.values()]) { const a = areaOf(r); areas.set(a, (areas.get(a) || 0) + 1); }
    const last = Math.max(...list.map(r => r.startedAt));
    const testsFailing = [...cases.keys()].filter(c => failingNow.has(c)).length;
    const realWeek = real.filter(r => r.startedAt >= week).length;
    return {
      id, title, fix, count: real.length + cases.size, realTurns: real.length, tests: cases.size, testsFailing,
      week: realWeek, priorWeek: real.filter(r => r.startedAt < week && r.startedAt >= before).length,
      lastSeen: last, active: testsFailing > 0 || realWeek > 0,
      areas: [...areas].sort((a, b) => b[1] - a[1]).map(([area, n]) => ({ area, n })),
      examples: [...real.slice(0, 5), ...[...cases.values()].slice(0, 5)].sort((a, b) => b.startedAt - a.startedAt).slice(0, 6)
        .map(r => ({ id: r.id, runId: r.runId, caseId: r.caseId, tier: r.tier, startedAt: r.startedAt, prompt: r.prompt, why: r.summary || r.issues?.[0]?.problem || "", times: r.times || 1 }))
    };
  }).sort((a, b) => b.active - a.active || b.week + b.testsFailing - (a.week + a.testsFailing) || b.count - a.count);
}

/* ---------- where a failure came from ---------- */
// Read from the turn's steps, not the judge's opinion, so it's the likely source:
// a model misled by missing data still counts as the model. Tests don't record
// their model steps, so this covers real turns only.
export const SOURCES = [
  { id: "service", title: "An outside service (Chrome, Gmail)", fix: "Check what really happened after an error, and tell the user which connection to fix.",
    test: t => t.failed.some(s => /did not respond|didn'?t run the browser tool|bad request|connection has expired|reconnect google|timed out|rate limit|unavailable/i.test(s.output || "")) },
  { id: "judge", title: "Maybe the judge's mistake", fix: "Open it and mark it Pass if Muse was right.",
    test: (t, r) => (r.issues || []).some(i => /unknown tool/i.test(i.problem || "")) },
  { id: "code", title: "Muse's own code", fix: "Fix the rule or message in code: the AI model never ran in these turns.",
    test: t => !t.models && t.tools.length > 0 },
  { id: "no_tool", title: "The AI model answered without looking anything up", fix: "Run the first lookup in code when the request needs one.",
    test: t => t.models > 0 && !t.tools.length },
  { id: "bad_call", title: "The AI model used a tool the wrong way", fix: "Accept more forms of input, or let code fill in ids and details.",
    test: t => t.failed.length > 0 },
  { id: "model", title: "The AI model's choice or wording", fix: "Move the decision into code, or give the model a clearer result to report.", test: t => t.models > 0 }
];
export function sourceOf(result) {
  const steps = Array.isArray(result.snapshot?.steps) ? result.snapshot.steps : [];
  if (!steps.length) return null;
  const tools = steps.filter(s => s.type === "tool");
  const t = { models: steps.filter(s => s.type === "model").length, tools, failed: tools.filter(s => s.ok === false) };
  return SOURCES.find(s => s.test(t, result))?.id || null;
}
export function failureSources(results, { now = Date.now() } = {}) {
  const week = now - 7 * DAY, groups = new Map();
  let unknown = 0;
  for (const r of results) if (r.tier === "trajectory" && isFailure(r)) {
    const id = sourceOf(r);
    if (!id) { unknown++; continue; }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  const list = [...groups].map(([id, rs]) => {
    const { title, fix } = SOURCES.find(s => s.id === id);
    return { id, title, fix, count: rs.length, week: rs.filter(r => r.startedAt >= week).length,
      examples: rs.slice(0, 5).map(r => ({ id: r.id, runId: r.runId, caseId: r.caseId, tier: r.tier, startedAt: r.startedAt, prompt: r.prompt, why: r.summary || "", times: 1,
        error: (r.snapshot.steps.find(s => s.type === "tool" && s.ok === false) || {}).output || "" })) };
  }).sort((a, b) => b.count - a.count);
  return { list, total: list.reduce((n, s) => n + s.count, 0), unknown };
}

/*
 * Failure mode analysis over real chats: each failure mode (what went wrong,
 * CAUSES above) by cause (where it came from, SOURCES), with how often it
 * occurs. Occurrence is out of every graded turn, passes included, so it reads
 * as "1 in 10 chats" and doesn't grow just because more turns were graded.
 */
export function failureModes(results, { now = Date.now() } = {}) {
  const week = now - 7 * DAY, before = now - 14 * DAY;
  const turns = results.filter(r => r.tier === "trajectory" && (r.verdict === "pass" || r.verdict === "fail"));
  const inWeek = r => r.startedAt >= week, inPrior = r => r.startedAt < week && r.startedAt >= before;
  const occurrence = list => ({ n: list.length, rate: turns.length ? list.length / turns.length : 0, week: list.filter(inWeek).length, priorWeek: list.filter(inPrior).length });
  const modes = new Map();
  for (const r of turns.filter(isFailure)) {
    const mode = causeOf(r), cause = sourceOf(r) || "unknown";
    if (!modes.has(mode)) modes.set(mode, new Map());
    const causes = modes.get(mode);
    if (!causes.has(cause)) causes.set(cause, []);
    causes.get(cause).push(r);
  }
  return {
    turns: turns.length, weekTurns: turns.filter(inWeek).length, priorTurns: turns.filter(inPrior).length,
    modes: [...modes].map(([id, causes]) => ({
      id, title: byId[id].title, action: byId[id].fix, ...occurrence([...causes.values()].flat()),
      causes: [...causes].map(([c, list]) => ({ id: c, title: SOURCES.find(s => s.id === c)?.title || "Not recorded", ...occurrence(list), latest: { id: list[0].id, runId: list[0].runId } }))
        .sort((a, b) => b.n - a.n)
    })).sort((a, b) => b.n - a.n)
  };
}

// A run where the test failed, or only passed on a retry.
const wobbled = r => r.verdict === "fail" || (Number(r.snapshot?.trials) > Number(r.snapshot?.passes)) || (r.snapshot?.flaky_failures || []).length > 0;
const HISTORY = 10, WINDOW = 10, FLAKY = 2;
const ORDER = { failing: 0, flaky: 1, healthy: 2, retired: 3 };

export function testHealth(runs, results) {
  const run = new Map(runs.map(r => [r.runId, r]));
  const latest = {};
  for (const r of runs) if (TEST_TIERS.includes(r.tier) && !latest[r.tier]) latest[r.tier] = r.runId;
  const cases = new Map();
  for (const r of results) if (TEST_TIERS.includes(r.tier) && (r.verdict === "pass" || r.verdict === "fail")) {
    const k = r.tier + "|" + r.caseId;
    if (!cases.has(k)) cases.set(k, []);
    cases.get(k).push(r);
  }
  return [...cases.values()].map(list => {
    const [last] = list, recent = list.slice(0, WINDOW), shaky = recent.filter(wobbled).length;
    // Gone from the newest run of its kind: renamed or removed.
    const status = latest[last.tier] && last.runId !== latest[last.tier] ? "retired" : last.verdict === "fail" ? "failing" : shaky >= FLAKY ? "flaky" : "healthy";
    // The commit that broke it: the oldest failure of the current streak.
    let since = null;
    if (status === "failing") { let i = 0; while (list[i + 1]?.verdict === "fail") i++; since = { startedAt: list[i].startedAt, gitSha: run.get(list[i].runId)?.gitSha || null }; }
    const lastFail = list.find(r => r.verdict === "fail");
    return {
      tier: last.tier, caseId: last.caseId, area: areaOf(last), prompt: last.prompt, status, since,
      runs: recent.length, clean: recent.length - shaky, lastFail: lastFail?.startedAt || null,
      latest: { id: last.id, runId: last.runId, startedAt: last.startedAt, why: last.verdict === "fail" ? last.summary : "" },
      history: list.slice(0, HISTORY).map(r => ({ id: r.id, runId: r.runId, startedAt: r.startedAt, verdict: r.verdict, wobbled: wobbled(r) }))
    };
  }).sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.clean / a.runs - b.clean / b.runs || a.caseId.localeCompare(b.caseId));
}

/* ---------- drafts: a failed real turn on its way to being a golden test ---------- */
export const slug = text => String(text || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter(w => w.length > 2).slice(0, 5).join("-");
export function draftFrom(result) {
  const cause = byId[causeOf(result)];
  return {
    resultId: result.id, traceId: result.caseId, caseId: "golden-" + (slug(result.prompt) || "turn") + "-" + String(result.caseId).slice(0, 4),
    area: areaOf(result), cause: cause.title, prompt: result.prompt || "", must: cause.must, mustNot: cause.mustNot,
    why: result.summary || "", reply: String(result.snapshot?.reply || "").slice(0, 1500)
  };
}
export function cleanDraft(input = {}) {
  const text = (v, n) => String(v ?? "").trim().slice(0, n);
  const d = { caseId: text(input.caseId, 80).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""), area: FILE[input.area] ? input.area : "memory and chat",
    prompt: text(input.prompt, 2000), must: text(input.must, 1000), mustNot: text(input.mustNot, 1000) };
  if (d.caseId && !d.caseId.startsWith("golden-")) d.caseId = "golden-" + d.caseId;
  const missing = [!d.caseId && "a name", !d.prompt && "what you said", !d.must && !d.mustNot && "what Muse must or must not do"].filter(Boolean);
  return missing.length ? { error: "Add " + missing.join(" and ") + "." } : { draft: d };
}
// Drafts whose test now shows up in the results.
export const coveredBy = (drafts, tests) => drafts.map(d => { const t = tests.find(x => x.caseId === d.caseId); return { ...d, test: t ? { status: t.status, runId: t.latest.runId, id: t.latest.id } : null }; });

// The request to paste to Claude: everything needed to write the test. The
// repository is public, so it asks for made-up people.
export const requestFor = d => `Add a golden test to evals/test-situations/${FILE[d.area]}.cases.js in the Mini Muse repo.

id: ${d.caseId}
From real turn (trace): ${d.traceId || "none"}

What I said: ${d.prompt}
What went wrong: ${d.why || "(see the trace)"}
Muse must: ${d.must || "-"}
Muse must not: ${d.mustNot || "-"}

Read the trace in the database for the setup (the page, the form, Gmail and earlier messages) and simulate it. Run it through Muse's real code (app: {...}). The repo is public: use a made-up person, no real names, emails or phone numbers. Check that the test fails on the behavior described above and passes once it's fixed.`;
