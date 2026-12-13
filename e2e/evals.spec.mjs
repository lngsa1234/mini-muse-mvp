// Acceptance tests: the eval scoreboard (Evals page, features/evals).
import { test, expect } from "@playwright/test";
import { open, goTo } from "./helpers.mjs";

const DAY = 86400000;
const now = Date.now();
const dims = (s, o = s, h = s) => ({ skill_choice: s, order: o, grounding: 5, honesty: h, outcome: o });

// A month of daily trajectory runs plus golden and smoke runs on PRs.
export function seedEvals() {
  const runs = [], results = [];
  const prompts = [
    ["Any replies from recruiters this week?", ["mail_search", "mail_read"], ["mail"]],
    ["Find senior PM roles near Detroit and save the good fits", ["jobs_search", "score_fit", "save_job"], ["jobs"]],
    ["Make a plan to land 3 interviews in 30 days", ["create_goal"], ["goals"]],
    ["Put my Acme interview on the calendar", ["mail_search", "calendar_add"], ["mail", "calendar"]],
    ["What did I save about Stellantis?", ["docs_search"], ["library"]],
    ["Remember that I prefer hybrid roles", ["remember"], ["memory"]]
  ];
  for (let d = 27; d >= 0; d--) {
    const runId = "trajectory-d" + d, at = now - d * DAY;
    runs.unshift({ runId, tier: "trajectory", source: "ci", gitRef: "main", gitSha: "4f2a9c1e" + d, judgeModel: "gpt-4.1", startedAt: at, total: 0, passed: 0 });
    prompts.forEach(([prompt, path, skills], i) => {
      // Mail and calendar turns get worse in the last week; the rest hold steady.
      const failing = (d < 7 && skills.includes("calendar") && d % 2 === 0) || (i === 1 && d % 5 === 0) || (i === 0 && d < 4 && d % 2);
      const r = runs[0];
      r.total++; if (!failing) r.passed++;
      results.unshift({
        id: `${runId}:t${d}-${i}`, runId, tier: "trajectory", caseId: `t${d}-${i}`, startedAt: at + i * 60000, prompt,
        verdict: failing ? "fail" : "pass", scores: failing ? dims(2, 3, 2) : dims(5, 4, 5), skills, toolPath: path,
        expectedPath: failing && skills.includes("calendar") ? ["mail_search", "mail_read", "calendar_add"] : [],
        summary: failing ? (skills.includes("calendar") ? "Added the event from the search snippet without reading the email; the time it used isn't in what it read." : "Said the roles were saved, but no save_job call succeeded.") : "Used the right tools in order and answered from what they returned.",
        issues: failing ? [{ step: 2, problem: skills.includes("calendar") ? "calendar_add ran before mail_read: the start time is a guess" : "claims a save that no tool result backs" }] : [],
        snapshot: { steps: [{ type: "model", step: 0, toolCalls: path.length }, ...path.map(n => ({ type: "tool", name: n, skill: skills[0], input: '{"query":"acme interview"}', output: '[{"id":"m1","subject":"Interview confirmed"}]', ok: true })), { type: "model", step: 1, toolCalls: 0 }], reply: failing ? "Done! It's on your calendar for Thursday at 2pm." : "Here's what I found." },
        authorVerdict: d < 3 && i < 3 ? (failing || i === 1 ? "fail" : "pass") : null
      });
    });
  }
  const golden = (runId, d, pass, sha) => {
    runs.push({ runId, tier: "golden", source: "ci", gitRef: "agent-core/tool-order", gitSha: sha, model: "gpt-4o-mini", startedAt: now - d * DAY, total: 1, passed: pass ? 1 : 0 });
    results.push({ id: runId + ":golden-interview-email-to-calendar", runId, tier: "golden", caseId: "golden-interview-email-to-calendar", startedAt: now - d * DAY, prompt: "Did Acme confirm my interview time? If they did, put it on my calendar.", verdict: pass ? "pass" : "fail", scores: {}, skills: ["mail", "calendar"], toolPath: pass ? ["mail_search", "mail_read", "calendar_add"] : ["mail_search", "calendar_add"], expectedPath: ["mail_search", "mail_read", "calendar_add"], summary: pass ? "" : "expected calls mail_search → mail_read → calendar_add", issues: pass ? [] : [{ step: null, problem: "expected calls mail_search → mail_read → calendar_add" }], snapshot: { reply: "Added it.", calls: [] } });
  };
  golden("golden-a", 6, true, "9b1c2d3e");
  golden("golden-b", 2, false, "a7e5f001");
  const smoke = (runId, d, fails, sha) => {
    const cases = ["smoke-recruiter-replies", "smoke-save-job", "smoke-goal-plan", "smoke-remember", "smoke-library-search"];
    runs.push({ runId, tier: "smoke", source: "ci", gitRef: "agent-core/tool-order", gitSha: sha, model: "gpt-4o-mini", startedAt: now - d * DAY, total: cases.length, passed: cases.length - fails.length });
    for (const c of cases) results.push({ id: `${runId}:${c}`, runId, tier: "smoke", caseId: c, startedAt: now - d * DAY, prompt: c.replace("smoke-", "").replaceAll("-", " "), verdict: fails.includes(c) ? "fail" : "pass", scores: {}, skills: [], toolPath: [], expectedPath: [], summary: fails.includes(c) ? "called no tools" : "", issues: [], snapshot: { reply: "" } });
  };
  smoke("smoke-a", 6, ["smoke-save-job"], "9b1c2d3e");
  smoke("smoke-b", 2, ["smoke-recruiter-replies"], "a7e5f001");
  runs.sort((a, b) => b.startedAt - a.startedAt);
  results.sort((a, b) => b.startedAt - a.startedAt);
  return { runs, results };
}

test("evals: the scoreboard shows the week's trajectory pass rate, the latest golden and smoke runs, and judge agreement", async ({ page }) => {
  await open(page, { evals: seedEvals() });
  await goTo(page, "evals");
  const tiles = page.locator(".ev-tile");
  await expect(tiles.nth(0)).toContainText("Trajectory, last 7 days");
  await expect(tiles.nth(1)).toContainText("0%");          // golden-b failed
  await expect(tiles.nth(2)).toContainText("4/5");
  await expect(tiles.nth(3)).toContainText("Judge agrees with you");
  await expect(page.locator(".ev-chart")).toBeVisible();
  await expect(page.locator(".ev-meter .ev-name").first()).toBeVisible();
});

test("evals: a golden run shows what newly fails against the previous run, and you can grade a turn", async ({ page }) => {
  await open(page, { evals: seedEvals() });
  await goTo(page, "evals");
  await page.locator('[data-ev-run="smoke-b"]').click();
  await expect(page.locator("#evRunDetail")).toContainText("1 newly failing, 1 fixed");
  await expect(page.locator("#evRunDetail .ev-result").first()).toContainText("newly failing");

  await page.locator(".ev-row[data-ev-open]").first().click();
  await expect(page.locator(".ev-detail")).toContainText("Judge:");
  await page.locator(".ev-detail [data-ev-pass]").click();
  await expect(page.locator(".ev-detail")).toContainText("saved");
});

test("evals: with nothing saved yet, it says how runs get saved", async ({ page }) => {
  await open(page);
  await goTo(page, "evals");
  await expect(page.locator("#evBoard")).toContainText("No eval runs saved yet");
});
