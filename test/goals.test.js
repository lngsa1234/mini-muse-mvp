// Goal targets and the application tracker: `npm test` (no network, no API key).
import { test } from "node:test";
import assert from "node:assert/strict";
import { normTarget, normDeadline, deadlineIn, normApplication, upsertApplication, findApplication, nextStatus, goalProgress } from "../public/js/features/goals/model.js";

test("goals: target and deadline are optional but validated", () => {
  assert.equal(normTarget(undefined), null);
  assert.deepEqual(normTarget({ metric: "interviews", count: 3 }), { metric: "interviews", count: 3 });
  assert.throws(() => normTarget({ metric: "hugs", count: 3 }));
  assert.throws(() => normTarget({ metric: "interviews", count: 0 }));
  assert.throws(() => normTarget({ metric: "interviews", count: 2.5 }));
  assert.equal(normDeadline(""), null);
  assert.equal(normDeadline("2026-12-16"), "2026-12-16");
  assert.throws(() => normDeadline("next month"));
});

test("goals: deadlineIn counts calendar days from today", () => {
  assert.equal(deadlineIn(30, new Date(2026, 10, 16, 17, 30)), "2026-12-16");
  assert.equal(deadlineIn(1, new Date(2026, 11, 31)), "2027-01-01");
  assert.throws(() => deadlineIn(0));
});

test("goals: applications are validated and upserted by company and role", () => {
  assert.throws(() => normApplication({ company: "Acme" }));
  assert.throws(() => normApplication({ company: "Acme", role: "PM", status: "hired" }));
  assert.throws(() => normApplication({ company: "Acme", role: "PM", url: "javascript:alert(1)" }));
  let apps = upsertApplication([], normApplication({ company: "Acme", role: "Senior PM", url: "https://acme.example/jobs/1" }, 1));
  apps = upsertApplication(apps, normApplication({ company: "acme", role: "senior pm", status: "applied" }, 2));
  assert.equal(apps.length, 1);
  assert.equal(apps[0].status, "applied");
  assert.equal(apps[0].url, "https://acme.example/jobs/1"); // kept from the first save
  assert.equal(findApplication(apps, "ACME", "Senior PM").status, "applied");
  assert.equal(nextStatus("rejected"), "saved");
});

test("goals: progress counts interviews and offers against the target", () => {
  const goal = {
    target: { metric: "interviews", count: 3 }, deadline: "2026-12-16",
    applications: [{ status: "applied" }, { status: "interview" }, { status: "offer" }, { status: "rejected" }]
  };
  assert.deepEqual(goalProgress(goal, new Date(2026, 10, 16, 17)), { metric: "interviews", count: 3, done: 2, daysLeft: 30 });
  assert.equal(goalProgress({ ...goal, target: { metric: "applications", count: 40 } }, new Date(2026, 11, 20)).done, 4);
  assert.equal(goalProgress(goal, new Date(2026, 11, 20)).daysLeft, 0);
  assert.equal(goalProgress({ steps: [] }), null);
});

test("goals: revise_plan keeps statuses and describes each change", async () => {
  const { revisePlan, diffPlan } = await import("../public/js/features/goals/model.js");
  const old = [
    { text: "Update résumé and cover letter", status: "done" },
    { text: "Research job openings", status: "todo" },
    { text: "Apply to a minimum of 5 jobs each week", status: "doing" },
    { text: "Network with professionals in my field", status: "todo" },
    { text: "Prepare for interviews", status: "todo" }
  ];
  const texts = old.map(s => s.text); texts[3] = "Follow up on applications and log employer replies";
  assert.deepEqual(revisePlan(old, texts).map(s => s.status), ["done", "todo", "doing", "todo", "todo"]);
  assert.deepEqual(diffPlan(old.map(s => s.text), texts),
    [["Step 4", "“Network with professionals in my field” → “Follow up on applications and log employer replies”"]]);
  // Remove step 2 and add a new last step: the rest keep their status.
  const t2 = [old[0].text, old[2].text, old[3].text, old[4].text, "Run a mock interview"];
  assert.deepEqual(revisePlan(old, t2).map(s => s.status), ["done", "doing", "todo", "todo", "todo"]);
  assert.deepEqual(diffPlan(old.map(s => s.text), t2), [["Add", "“Run a mock interview”"], ["Remove", "“Research job openings”"]]);
  assert.deepEqual(diffPlan(["A"], ["a"]), []);
});

test("goals: prompt context shows target, deadline, and tracked applications", async () => {
  const { goalContext } = await import("../public/js/features/goals/model.js");
  const now = new Date(2026, 10, 16, 18);
  const day = 86400000;
  const g = {
    id: "g1", goal: "Land 1 interview in 30 days", deadline: "2026-12-16",
    target: { metric: "interviews", count: 1 },
    steps: [{ text: "Find openings", status: "done" }, { text: "Apply", status: "todo" }],
    applications: [
      { company: "onedigital", role: "Business Analyst", status: "drafted", url: "https://onedigital.wd504.myworkdayjobs.com/x/job/y", t: now.getTime() - 4 * day },
      { company: "icf", role: "Lead Business Analyst", status: "applied", t: now.getTime() - day }
    ]
  };
  const text = goalContext(g, now);
  assert.match(text, /^Goal g1: Land 1 interview in 30 days\n  1\. \[done\] Find openings/);
  assert.match(text, /Target: 0\/1 interviews, deadline 2026-12-16 \(30 days left\)/);
  assert.match(text, /- onedigital · Business Analyst \[drafted, updated 4d ago\] https:/);
  assert.match(text, /- icf · Lead Business Analyst \[applied, updated 1d ago\]/);
  assert.equal(goalContext({ id: "g2", goal: "Walk", steps: [] }), "Goal g2: Walk");
});

test("goals: job-search plans read targets from the résumé instead of asking the user", async () => {
  const { default: goals } = await import("../server/agent/tools/goals.js");
  const { planContext } = await import("../server/agent/workflows/plan-goal/plan.js");
  const g = goals.guidance;
  assert.match(g, /first call plan_context with the goal/);
  assert.match(g, /then look up what it tells you to \(for a job search, docs_read the résumé it found\)/);
  assert.match(g, /never say you created a goal unless create_goal succeeded this turn/);
  assert.match(g, /go straight on without waiting for a reply/);
  const ctx = planContext({ goal: "land 3 interviews in 30 days", tools: [], all: [], connectors: {}, isOn: () => true, docs: [{ id: "cv", title: "My resume", text: "PM" }], goals: [] });
  assert.match(ctx.playbook, /docs_read it now/);
  assert.match(ctx.playbook, /don't ask them to confirm it/);
  assert.ok(ctx.example.bad.some(s => s.text === "Confirm target roles and location"));
});

test("goals: 'yes, proceed' moves the goal Muse just talked about, not an older duplicate, and asks for find_jobs with themes", async () => {
  const { makeIntents } = await import("../server/agent/intent/route.js");
  const { focusGoals } = await import("../server/agent/intent/request.js");
  const older = { id: "g7", goal: "Land at least one interview within 30 days", t: 1, steps: [{ text: "Confirm target roles and location", status: "done" }, { text: "Find openings on employers' hiring sites", status: "todo" }, { text: "Apply", status: "todo" }] };
  const replanned = { id: "g2", goal: "Land at least one interview within 30 days.", t: 2, steps: [{ text: "Set target: Senior Product Manager roles", status: "todo", owner: "muse", tools: ["docs_read"] }, { text: "Find, score, and rank openings", status: "todo", owner: "muse", tools: ["find_jobs"] }, { text: "Apply", status: "todo" }] };
  const said = "The goal to Land at least one interview within 30 days has been successfully replanned. I'll read your résumé first.";
  assert.deepEqual(focusGoals([older, replanned], said).map(g => g.id), ["g2"]);
  const intents = makeIntents([{ role: "assistant", text: said }]);
  assert.equal(intents.jobResearchStep("yes proceed", [older, replanned]), null, "the discussed goal's next step is setting the target, not research");
  replanned.steps[0].status = "done";
  assert.equal(intents.jobResearchStep("yes proceed", [older, replanned]).goal.id, "g2");
  assert.deepEqual(focusGoals([older, replanned], "unrelated").map(g => g.id), ["g2", "g7"], "newest first when none is named");
  const src = (await import("node:fs")).readFileSync(new URL("../server/agent/workflows/find-jobs/find-jobs.js", import.meta.url), "utf8");
  assert.match(src, /call find_jobs once with 2-3 themes/);
  assert.doesNotMatch(src, /call jobs_search with the target job title/);
});
