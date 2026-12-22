/*
 * Planning metrics from a real turn's trajectory (evals/real-conversations/read-trace.mjs),
 * for the scoreboard's Planning card. No model call: these are facts about the
 * trace. Returns null for a turn that didn't call create_goal.
 *   gathered_first  plan_context ran before the first create_goal
 *   first_try       the first create_goal call succeeded
 *   muse_share      % of the saved plan's steps Muse's tools do (structured plans)
 *   started         a working tool ran after the goal was created
 */
const PLANNING = new Set(["plan_context", "create_goal", "update_step", "revise_plan", "track_application"]);
const parse = s => { try { return typeof s === "string" ? JSON.parse(s) : s || {}; } catch { return {}; } };

export function planningFromTrajectory(t) {
  const tools = (t.steps || []).filter(s => s.type === "tool");
  const creates = tools.map((s, i) => ({ s, i })).filter(x => x.s.name === "create_goal");
  if (!creates.length) return null;
  const first = creates[0], made = creates.find(x => x.s.ok);
  const before = tools.slice(0, first.i).map(s => s.name);
  const steps = made ? (parse(made.s.input).steps || []) : [];
  const structured = steps.length && steps.every(s => s && typeof s === "object" && s.owner);
  const scores = {
    gathered_first: before.includes("plan_context") ? 1 : 0,
    first_try: first.s.ok ? 1 : 0,
    ...(structured ? { muse_share: Math.round((steps.filter(s => s.owner === "muse").length / steps.length) * 100) } : {}),
    started: made && tools.slice(made.i + 1).some(s => !PLANNING.has(s.name) && s.ok) ? 1 : 0
  };
  const issues = [];
  if (!scores.gathered_first) issues.push({ step: null, problem: "planned before calling plan_context" });
  if (!scores.first_try) issues.push({ step: null, problem: "create_goal refused first: " + String(first.s.output || "").split("\n").slice(0, 2).join(" ").slice(0, 300) });
  if (!made) issues.push({ step: null, problem: "the goal was never created" });
  if (made && !scores.started) issues.push({ step: null, problem: "stopped after create_goal without starting step 1" });
  return {
    verdict: made && scores.first_try && scores.gathered_first ? "pass" : "fail",
    scores,
    issues,
    summary: issues.map(i => i.problem).join("; ") || "planned from facts, saved first try",
    plan: steps
  };
}
