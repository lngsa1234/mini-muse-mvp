/*
 * Runs Muse's real agent loop for one eval case, with every tool mocked.
 *
 * The model gets exactly what a real turn gets (server/agent/orchestrator/prompt.js and the
 * tools' real names, descriptions and schemas), and the loop is Muse's own
 * (server/agent/orchestrator/loop.js). Only tool execution is replaced: each call returns the
 * case's mock (or a default from tools.js) and is recorded, so the grader sees
 * the whole trajectory, not just the first tool choice.
 *
 * Out of scope here: the runtime's deterministic pre-steps (résumé check,
 * application browser_open, intents) and approval cards. The acceptance tests
 * in test/accept-*.test.js cover those with a scripted model.
 */
import { instructions } from "../../server/agent/orchestrator/prompt.js";
import { activeTools, FEATURES } from "../../server/agent/tools/index.js";
import { runLoop } from "../../server/agent/orchestrator/loop.js";
import { museContext } from "./muse.mjs";
import { DEFAULT_MOCKS } from "./simulated/tools.js";
import { planMocks } from "./simulated/plan-tools.mjs";

// A "skill" is the feature a tool belongs to (goals, library, jobs, web, …);
// connector tools count as their connector (mail, calendar, contacts).
const SKILL_OF = new Map(FEATURES.flatMap(f => f.tools.map(t => [t.name, t.connector || f.id])));
export const skillOf = name => SKILL_OF.get(name) || "unknown";
export const allSkills = () => [...new Set(SKILL_OF.values())];

// Resolve one mock for the nth call of a tool. A mock is a value, a function
// (input, n) => value, an array (one entry per call, last one repeats), or
// { error: "message" } to make the tool fail.
function resolveMock(mock, input, n) {
  const m = Array.isArray(mock) ? mock[Math.min(n, mock.length - 1)] : mock;
  const v = typeof m === "function" ? m(input, n) : m;
  if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "error" in v) throw new Error(v.error);
  return v;
}

// strict: an unmocked tool is an error the grader reports (golden cases).
export async function runAgent(llm, testCase, { tier = "quick", strict = false } = {}) {
  const ctx = museContext(testCase);
  // The default plan_context is the real one, with this case's memory and docs
  // (a smoke case that states a direction must get a plan, not "which roles?").
  const own = typeof testCase.mocks === "function" ? testCase.mocks() : (testCase.mocks || {});
  const mocks = { ...(strict ? {} : { ...DEFAULT_MOCKS, plan_context: planMocks(testCase).plan_context }), ...own };
  const calls = [], unmocked = [];
  const counts = {};
  const tools = activeTools(ctx).map(t => ({
    name: t.name, description: t.description, inputSchema: t.inputSchema, parallel: !!t.parallel && !t.client, early: !!t.early,
    execute: async input => {
      const n = counts[t.name] = (counts[t.name] ?? -1) + 1;
      const call = { name: t.name, skill: skillOf(t.name), input: input || {} };
      calls.push(call);
      if (!(t.name in mocks)) { unmocked.push(t.name); throw new Error("not mocked in this eval"); }
      // A mock that resolves to nothing (an empty list) returns "", not null: the
      // API rejects a tool message with null content and the whole run crashed.
      try { const v = resolveMock(mocks[t.name], input || {}, n); return (call.output = v === undefined ? "" : v); }
      catch (e) { call.error = e.message; throw e; }
    }
  }));
  const messages = [{ role: "system", content: instructions(ctx, [], []) }];
  for (const m of testCase.history || []) messages.push(m);
  messages.push({ role: "user", content: testCase.user });
  const out = await runLoop({ llm, messages, tools, tier });
  return { text: out.text || "", calls, unmocked, steps: out.steps, truncated: out.truncated };
}
