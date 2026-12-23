// Settings → Application profile, and the application steps on the Goals page.
import { test, expect } from "@playwright/test";
import { open, goTo, serverState } from "./helpers.mjs";

const CV = "Avery Quinn\nAustin, TX 78701 · avery@quinnmail.net · (512) 555-0147\n\nEXPERIENCE\nSenior Product Manager, Acme, 2019 - 2025\n\nEDUCATION\nMS Computer Science";

test("the profile fills contact details from the résumé, saves on Save, and survives a reload", async ({ page }) => {
  await open(page, { docs: [{ id: "d1", title: "Avery Quinn résumé", text: CV, t: 1 }] });
  await goTo(page, "settings");
  await expect(page.locator("#profCount")).toHaveText("0 of 15");
  await page.locator("#profFill").click();
  await expect(page.locator("[name=email]")).toHaveValue("avery@quinnmail.net");
  await expect(page.locator("[name=authorized]")).toHaveValue("");
  await expect(page.locator("#profNote")).toContainText("Not in your résumé: LinkedIn, GitHub.");
  expect((await serverState(page)).state.applicant?.email).toBeUndefined();
  await page.locator("[name=authorized]").selectOption("yes");
  await page.locator("#profForm button[type=submit]").click();
  await expect.poll(async () => (await serverState(page)).state.applicant).toMatchObject({ full: "Avery Quinn", email: "avery@quinnmail.net", postal: "78701", authorized: "yes" });
  await page.reload();
  await goTo(page, "settings");
  await expect(page.locator("[name=authorized]")).toHaveValue("yes");
  await expect(page.locator("[name=sponsorship]")).toHaveValue("");
});

test("the Goals page shows where an application is, and Not interested sticks", async ({ page }) => {
  const app = { company: "Motive", role: "Senior PM", status: "drafted", url: "https://job-boards.greenhouse.io/gomotive/jobs/1", apply: { step: "needs_answers", waiting: ["Desired salary"], t: 1 }, t: 1 };
  await open(page, { goals: [{ id: "g1", goal: "Land 3 interviews", steps: [{ text: "Apply", status: "todo" }], applications: [app], t: 1 }] });
  await goTo(page, "goals");
  await expect(page.locator(".apps")).toContainText("Needs your answer: Desired salary");
  await page.getByRole("button", { name: "Not interested" }).click();
  await expect(page.locator(".app-st.a-skipped")).toHaveText("not interested");
  await expect(page.locator(".apps")).not.toContainText("Needs your answer");
});
