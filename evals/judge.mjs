/*
 * Review the author-judged replies from the latest eval run.
 *
 * Run: npm run evals:judge             the newest evals/out/judged-*.json
 *      npm run evals:judge -- <file>   a specific run (e.g. downloaded from CI)
 *
 * For each reply it shows the prompt, the rubric, the tools used and the reply,
 * then asks p (pass), f (fail) or s (skip) and an optional note. Verdicts are
 * saved in the run file and appended to evals/suite/verdicts.jsonl, which is
 * committed so the history of judgments travels with the repo.
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const outDir = fileURLToPath(new URL("./out/", import.meta.url));
const file = process.argv[2] || (() => {
  const runs = readdirSync(outDir).filter(f => /^judged-.*\.json$/.test(f)).sort();
  if (!runs.length) throw new Error("No judged runs in evals/out/. Run: npm run evals -- --judged");
  return outDir + runs.at(-1);
})();
const run = JSON.parse(readFileSync(file, "utf8"));
const pending = run.records.filter(r => !r.verdict);
if (!pending.length) { console.log("Everything in " + file + " is already judged."); process.exit(0); }

const rl = createInterface({ input: process.stdin, output: process.stdout });
const log = fileURLToPath(new URL("./suite/verdicts.jsonl", import.meta.url));
for (const r of pending) {
  console.log("\n" + "=".repeat(70) + "\n" + r.id + "\n\nUser: " + r.user + "\n\nRubric:");
  for (const line of r.rubric || []) console.log("  - " + line);
  console.log("\nTools: " + (r.trajectory.map(t => t.name).join(" → ") || "none"));
  console.log("\nReply:\n" + r.reply + "\n");
  let v = "";
  while (!["p", "f", "s"].includes(v)) v = (await rl.question("[p]ass / [f]ail / [s]kip? ")).trim().toLowerCase();
  if (v === "s") continue;
  const note = (await rl.question("Note (optional): ")).trim();
  r.verdict = { result: v === "p" ? "pass" : "fail", note, at: new Date().toISOString() };
  appendFileSync(log, JSON.stringify({ runId: run.runId, model: run.model, id: r.id, ...r.verdict }) + "\n");
  writeFileSync(file, JSON.stringify(run, null, 2));
}
rl.close();
const judged = run.records.filter(r => r.verdict);
console.log(`\n${judged.filter(r => r.verdict.result === "pass").length}/${judged.length} judged replies passed in run ${run.runId}.`);
