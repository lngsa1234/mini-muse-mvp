// Acceptance tests: Goals (docs/specs/goals.md), browser criteria.
import { test, expect } from "@playwright/test";
import { open, goTo, seen } from "./helpers.mjs";

test("goals AC1: submitting a goal asks Muse to plan it with every step left as todo", async ({ page }) => {
  await open(page, { script: [{ text: "Here's a plan." }] });
  await goTo(page, "goals");
  await page.locator("#goalBox").fill("Run a 10k by March");
  await page.locator("#goalBox").press("Enter");
  await expect(page.locator(".msg.assistant .bubble")).toHaveText("Here's a plan.");
  const messages = (await seen(page)).turns[0].messages;
  const sent = messages.find(m => m.role === "user" && m.content.includes("New goal")).content;
  expect(sent).toContain("New goal: Run a 10k by March. Make a plan for it.");
  expect(sent).toContain("Leave every step as todo");
  // The runtime gathered the planning facts first (goals AC27).
  expect(messages.at(-1).content).toContain("Muse already gathered the facts for planning the goal “Run a 10k by March”");
});
