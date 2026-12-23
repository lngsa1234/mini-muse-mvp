// Seen: Muse asked the user to click "Upload Resume", showed a Submit card for
// a button that wasn't there, then said "no visible Submit button" after the
// user approved, without knowing whether it went through.
import { test } from "node:test";
import assert from "node:assert/strict";
import browser from "../server/agent/tools/browser.js";
import { resumeUpload } from "../server/agent/workflows/apply/form.js";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";

const tool = name => browser.tools.find(t => t.name === name);
const form = { title: "Apply – Toast", url: "https://job-boards.greenhouse.io/toast/jobs/7", fields: [
  { selector: "frame:3 #first_name", label: "First Name", type: "text", value: "Avery", required: true },
  { selector: "frame:3 #email", label: "Email", type: "email", value: "avery@quinnmail.net", required: true }] };
const page = { title: "Job Application for Senior PM at Toast", url: form.url, text: "Apply", buttons: [{ text: "Submit application", selector: "frame:3 #submit_app", submits: true }] };

function fakeTab({ afterSubmit }) {
  const calls = [];
  let submitted = false;
  return { calls, timeouts: { pageLoad: 0 }, clientTool: async (name, input) => {
    calls.push([name, input]);
    if (name === "browser_describe") { if (input.selector !== "frame:3 #submit_app") throw new Error(`No element matches ${input.selector}`); return { text: "Submit application", submits: true, opensApplication: false }; }
    if (name === "browser_snapshot") return submitted ? afterSubmit.page : page;
    if (name === "browser_fields") return submitted ? afterSubmit.form : form;
    if (name === "browser_click") { submitted = true; return { clicked: input.selector }; }
    return {};
  } };
}
const h = (acts = []) => ({ ask: async () => true, act: a => acts.push(a), refusal: () => "declined" });

test("a Submit aimed at a button that isn't there uses the form's real Submit button", async () => {
  const ctx = fakeTab({ afterSubmit: { page: { title: "Thank you for applying | Toast", text: "We've received your application." }, form: { fields: [] } } });
  const acts = [];
  const out = await tool("browser_click").run({ selector: "button[type=submit]", description: "Submit the application" }, ctx, h(acts));
  assert.deepEqual(ctx.calls.find(c => c[0] === "browser_click"), ["browser_click", { selector: "frame:3 #submit_app", watch: true }]);
  assert.equal(out.submitted, true);
  assert.deepEqual(acts, ["the site confirmed the application was received"]);
});

test("no Submit button on the page: no card, a clear error", async () => {
  let cards = 0;
  const ctx = { timeouts: { pageLoad: 0 }, clientTool: async (name, input) => { if (name === "browser_describe") throw new Error(`No element matches ${input.selector}`); if (name === "browser_snapshot") return { ...page, buttons: [] }; return form; } };
  await assert.rejects(tool("browser_click").run({ selector: "#submit", description: "Submit" }, ctx, { ask: async () => { cards++; return true; } }), /the page has no Submit button Muse can find/);
  assert.equal(cards, 0);
});

test("after Submit, a form still on the page says what's missing, never 'submitted'", async () => {
  const ctx = fakeTab({ afterSubmit: { page, form: { ...form, fields: [...form.fields, { selector: "frame:3 #loc", label: "Location (City)", required: true, value: "" }] } } });
  const out = await tool("browser_click").run({ selector: "frame:3 #submit_app", description: "Submit" }, ctx, h());
  assert.equal(out.submitted, "unconfirmed");
  assert.deepEqual(out.still_required, ["Location (City)"]);
  assert.match(out.note, /hasn't gone through yet/);
});

test("an empty résumé upload is found (not a cover letter one)", () => {
  assert.equal(resumeUpload({ fields: [{ type: "file", label: "Cover Letter", selector: "#cl" }, { type: "file", label: "Resume/CV", selector: "#cv" }] }).selector, "#cv");
  assert.equal(resumeUpload({ fields: [{ type: "file", label: "Resume/CV", selector: "#cv", attached: "x.pdf" }] }), null);
});

test("applying, Muse attaches the tailored résumé itself before the model runs", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: form.url }] };
  const t = setup({ repoSeed: { goals: [goal], docs: [
    { id: "d1", title: "Résumé", text: "Avery Quinn\nEXPERIENCE\n- PM", t: 1 },
    { id: "d2", title: "Résumé — Toast · Senior PM", text: "Avery Quinn\nEXPERIENCE\n- PM at scale", t: 2 }] }, script: [{ text: "All filled." }] });
  const running = t.turn({ text: "fill in the Toast application" });
  const withUpload = { ...form, fields: [...form.fields, { selector: "frame:3 #resume", label: "Resume/CV", type: "file", required: true }] };
  const asked = [];
  let attached = false;
  for (let n = 1; n <= 10; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    asked.push(req.name === "browser_upload" ? [req.name, req.input.selector, req.input.name] : req.name);
    if (req.name === "browser_upload") attached = true;
    const result = { browser_focus: { focused: form.url, opened: false }, browser_snapshot: page, browser_fields: attached ? form : withUpload, browser_upload: { attached: req.input?.name } }[req.name];
    await answerWait(t.store, U, req.waitId, { result });
  }
  await running;
  assert.ok(asked.some(a => Array.isArray(a) && a[1] === "frame:3 #resume" && a[2] === "Avery Quinn Resume - Toast.pdf"), JSON.stringify(asked));
});
