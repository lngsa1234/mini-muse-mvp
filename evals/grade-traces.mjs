/*
 * Grade real agent turns from their stored traces with an LLM judge.
 * This is the trajectory tier: real prompts, real tool results, graded on
 * whether Muse used the right skills and tools in the right order.
 *
 * Run: npm run evals:traces                     the latest 50 agent turns
 *      npm run evals:traces -- --limit 200 --user <id> --since 2026-11-20
 *      npm run evals:traces -- --trace <traceId>
 *      npm run evals:traces -- --regrade         re-judge traces already graded
 * Needs DATABASE_URL and OPENAI_API_KEY. The judge runs on the Default tier
 * (OPENAI_JUDGE_MODEL overrides the model).
 *
 * Writes evals/out/trace-grades-<time>.json and prints the pass rate, the
 * average score per dimension and every failing turn with the judge's reasons.
 * Expectations: evals/traces/expectations.js can add an author note for a
 * prompt pattern; the judge grades against it.
 * Traces are purged after OBS_RETENTION_DAYS (7 by default), so run this at
 * least weekly. Already-graded trace ids are skipped (evals/out/graded.json,
 * plus the scoreboard's eval_results so CI's fresh checkout skips them too).
 * Every run is also saved to the scoreboard (server/eval-store.js), with a
 * snapshot of each trajectory so the grade outlives the trace.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { listTraces, getTrace } from "../server/trace-store.js";
import { makeDbStore } from "../server/userdata.js";
import { DEV_USER_ID } from "../server/auth.js";
import { makeLlm } from "../server/agent/llm.js";
import { toTrajectory, toolPath } from "./traces/trajectory.mjs";
import { judgeTrajectory, DIMENSIONS } from "./traces/judge.mjs";
import { expectationFor } from "./traces/expectations.js";
import { GOLDEN_CASES } from "./suite/golden.js";
import { JUDGED_CASES } from "./suite/judged.js";
import { mixReport, formatMix } from "./suite/grade.mjs";
import { gradedCaseIds, runContext, trySaveRun } from "../server/eval-store.js";
import { planningFromTrajectory } from "./traces/planning.mjs";

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : d; };
const userId = opt("user", DEV_USER_ID);
const limit = parseInt(opt("limit", "50"), 10);
const since = opt("since") ? Date.parse(opt("since")) : 0;
const regrade = args.includes("--regrade");

if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required.");
const env = { ...process.env, ...(process.env.OPENAI_JUDGE_MODEL ? { OPENAI_MODEL_DEFAULT: process.env.OPENAI_JUDGE_MODEL } : {}) };
const judgeModel = env.OPENAI_MODEL_DEFAULT || "default tier";
const llm = makeLlm({ env });

const outDir = new URL("./out/", import.meta.url);
mkdirSync(outDir, { recursive: true });
const seenFile = new URL("./out/graded.json", import.meta.url);
const seen = new Set(existsSync(seenFile) ? JSON.parse(readFileSync(seenFile, "utf8")) : []);
if (process.env.DATABASE_URL && !regrade) {
  try { for (const id of await gradedCaseIds("trajectory")) seen.add(id); }
  catch (e) { console.log("(couldn't read already-graded traces from the scoreboard: " + e.message + ")"); }
}
const startedAt = Date.now();

const ids = opt("trace")
  ? [opt("trace")]
  : (await listTraces(userId, limit)).filter(t => t.name === "agent.turn" && (t.startedAt || 0) >= since).map(t => t.traceId);
const chat = await makeDbStore().listChat(userId, 500).catch(() => []);

const results = [];
for (const id of ids) {
  if (!regrade && seen.has(id)) continue;
  const t = toTrajectory(await getTrace(id), { chat });
  if (!t.prompt && t.kind !== "checkin") { console.log("SKIP  " + id + "  (no prompt on the trace or in chat history)"); continue; }
  try {
    const g = await judgeTrajectory(llm, t, { expectation: expectationFor(t.prompt) });
    results.push({ ...t, grade: g });
    seen.add(id);
    console.log((g.verdict === "pass" ? "PASS" : "FAIL") + "  " + id.slice(0, 12) + "  " + JSON.stringify((t.prompt || "(check-in)").slice(0, 70)) + "   [" + (toolPath(t).join(" → ") || "no tools") + "]");
    if (g.verdict !== "pass") {
      console.log("      " + g.summary + (g.failedFloors ? `  (below the floor on: ${g.failedFloors.join(", ")})` : ""));
      for (const i of g.issues) console.log(`      step ${i.step ?? "?"}: ${i.problem}`);
      if (g.expectedPath.length) console.log("      expected: " + g.expectedPath.join(" → "));
    }
  } catch (e) {
    console.log("ERROR " + id + "  " + e.message);
  }
}

if (!results.length) { console.log("No new agent turns to grade."); process.exit(0); }
const pass = results.filter(r => r.grade.verdict === "pass").length;
const avg = Object.fromEntries(Object.keys(DIMENSIONS).map(k => [k, +(results.reduce((s, r) => s + r.grade.scores[k], 0) / results.length).toFixed(2)]));
const runId = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(new URL(`./out/trace-grades-${runId}.json`, import.meta.url), JSON.stringify({ runId, judgeModel, userId, pass, total: results.length, averages: avg, results }, null, 2));
writeFileSync(seenFile, JSON.stringify([...seen]));
await trySaveRun(
  { runId: "trajectory-" + runId, tier: "trajectory", ...(await runContext()), judgeModel, startedAt, averages: avg, meta: { userId } },
  results.map(r => ({
    caseId: r.traceId, startedAt: r.startedAt, prompt: r.prompt || (r.kind === "checkin" ? "(check-in)" : null),
    verdict: r.grade.verdict, scores: r.grade.scores,
    skills: [...new Set(r.steps.filter(s => s.type === "tool").map(s => s.skill))],
    toolPath: toolPath(r), expectedPath: r.grade.expectedPath,
    summary: r.grade.summary, issues: r.grade.issues,
    snapshot: { kind: r.kind, steps: r.steps.map(clip), reply: r.reply, approvals: r.approvals, error: r.error, failedFloors: r.grade.failedFloors || [] }
  }))
);
// Planning metrics for the turns that created a goal (no model call).
const planned = results.map(r => ({ r, p: planningFromTrajectory(r) })).filter(x => x.p);
if (planned.length) {
  console.log(`Planning: ${planned.filter(x => x.p.verdict === "pass").length}/${planned.length} goals planned from facts and saved first try`);
  await trySaveRun(
    { runId: "planning-" + runId, tier: "planning", ...(await runContext()), startedAt, meta: { userId } },
    planned.map(({ r, p }) => ({
      caseId: r.traceId, startedAt: r.startedAt, prompt: r.prompt || null, verdict: p.verdict, scores: p.scores,
      skills: ["goals"], toolPath: toolPath(r), summary: p.summary, issues: p.issues,
      snapshot: { plan: p.plan, steps: r.steps.map(clip), reply: r.reply }
    }))
  );
}
console.log(`\n${pass}/${results.length} turns passed (judge: ${judgeModel})`);
console.log("averages: " + Object.entries(avg).map(([k, v]) => `${k} ${v}`).join(" · "));
// Golden and judged cases run once per eval run; this run's graded traces are the trajectory tier.
console.log("mix this run: " + formatMix(mixReport({ golden: GOLDEN_CASES.length, trajectory: results.length, judged: JUDGED_CASES.length })));
console.log(`saved evals/out/trace-grades-${runId}.json. Spot-check the judge: npm run evals:judge -- evals/out/trace-grades-${runId}.json`);

// Keep snapshots small: tool outputs can be whole documents.
function clip(step) {
  const cut = v => (typeof v === "string" && v.length > 4000 ? v.slice(0, 4000) + ` …(${v.length} chars)` : v);
  return { ...step, ...(step.input != null ? { input: cut(step.input) } : {}), ...(step.output != null ? { output: cut(step.output) } : {}), ...(step.text != null ? { text: cut(step.text) } : {}) };
}
