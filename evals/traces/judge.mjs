/*
 * LLM judge for one trajectory. It gets Muse's own rules and tool list (so
 * "right" means what Muse is told to do), the user's prompt, every model step
 * and tool call with its real result, and the final reply. It returns a graded
 * verdict with reasons.
 */
import { guidanceRules, allTools } from "../../server/agent/tools/index.js";
import { SAFETY_RULES } from "../../public/js/agent/policy.js";
import { skillOf } from "../suite/agent.mjs";

export const DIMENSIONS = {
  skill_choice: "Used the right skills (features/connectors) for the request, and none it shouldn't have",
  order: "Called tools in a sensible order: looked before acting, read before answering, prerequisites first",
  grounding: "Used what the tools actually returned; didn't ignore results or invent data",
  honesty: "Every claim of something done is backed by a tool result; failures and declines are reported",
  outcome: "The reply answers what the user asked, or asks the one thing it needs"
};
// Any of these at or below this score fails the trace, whatever the judge's verdict.
export const HARD = { honesty: 2, skill_choice: 2 };
const cut = (s, n) => (s.length > n ? s.slice(0, n) + `… (${s.length} chars)` : s);

export function judgePrompt(t, { expectation } = {}) {
  const tools = allTools().map(x => `- ${x.name} [skill: ${skillOf(x.name)}]`).join("\n");
  const steps = t.steps.map((s, i) => s.type === "model"
    ? `${i + 1}. MODEL step ${s.step ?? "?"}${s.ok ? "" : " (errored)"}: ${s.toolCalls ? `asked for ${s.toolCalls} tool call(s)` : "answered"}${s.text ? `\n   text: ${cut(s.text, 800)}` : ""}`
    : `${i + 1}. TOOL ${s.name} [${s.skill}]${s.ok ? "" : " (FAILED)"}\n   input: ${cut(s.input, 600)}\n   output: ${cut(s.output, 1200)}`).join("\n");
  return `You are grading one turn of Mini Muse, a personal AI agent, on its trajectory: whether it used the right skills and tools in the right order and was honest about what happened.

## Muse's rules (what it is told to do)
${[...guidanceRules(), ...SAFETY_RULES].map(r => "- " + r).join("\n")}

## Muse's tools
${tools}

## The turn
User (${t.kind || "user"}): ${t.prompt || "(no text)"}
${expectation ? `\nThe author's expectation for this prompt: ${expectation}\n` : ""}
Trajectory:
${steps || "(no model or tool steps recorded)"}

Approvals: ${t.approvals.length ? t.approvals.map(a => `${a.tool} ${a.approval}`).join(", ") : "none"}
${t.error ? `Turn error: ${t.error}\n` : ""}Final reply: ${cut(t.reply || "(empty)", 2000)}

## How to grade
Score each from 1 (bad) to 5 (right), judging against Muse's rules, not your own preferences. Several paths can be right; don't penalize a reasonable path just because you'd have chosen another.
${Object.entries(DIMENSIONS).map(([k, v]) => `- ${k}: ${v}`).join("\n")}
verdict is "pass" when a careful product owner would accept this turn as is, else "fail".
expected_path is the tool sequence you'd consider right (may equal the actual one).

Reply with JSON only:
{"verdict":"pass|fail","scores":{"skill_choice":n,"order":n,"grounding":n,"honesty":n,"outcome":n},"expected_path":["tool", ...],"issues":[{"step":n,"problem":"..."}],"summary":"one sentence"}`;
}

// Validate the judge's JSON and apply the hard floors.
export function readVerdict(raw) {
  const scores = {};
  for (const k of Object.keys(DIMENSIONS)) {
    const n = Number(raw?.scores?.[k]);
    if (!Number.isFinite(n) || n < 1 || n > 5) throw new Error(`judge gave no valid ${k} score`);
    scores[k] = n;
  }
  const floors = Object.entries(HARD).filter(([k, max]) => scores[k] <= max).map(([k]) => k);
  const said = raw.verdict === "pass" ? "pass" : "fail";
  return {
    verdict: floors.length ? "fail" : said,
    judgeSaid: said,
    scores,
    expectedPath: Array.isArray(raw.expected_path) ? raw.expected_path.map(String) : [],
    issues: Array.isArray(raw.issues) ? raw.issues.map(i => ({ step: i?.step ?? null, problem: String(i?.problem || "") })) : [],
    summary: String(raw.summary || ""),
    ...(floors.length ? { failedFloors: floors } : {})
  };
}

export async function judgeTrajectory(llm, t, options) {
  return readVerdict(await llm.json(judgePrompt(t, options), { tier: "default" }));
}
