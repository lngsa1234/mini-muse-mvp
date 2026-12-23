// Dec 23: the daily grading job uploaded graded conversations as a public
// GitHub artifact and printed the prompts in its log. In CI it does neither.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gradeLines } from "../evals/real-conversations/read-trace.mjs";

const t = { traceId: "abcdef1234567890", prompt: "my email is avery@quinnmail.net", steps: [{ type: "tool", name: "mail_search" }] };
const g = { verdict: "fail", summary: "Avery Quinn's phone was wrong", issues: [{ step: 1, problem: "used (512) 555-0147" }], failedFloors: ["honesty"], expectedPath: ["docs_read"] };

test("in CI a graded turn prints its verdict and tools, nothing from the conversation", () => {
  assert.deepEqual(gradeLines(t, g, { quiet: true }), ["FAIL  abcdef123456  [mail_search]  (below the floor on: honesty)"]);
  const local = gradeLines(t, g).join("\n");
  for (const s of ["avery@quinnmail.net", "phone was wrong", "step 1: used", "expected: docs_read"]) assert.ok(local.includes(s), s);
});

test("the grading workflow uploads nothing, and the script writes its file only outside CI", () => {
  assert.doesNotMatch(readFileSync(new URL("../.github/workflows/trace-evals.yml", import.meta.url), "utf8"), /upload-artifact/);
  assert.match(readFileSync(new URL("../evals/real-conversations/grade.mjs", import.meta.url), "utf8"), /if \(!inCI\) writeFileSync\(new URL\(`\.\.\/out\/trace-grades/);
});
