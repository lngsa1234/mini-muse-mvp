// The Submit card showed "Page: Home / X · Filled: Nothing filled yet": the
// bridge was on X's home page and Muse offered to submit it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeJobPage } from "../public/js/agent/jobpage.js";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import browser from "../server/agent/tools/browser.js";

const X = { title: "Home / X", url: "https://x.com/home", text: "For you Following What is happening?! Post Trends for you", buttons: [{ text: "Post", selector: "[data-testid=tweetButtonInline]", submits: true }] };
const tool = name => browser.tools.find(t => t.name === name);

test("job pages and other pages", () => {
  assert.equal(looksLikeJobPage(X), false);
  assert.equal(looksLikeJobPage({ title: "Breaking news", url: "https://news.example/today", text: "Markets rallied today." }), false);
  for (const url of ["https://boards.greenhouse.io/toast/jobs/123", "https://jobs.lever.co/acme/abc/apply", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/x", "https://careers.toasttab.example/jobs/7", "https://acme.example/careers/senior-pm"])
    assert.equal(looksLikeJobPage({ title: "x", url, text: "" }), true, url);
  assert.equal(looksLikeJobPage({ title: "Senior TPM", url: "https://parallelpartners.example/team", text: "About the role. Responsibilities: … Qualifications: … Apply now" }), true);
});

test("no Submit card, fill or résumé upload on a page that isn't a job application", async () => {
  const cards = [], sent = [];
  const ctx = { docs: async () => [{ id: "d1", title: "Résumé — Toast", text: "Avery Quinn\nEXPERIENCE\n- PM" }],
    clientTool: async (name, input) => {
      if (name === "browser_snapshot") return X;
      if (name === "browser_describe") return { text: "Post", submits: true, opensApplication: false };
      if (name === "browser_fields") return { title: "Home / X", url: "https://x.com/home", fields: [{ selector: "#tweet", label: "Post text", type: "textarea", value: "" }] };
      sent.push(name); return {};
    } };
  const h = { ask: async (_t, c) => { cards.push(c); return true; }, act() {}, refusal: () => "declined" };
  await assert.rejects(tool("browser_click").run({ selector: "#post", description: "Submit the application" }, ctx, h), /Not submitting: “Home \/ X” \(x\.com\) has nothing filled in/);
  await assert.rejects(tool("browser_fill").run({ fields: [{ selector: "#tweet", value: "hi" }] }, ctx, h), /Not touching “Home \/ X” \(x\.com\)/);
  await assert.rejects(tool("browser_attach_resume").run({ selector: "#f", doc_id: "d1" }, ctx, h), /isn't a job application/);
  assert.deepEqual([cards.length, sent], [0, []]);
});

test("asked to submit with the tab on X: Muse says which page it is and touches nothing", async () => {
  const t = setup({ script: [{ text: "should not run" }] });
  const running = t.turn({ text: "please submit the application" });
  const asked = [];
  for (let n = 1; n <= 4; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    asked.push(req.name);
    await answerWait(t.store, U, req.waitId, req.name === "browser_focus" ? { error: "No open tab is a job application or careers page." } : { result: req.name === "browser_snapshot" ? X : {} });
    if (req.name === "browser_snapshot") break;
  }
  const msg = await running;
  assert.deepEqual(asked, ["browser_focus", "browser_snapshot"]);
  assert.match(msg.text, /“Home \/ X” \(x\.com\), which isn't a job application, so I didn't read or fill anything/);
  assert.equal(t.llm.seen.length, 0);
});
