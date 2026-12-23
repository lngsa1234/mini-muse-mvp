/*
 * Opt-in live agent evaluation runner.
 *
 * The suite (evals/test-situations/). The trajectory tier (~80%) is NOT here: it is real
 * traces graded by an LLM judge (npm run evals:traces).
 *   --golden       fixed input, mocked tools, exact tool sequence + expected output   (~5%)
 *   --judged       open-ended turns recorded for the author to judge (never fails)    (~15%)
 *   --smoke        pre-merge path checks with mocked tools (not counted in the mix)
 *   --plan         goal planning, with the real plan_context and plan check
 *                  (not counted in the mix)
 *   --suite        golden, smoke, judged and plan (the default)
 * The older single-reply checks:
 *   --product      evals/older-checks/product-checks.js       --general   evals/older-checks/general-checks.js
 *   --all          the suite and both check sets
 * Options:
 *   --trials N     run each golden, plan and smoke case up to N times; the
 *                  majority decides (default 1; CI uses 3, see engine/trials.mjs)
 *   --retry        one try per case, a second only if it fails (CI on a push)
 *   --only <id>    run one case (any tier)
 *   --changed <commit>  only the cases that the files changed since then could
 *                  affect (engine/pick-cases.mjs)
 *
 * Requires OPENAI_API_KEY in .env. It makes paid model requests and exits
 * non-zero when a golden, smoke or check case regresses.
 * With DATABASE_URL set, each tier's results are saved to the eval scoreboard
 * (server/observe/eval-store.js); without it the run still works and just isn't saved.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { EVAL_CASES } from "../older-checks/product-checks.js";
import { GENERAL_EVAL_CASES } from "../older-checks/general-checks.js";
import { GOLDEN_CASES, SMOKE_CASES, JUDGED_CASES, PLAN_CASES } from "./collect-cases.js";
import { planMocks } from "./simulated/plan-tools.mjs";
import { makeLlm } from "../../server/agent/model/llm.js";
import { askMuse } from "./muse.mjs";
import { checkReply } from "./check-reply.mjs";
import { runAgent } from "./run-model-only.mjs";
import { runApp, planApp } from "./run-full-app.mjs";
import { settle } from "./trials.mjs";
import { gradeGolden, gradeTrajectory, gradePlan } from "./score.mjs";
import { execFileSync } from "node:child_process";
import { pickCases } from "./pick-cases.mjs";
import { skillOf } from "./run-model-only.mjs";
import { runContext, trySaveRun } from "../../server/observe/eval-store.js";

const args = process.argv.slice(2);
const flag = name => args.includes("--" + name);
const opt = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("OPENAI_API_KEY is required to run live evals.");

// Muse's own client and model routing (the Fast tier); OPENAI_EVAL_MODEL overrides the model.
const env = { ...process.env, ...(process.env.OPENAI_EVAL_MODEL ? { OPENAI_MODEL_QUICK: process.env.OPENAI_EVAL_MODEL } : {}) };
const model = env.OPENAI_MODEL_QUICK || "gpt-4o-mini";
const llm = makeLlm({ env });

const picked = ["golden", "smoke", "judged", "plan", "product", "general"].filter(flag);
const sets = new Set(flag("all") ? ["golden", "smoke", "judged", "plan", "product", "general"]
  : flag("suite") || !picked.length ? ["golden", "smoke", "judged", "plan", ...picked] : picked);
const trials = Math.max(1, parseInt(opt("trials") || "1", 10));
const only = opt("only");
const retry = flag("retry");
const since = opt("changed");
let changed = null;
if (since) {
  const files = execFileSync("git", ["diff", "--name-only", since, "HEAD"], { encoding: "utf8" }).split("\n").filter(Boolean);
  changed = pickCases(files);
  console.log(changed.ids.size ? `${changed.ids.size} case${changed.ids.size === 1 ? "" : "s"} for this change (${changed.areas.join(", ")})\n` : "Nothing in this change affects the model's behavior: no cases to run.");
  if (!changed.ids.size) process.exit(0);
}
const keep = list => list.filter(c => (!only || c.id === only) && (!changed || changed.ids.has(c.id)));

const shown = text => String(text || "").slice(0, 600)
  .replace(/[^\x20-\x7E\n]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase())
  .split("\n").join("\n             ");
const trail = calls => calls.map(c => c.name).join(" → ") || "no tools";
// A case's mocks may be a factory (fresh state per run, e.g. the job market).
const ownMocks = c => (typeof c.mocks === "function" ? c.mocks() : c.mocks || {});
// Planning runs the real code, with the case's Library and connections.
// find_jobs keeps planMocks' version, which wraps the case's own mock with the real guard.
const withPlanning = c => { const plan = planMocks(c); return { ...c, mocks: { ...plan, ...ownMocks(c), find_jobs: plan.find_jobs } }; };

const summary = [];
let hardFailures = 0;
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const toSave = []; // [{ tier, startedAt, results }] saved to the scoreboard at the end
function report(label, results, startedAt) {
  const failed = results.filter(r => !r.pass);
  hardFailures += failed.length;
  summary.push(`${label}: ${results.length - failed.length}/${results.length} passed`);
  toSave.push({ tier: label, startedAt, results });
}
// One scoreboard row per case.
const row = (c, pass, failures, run, extra = {}) => ({
  pass, caseId: c.id, prompt: c.user ?? c.prompt ?? null, verdict: pass ? "pass" : "fail",
  toolPath: (run?.calls || []).map(x => x.name),
  skills: [...new Set((run?.calls || []).map(x => x.skill || skillOf(x.name)))],
  expectedPath: c.expect?.calls || [],
  summary: failures.join("; "), issues: failures.map(problem => ({ step: null, problem })),
  snapshot: { reply: String(run?.text || "").slice(0, 4000), calls: (run?.calls || []).map(({ name, input, error }) => ({ name, input, ...(error ? { error } : {}) })), ...extra }
});

// One tier: every case to a verdict, printed and kept for the scoreboard.
// once(c) -> { run, failures, extra?, note? }
async function runTier(label, title, cases, once) {
  if (changed && !keep(cases).length) return;
  console.log(title + (retry ? " (one try, a second if it fails)" : trials > 1 ? ` (up to ${trials} tries each, the majority decides)` : ""));
  const t0 = Date.now();
  const results = [];
  for (const c of keep(cases)) {
    const { pass, passes, runs, flaky, shown: s, failures } = await settle(() => once(c), trials, { retry });
    results.push({ ...row(c, pass, pass ? [] : failures, s.run, { trials: runs.length, passes, ...(flaky ? { flaky_failures: failures } : {}), ...(s.extra?.snapshot || {}) }), ...(s.extra?.scores ? { scores: s.extra.scores } : {}) });
    const paths = [...new Set(runs.map(r => trail(r.run.calls)))].join(" | ");
    console.log((pass ? "PASS" : "FAIL") + "  " + c.id + (trials > 1 ? ` (${passes}/${runs.length})` : "") + (flaky ? " FLAKY" : "") + "   [" + paths + "]" + (s.note ? "  " + s.note : ""));
    if (!pass || flaky) for (const f of failures) console.log("      - " + f);
    const failed = runs.find(r => r.failures.length);
    if (failed?.run.text) console.log("      reply: " + shown(failed.run.text));
  }
  report(label, results, t0);
  console.log("");
}

if (sets.has("golden")) await runTier("golden", "Golden cases", GOLDEN_CASES, async c => {
  const run = c.app ? await runApp(llm, c) : await runAgent(llm, c, { strict: true });
  return { run, failures: gradeGolden(c, run) };
});

if (sets.has("plan")) await runTier("plan", "Plan cases", PLAN_CASES, async c => {
  const run = await runApp(llm, c, { app: planApp(c) });
  const { failures, metrics } = gradePlan(c, run);
  const made = run.calls.find(x => x.name === "create_goal" && !x.error);
  return { run, failures, extra: { scores: metrics, snapshot: { plan: run.goal?.steps || made?.input?.steps || [] } }, note: Object.entries(metrics).map(([k, v]) => `${k}=${v}`).join(" ") };
});

if (sets.has("smoke")) await runTier("smoke", "Smoke cases (mocked tools)", SMOKE_CASES, async c => {
  const run = await runAgent(llm, c);
  return { run, failures: gradeTrajectory(c.expect, run) };
});

if (sets.has("judged") && !changed) {
  console.log("Author-judged cases (recorded for review)");
  const runId = runStamp;
  const t0 = Date.now();
  const records = [];
  for (const c of keep(JUDGED_CASES)) {
    const run = await runAgent(llm, withPlanning(c));
    records.push({ id: c.id, user: c.user, rubric: c.rubric, ...(c.reference ? { reference: c.reference } : {}), model, trajectory: run.calls.map(({ name, skill, input, error }) => ({ name, skill, input, ...(error ? { error } : {}) })), reply: run.text, verdict: null });
    console.log("REVIEW  " + c.id + "   [" + trail(run.calls) + "]");
  }
  if (records.length) {
    mkdirSync(new URL("../out/", import.meta.url), { recursive: true });
    const file = new URL(`../out/judged-${runId}.json`, import.meta.url);
    writeFileSync(file, JSON.stringify({ runId, model, records }, null, 2));
    console.log(`\n${records.length} replies waiting for your review: npm run evals:judge`);
    summary.push(`judged: ${records.length} awaiting review`);
    toSave.push({ tier: "judged", startedAt: t0, results: records.map(r => ({
      caseId: r.id, prompt: r.user, verdict: "pending",
      toolPath: r.trajectory.map(x => x.name), skills: [...new Set(r.trajectory.map(x => x.skill || skillOf(x.name)))],
      summary: "", issues: [], snapshot: { rubric: r.rubric, ...(r.reference ? { reference: r.reference } : {}), reply: r.reply, calls: r.trajectory }
    })) });
  }
  console.log("");
}

async function runChecks(label, cases) {
  console.log(label + " checks");
  const t0 = Date.now();
  const results = [];
  for (const c of keep(cases)) {
    const reply = await askMuse(llm, c);
    const failures = checkReply(c, reply);
    results.push(row(c, !failures.length, failures, { text: reply.text, calls: reply.calls || reply.toolCalls || [] }));
    console.log((failures.length ? "FAIL" : "PASS") + "  " + c.id);
    for (const f of failures) console.log("      " + f);
    if (failures.length && reply.text) console.log("      reply: " + shown(reply.text));
  }
  report(label, results, t0);
  console.log("");
}
if (sets.has("product")) await runChecks("product", EVAL_CASES);
if (sets.has("general")) await runChecks("general", GENERAL_EVAL_CASES);

console.log(summary.join("\n") + `\nmodel: ${model}`);
if (toSave.length && !only) {
  const ctx = await runContext();
  for (const t of toSave) {
    await trySaveRun({ runId: `${t.tier}-${runStamp}`, tier: t.tier, ...ctx, model, startedAt: t.startedAt, meta: { trials: retry ? 2 : trials, ...(changed ? { partial: true, areas: changed.areas } : {}) } },
      t.results.map(({ pass, ...r }) => r));
  }
}
if (hardFailures) process.exitCode = 1;
