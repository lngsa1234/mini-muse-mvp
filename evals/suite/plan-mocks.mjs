/*
 * Planning tools for eval runs, backed by the real planning code.
 * ---------------------------------------------------------------------------
 * Most eval tools are mocked with canned results. Planning is what the plan
 * evals measure, so plan_context returns what the real one would for the case's
 * Library and connections, and create_goal / revise_plan run the real plan
 * check: a bad plan fails here exactly as it would in production.
 */
import { planContext, planFacts, checkPlan } from "../../server/agent/plan.js";
import { activeTools, allTools } from "../../server/agent/tools/index.js";
import { CONNECTORS, isOn } from "../../server/agent/tools/connectors.js";
import { museContext } from "../muse.mjs";

// testCase: { context?: { google? }, docs?: [{ id, title, text }], goals?: [...] }
export function planMocks(testCase = {}) {
  const ctx = museContext(testCase);
  const docs = testCase.docs || [];
  const tools = activeTools(ctx), all = allTools();
  const facts = planFacts({ tools, all, connectors: CONNECTORS, docs });
  const ran = { plan_context: false };
  return {
    plan_context: input => {
      ran.plan_context = true;
      return planContext({ goal: input.goal, tools, all, connectors: CONNECTORS, isOn: k => isOn(ctx, k), docs, goals: testCase.goals || [], memory: testCase.memory || [] });
    },
    create_goal: input => {
      if (!ran.plan_context) throw new Error("Call plan_context first: plan from what Muse can do now and what the Library holds, then call create_goal.");
      const problems = checkPlan(input.steps, facts);
      if (problems.length) throw new Error(`The plan needs changes before it can be saved:\n- ${problems.join("\n- ")}\nFix these and call again.`);
      return { goal_id: "goal-1", steps: input.steps.map((s, i) => `${i + 1}. ${s.text}`), next: "Start on step 1 now, and keep going through the Muse steps." };
    },
    // Docs from the case: search finds résumé-like documents the same way.
    ...(docs.length ? {
      docs_search: async input => (await import("../../public/js/features/library/rank.js")).rankDocs(docs, String(input.query || "")),
      docs_read: input => { const d = docs.find(x => x.id === String(input.doc_id)); if (!d) throw new Error("no document " + input.doc_id); return { doc_id: d.id, title: d.title, text: d.text }; }
    } : {})
  };
}
