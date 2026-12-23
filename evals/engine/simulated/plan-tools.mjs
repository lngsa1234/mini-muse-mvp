/*
 * Planning tools for eval runs, backed by the real planning code.
 * ---------------------------------------------------------------------------
 * Most eval tools are mocked with canned results. Planning is what the plan
 * evals measure, so plan_context returns what the real one would for the case's
 * Library and connections, and create_goal / revise_plan run the real plan
 * check: a bad plan fails here exactly as it would in production.
 */
import { planContext, planFacts, checkPlan, GOAL_FIRST, resumeFirstProblem, fillObviousTools } from "../../../server/agent/workflows/plan-goal/plan.js";
import { DEFAULT_MOCKS } from "./tools.js";
import { activeTools, allTools } from "../../../server/agent/tools/index.js";
import { CONNECTORS, isOn } from "../../../server/agent/guardrails/permissions.js";
import { museContext } from "../muse.mjs";

// testCase: { context?: { google? }, docs?: [{ id, title, text }], goals?: [...] }
export function planMocks(testCase = {}) {
  const ctx = museContext(testCase);
  const docs = testCase.docs || [];
  const tools = activeTools(ctx), all = allTools();
  const facts = planFacts({ tools, all, connectors: CONNECTORS, docs });
  const ran = { plan_context: false, created: false, held: false };
  return {
    plan_context: input => {
      ran.plan_context = true;
      return planContext({ goal: input.goal, tools, all, connectors: CONNECTORS, isOn: k => isOn(ctx, k), docs, goals: testCase.goals || [], memory: testCase.memory || [] });
    },
    create_goal: input => {
      if (!ran.plan_context) throw new Error("Call plan_context first: plan from what Muse can do now and what the Library holds, then call create_goal.");
      const steps = fillObviousTools(input.steps, facts).steps;
      const problems = [...checkPlan(steps, facts), resumeFirstProblem(input.goal, steps, facts)].filter(Boolean);
      if (problems.length) throw new Error(`The plan needs changes before it can be saved:\n- ${problems.join("\n- ")}\nFix these and call again.`);
      ran.created = true;
      return { goal_id: "goal-1", steps: steps.map((s, i) => `${i + 1}. ${s.text}`), next: "Start on step 1 now, and keep going through the Muse steps." };
    },
    // find_jobs's real guard: held once while a goal is being planned and not
    // yet created; then the case's own find_jobs mock (or the default).
    find_jobs: (input, n) => {
      if (ran.plan_context && !ran.created && !ran.held) { ran.held = true; throw new Error(GOAL_FIRST); }
      const own = typeof testCase.mocks === "function" ? testCase.mocks().find_jobs : testCase.mocks?.find_jobs;
      const m = own ?? DEFAULT_MOCKS.find_jobs;
      const v = Array.isArray(m) ? m[Math.min(n, m.length - 1)] : m;
      return typeof v === "function" ? v(input, n) : v;
    },
    // Docs from the case: search finds résumé-like documents the same way.
    ...(docs.length ? {
      docs_search: async input => (await import("../../../public/js/features/library/rank.js")).rankDocs(docs, String(input.query || "")),
      docs_read: input => { const d = docs.find(x => x.id === String(input.doc_id)); if (!d) throw new Error("no document " + input.doc_id); return { doc_id: d.id, title: d.title, text: d.text }; }
    } : {})
  };
}
