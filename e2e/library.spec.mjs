import { test, expect } from "@playwright/test";
import { open, goTo } from "./helpers.mjs";

test("adding the same text twice keeps one document and says which", async ({ page }) => {
  await open(page);
  await goTo(page, "library");
  const add = async (title, text) => { await page.fill("#docTitle", title); await page.fill("#docText", text); await page.locator("#docForm button[type=submit], #docForm button").last().click(); };
  await add("Circle notes", "We meet on Mondays");
  await expect(page.locator("#libSummary")).toContainText("1 document");
  await add("Copy", "we meet on  mondays");
  await expect(page.locator("#libSummary")).toHaveText("Already in your Library as “Circle notes”, so nothing was added.");
  await expect(page.locator("#libList li")).toHaveCount(1);
});
