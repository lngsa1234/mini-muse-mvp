// After an application is sent, the open tab finds the company's email by itself
// (public/js/workflow/confirmations.js + POST /api/agent/confirmations).
import { test, expect } from "@playwright/test";
import { open } from "./helpers.mjs";

test("a confirmation email that arrives after the submit shows up in chat without asking", async ({ page }) => {
  const sent = new Date(Date.now() - 6 * 60_000).toISOString();
  await open(page, {
    google: true,
    state: { connectors: { mail: { on: true, writes: "ask" } }, jobs: [{ company: "Samsara", role: "Applied PM", url: "https://www.samsara.com/jobs/1", status: "drafted", submitted_at: sent, confirmation: "pending", t: 1 }] },
    mail: [{ id: "m1", from: "no-reply@greenhouse-mail.io", subject: "Thank you for applying to Samsara", preview: "We received your application.", date: new Date(Date.now() - 5 * 60_000).toISOString() }]
  });
  await expect(page.locator(".msg.assistant .bubble").last()).toContainText("Samsara confirmed your “Applied PM” application by email", { timeout: 20_000 });
});
