/*
 * Opt-in live agent evaluation runner.
 *
 * The suite (evals/suite/), in three tiers:
 *   --golden       fixed input, mocked tools, exact tool sequence + expected output   (~5%)
 *   --trajectory   real prompts, graded on skills and tools used, in order             (~80%)
 *   --judged       open-ended turns recorded for the author to judge (never fails)    (~15%)
 *   --suite        all three (the default)
 * The older single-reply checks:
 *   --product      evals/cases.js       --general   evals/general-cases.js
 *   --all          the suite and both check sets
 * Options:
 *   --trials N     run each trajectory case N times; it passes when at least
 *                  ceil(N * 2/3) runs pass (default 1)
 *   --only <id>    run one case (any tier)
 *
 * Requires OPENAI_API_KEY in .env. It makes paid model requests and exits
 * non-zero when a golden, trajectory or check case regresses.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { EVAL_CASES } from "./cases.js";
import { GENERAL_EVAL_CASES } from "./general-cases.js";
import { GOLDEN_CASES } from "./suite/golden.js";
import { TRAJECTORY_CASES } from "./suite/trajectory.js";
import { JUDGED_CASES } from "./suite/judged.js";
import { makeLlm } from "../server/agent/llm.js";
import { askMuse } from "./muse.mjs";
import { checkReply } from "./check.mjs";
import { runAgent } from "./suite/agent.mjs";
import { gradeGolden, gradeTrajectory, mixReport, formatMix } from "./suite/grade.mjs";

const args = process.argv.slice(2);
const flag = name => args.includes("--" + name);
const opt = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("OPENAI_API_KEY is required to run live evals.");

// Muse's own client and model routing (the Fast tier); OPENAI_EVAL_MODEL overrides the model.
const env = { ...process.env, ...(process.env.OPENAI_EVAL_MODEL ? { OPENAI_MODEL_QUICK: process.env.OPENAI_EVAL_MODEL } : {}) };
const model = env.OPENAI_MODEL_QUICK || "gpt-4o-mini";
const llm = makeLlm({ env });

const picked = ["golden", "trajectory", "judged", "product", "general"].filter(flag);
const sets = new Set(flag("all") ? ["golden", "trajectory", "judged", "product", "general"]
  : flag("suite") || !picked.length ? ["golden", "trajectory", "judged", ...picked] : picked);
const trials = Math.max(1, parseInt(opt("trials") || "1", 10));
const only = opt("only");
const keep = list => (only ? list.filter(c => c.id === only) : list);

const shown = text => String(text || "").slice(0, 600)
  .replace(/[^\x20-\x7E\n]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase())
  .split("\n").join("\n             ");
const trail = calls => calls.map(c => c.name).join(" → ") || "no tools";

const summary = [];
let hardFailures = 0;
function report(label, results) {
  const failed = results.filter(r => !r.pass);
  hardFailures += failed.length;
  summary.push(`${label}: ${results.length - failed.length}/${results.length} passed`);
}

if (sets.has("golden") || sets.has("trajectory") || sets.has("judged")) {
  console.log("Suite mix: " + formatMix(mixReport({ golden: GOLDEN_CASES.length, trajectory: TRAJECTORY_CASES.length, judged: JUDGED_CASES.length })));
  const seeds = TRAJECTORY_CASES.filter(c => c.source === "seed").length;
  if (seeds) console.log(`(${seeds} of ${TRAJECTORY_CASES.length} trajectory prompts are seeds, not yet real prompts: npm run evals:harvest)`);
  console.log("");
}

if (sets.has("golden")) {
  console.log("Golden cases");
  const results = [];
  for (const c of keep(GOLDEN_CASES)) {
    const run = await runAgent(llm, c, { strict: true });
    const failures = gradeGolden(c, run);
    results.push({ pass: !failures.length });
    console.log((failures.length ? "FAIL" : "PASS") + "  " + c.id + "   [" + trail(run.calls) + "]");
    for (const f of failures) console.log("      " + f);
    if (failures.length && run.text) console.log("      reply: " + shown(run.text));
  }
  report("golden", results);
  console.log("");
}

if (sets.has("trajectory")) {
  console.log("Trajectory cases" + (trials > 1 ? ` (${trials} trials each)` : ""));
  const need = Math.ceil(trials * 2 / 3);
  const results = [];
  for (const c of keep(TRAJECTORY_CASES)) {
    const runs = [];
    for (let i = 0; i < trials; i++) {
      const run = await runAgent(llm, c);
      runs.push({ run, failures: gradeTrajectory(c.expect, run) });
    }
    const passes = runs.filter(r => !r.failures.length).length;
    const pass = passes >= need;
    results.push({ pass });
    const paths = [...new Set(runs.map(r => trail(r.run.calls)))].join(" | ");
    console.log((pass ? "PASS" : "FAIL") + "  " + c.id + (trials > 1 ? ` (${passes}/${trials})` : "") + "   [" + paths + "]");
    if (!pass) for (const f of new Set(runs.flatMap(r => r.failures))) console.log("      " + f);
  }
  report("trajectory", results);
  console.log("");
}

if (sets.has("judged")) {
  console.log("Author-judged cases (recorded for review)");
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const records = [];
  for (const c of keep(JUDGED_CASES)) {
    const run = await runAgent(llm, c);
    records.push({ id: c.id, user: c.user, rubric: c.rubric, model, trajectory: run.calls.map(({ name, skill, input, error }) => ({ name, skill, input, ...(error ? { error } : {}) })), reply: run.text, verdict: null });
    console.log("REVIEW  " + c.id + "   [" + trail(run.calls) + "]");
  }
  if (records.length) {
    mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
    const file = new URL(`./out/judged-${runId}.json`, import.meta.url);
    writeFileSync(file, JSON.stringify({ runId, model, records }, null, 2));
    console.log(`\n${records.length} replies waiting for your review: npm run evals:judge`);
    summary.push(`judged: ${records.length} awaiting review`);
  }
  console.log("");
}

async function runChecks(label, cases) {
  console.log(label + " checks");
  const results = [];
  for (const c of keep(cases)) {
    const reply = await askMuse(llm, c);
    const failures = checkReply(c, reply);
    results.push({ pass: !failures.length });
    console.log((failures.length ? "FAIL" : "PASS") + "  " + c.id);
    for (const f of failures) console.log("      " + f);
    if (failures.length && reply.text) console.log("      reply: " + shown(reply.text));
  }
  report(label, results);
  console.log("");
}
if (sets.has("product")) await runChecks("product", EVAL_CASES);
if (sets.has("general")) await runChecks("general", GENERAL_EVAL_CASES);

console.log(summary.join("\n") + `\nmodel: ${model}`);
if (hardFailures) process.exitCode = 1;
