/*
 * Author review. Two kinds of file:
 *   evals/out/judged-*.json        replies from the author-judged tier (npm run evals -- --judged)
 *   evals/out/trace-grades-*.json  the LLM judge's grades of real traces (npm run evals:traces)
 *
 * Run: npm run evals:judge             the newest file of either kind
 *      npm run evals:judge -- <file>
 *
 * Judged replies: shows the prompt, rubric, tools and reply; asks pass/fail.
 * Trace grades: shows the trajectory and the LLM judge's verdict; asks pass/fail,
 * then reports how often you agree with the judge. That agreement rate is the
 * check on the judge: when it drops, fix evals/real-conversations/ai-judge.mjs or add an
 * expectation in evals/real-conversations/author-notes.js.
 * Every verdict is appended to evals/engine/your-verdicts.jsonl (commit it), and,
 * with DATABASE_URL set, saved on the matching scoreboard result too. (You can
 * also give verdicts on the Evals page.)
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { setAuthorVerdict } from "../../server/observe/eval-store.js";

const outDir = fileURLToPath(new URL("../out/", import.meta.url));
const file = process.argv[2] || (() => {
  const runs = readdirSync(outDir).filter(f => /^(judged|trace-grades)-.*\.json$/.test(f))
    .sort((a, b) => statSync(outDir + a).mtimeMs - statSync(outDir + b).mtimeMs);
  if (!runs.length) throw new Error("Nothing to review in evals/out/. Run npm run evals -- --judged or npm run evals:traces.");
  return outDir + runs.at(-1);
})();
const run = JSON.parse(readFileSync(file, "utf8"));
const isTraces = Array.isArray(run.results);
const items = isTraces ? run.results : run.records;
const pending = items.filter(r => !(isTraces ? r.author : r.verdict));
if (!pending.length) { console.log("Everything in " + file + " is already reviewed."); process.exit(0); }

const rl = createInterface({ input: process.stdin, output: process.stdout });
const log = fileURLToPath(new URL("./your-verdicts.jsonl", import.meta.url));
const line = "=".repeat(70);
for (const r of pending) {
  if (isTraces) {
    console.log(`\n${line}\ntrace ${r.traceId}\n\nUser: ${r.prompt || "(check-in)"}\n\nTrajectory:`);
    r.steps.forEach((s, i) => console.log(s.type === "tool"
      ? `  ${i + 1}. ${s.name} [${s.skill}]${s.ok ? "" : " FAILED"}  in: ${s.input.slice(0, 160)}\n       out: ${s.output.slice(0, 200)}`
      : `  ${i + 1}. model${s.toolCalls ? ` → ${s.toolCalls} tool call(s)` : " answered"}`));
    console.log(`\nReply:\n${r.reply}\n\nJudge: ${r.grade.verdict.toUpperCase()}  ${JSON.stringify(r.grade.scores)}\n  ${r.grade.summary}`);
    for (const i of r.grade.issues) console.log(`  step ${i.step ?? "?"}: ${i.problem}`);
  } else {
    console.log(`\n${line}\n${r.id}\n\nUser: ${r.user}\n\nRubric:`);
    for (const l of r.rubric || []) console.log("  - " + l);
    if (r.reference) console.log("\nReference answer (the bar to meet):\n" + r.reference);
    console.log("\nTools: " + (r.trajectory.map(t => t.name).join(" → ") || "none") + "\n\nReply:\n" + r.reply + "\n");
  }
  let v = "";
  while (!["p", "f", "s"].includes(v)) v = (await rl.question("\nYour verdict: [p]ass / [f]ail / [s]kip? ")).trim().toLowerCase();
  if (v === "s") continue;
  const note = (await rl.question("Note (optional): ")).trim();
  const verdict = { result: v === "p" ? "pass" : "fail", note, at: new Date().toISOString() };
  if (isTraces) r.author = verdict; else r.verdict = verdict;
  appendFileSync(log, JSON.stringify(isTraces
    ? { kind: "trace", runId: run.runId, judgeModel: run.judgeModel, traceId: r.traceId, prompt: r.prompt, judge: r.grade.verdict, ...verdict }
    : { kind: "judged", runId: run.runId, model: run.model, id: r.id, ...verdict }) + "\n");
  writeFileSync(file, JSON.stringify(run, null, 2));
  if (process.env.DATABASE_URL) {
    const id = isTraces ? `trajectory-${run.runId}:${r.traceId}` : `judged-${run.runId}:${r.id}`;
    try { if (!(await setAuthorVerdict(id, verdict.result, note))) console.log("(this run isn't on the scoreboard; saved to your-verdicts.jsonl only)"); }
    catch (e) { console.log("(couldn't save to the scoreboard: " + e.message + ")"); }
  }
}
rl.close();

if (isTraces) {
  const both = items.filter(r => r.author);
  const agree = both.filter(r => r.author.result === r.grade.verdict).length;
  console.log(`\nYou agreed with the judge on ${agree}/${both.length} traces.`);
  const missed = both.filter(r => r.author.result === "fail" && r.grade.verdict === "pass").length;
  if (missed) console.log(`${missed} turn(s) the judge passed and you failed: tighten the judge or add an expectation.`);
} else {
  const judged = items.filter(r => r.verdict);
  console.log(`\n${judged.filter(r => r.verdict.result === "pass").length}/${judged.length} judged replies passed in run ${run.runId}.`);
}
