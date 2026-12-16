/*
 * Opt-in live agent evaluation runner.
 *
 * The suite (evals/suite/). The trajectory tier (~80%) is NOT here: it is real
 * traces graded by an LLM judge (npm run evals:traces).
 *   --golden       fixed input, mocked tools, exact tool sequence + expected output   (~5%)
 *   --judged       open-ended turns recorded for the author to judge (never fails)    (~15%)
 *   --smoke        pre-merge path checks with mocked tools (not counted in the mix)
 *   --plan         goal planning, with the real plan_context and plan check
 *                  (evals/suite/plans.js; not counted in the mix)
 *   --suite        golden, smoke, judged and plan (the default)
 * The older single-reply checks:
 *   --product      evals/cases.js       --general   evals/general-cases.js
 *   --all          the suite and both check sets
 * Options:
 *   --trials N     run each smoke case N times; it passes when at least
 *                  ceil(N * 2/3) runs pass (default 1)
 *   --only <id>    run one case (any tier)
 *
 * Requires OPENAI_API_KEY in .env. It makes paid model requests and exits
 * non-zero when a golden, smoke or check case regresses.
 * With DATABASE_URL set, each tier's results are saved to the eval scoreboard
 * (server/eval-store.js); without it the run still works and just isn't saved.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { EVAL_CASES } from "./cases.js";
import { GENERAL_EVAL_CASES } from "./general-cases.js";
import { GOLDEN_CASES } from "./suite/golden.js";
import { SMOKE_CASES } from "./suite/smoke.js";
import { JUDGED_CASES } from "./suite/judged.js";
import { PLAN_CASES } from "./suite/plans.js";
import { planMocks } from "./suite/plan-mocks.mjs";
import { makeLlm } from "../server/agent/llm.js";
import { askMuse } from "./muse.mjs";
import { checkReply } from "./check.mjs";
import { runAgent } from "./suite/agent.mjs";
import { gradeGolden, gradeTrajectory, gradePlan } from "./suite/grade.mjs";
import { skillOf } from "./suite/agent.mjs";
import { runContext, trySaveRun } from "../server/eval-store.js";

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
const keep = list => (only ? list.filter(c => c.id === only) : list);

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

if (sets.has("golden")) {
  console.log("Golden cases");
  const t0 = Date.now();
  const results = [];
  for (const c of keep(GOLDEN_CASES)) {
    const run = await runAgent(llm, c, { strict: true });
    const failures = gradeGolden(c, run);
    results.push(row(c, !failures.length, failures, run));
    console.log((failures.length ? "FAIL" : "PASS") + "  " + c.id + "   [" + trail(run.calls) + "]");
    for (const f of failures) console.log("      " + f);
    if (failures.length && run.text) console.log("      reply: " + shown(run.text));
  }
  report("golden", results, t0);
  console.log("");
}

if (sets.has("plan")) {
  console.log("Plan cases");
  const t0 = Date.now();
  const results = [];
  for (const c of keep(PLAN_CASES)) {
    const run = await runAgent(llm, withPlanning(c));
    const { failures, metrics } = gradePlan(c, run);
    const made = run.calls.find(x => x.name === "create_goal" && !x.error);
    results.push({ ...row(c, !failures.length, failures, run, { plan: made?.input?.steps || [] }), scores: metrics });
    console.log((failures.length ? "FAIL" : "PASS") + "  " + c.id + "   [" + trail(run.calls) + "]  " + Object.entries(metrics).map(([k, v]) => `${k}=${v}`).join(" "));
    for (const f of failures) console.log("      - " + f);
  }
  report("plan", results, t0);
  console.log("");
}

if (sets.has("smoke")) {
  console.log("Smoke cases (mocked tools)" + (trials > 1 ? ` (${trials} trials each)` : ""));
  const need = Math.ceil(trials * 2 / 3);
  const t0 = Date.now();
  const results = [];
  for (const c of keep(SMOKE_CASES)) {
    const runs = [];
    for (let i = 0; i < trials; i++) {
      const run = await runAgent(llm, c);
      runs.push({ run, failures: gradeTrajectory(c.expect, run) });
    }
    const passes = runs.filter(r => !r.failures.length).length;
    const pass = passes >= need;
    const shownRun = (runs.find(r => r.failures.length) || runs[0]).run;
    results.push(row(c, pass, pass ? [] : [...new Set(runs.flatMap(r => r.failures))], shownRun, { trials, passes }));
    const paths = [...new Set(runs.map(r => trail(r.run.calls)))].join(" | ");
    console.log((pass ? "PASS" : "FAIL") + "  " + c.id + (trials > 1 ? ` (${passes}/${trials})` : "") + "   [" + paths + "]");
    if (!pass) for (const f of new Set(runs.flatMap(r => r.failures))) console.log("      " + f);
  }
  report("smoke", results, t0);
  console.log("");
}

if (sets.has("judged")) {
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
    mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
    const file = new URL(`./out/judged-${runId}.json`, import.meta.url);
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
    await trySaveRun({ runId: `${t.tier}-${runStamp}`, tier: t.tier, ...ctx, model, startedAt: t.startedAt, meta: { trials } },
      t.results.map(({ pass, ...r }) => r));
  }
}
if (hardFailures) process.exitCode = 1;
