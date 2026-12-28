// Standard application answers come from facts, in code: the model typed
// "[Your Email]" and skipped postal code, work authorization, sponsorship and
// the agreement on a real application.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applicantFacts, answerFor } from "../server/agent/applicant/facts.js";
import { isPlaceholder } from "../server/agent/forms/fields.js";
import { setup, waitForEvent, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import browser from "../server/agent/tools/browser.js";

const RESUME = "Avery Quinn\nAustin, TX · avery@quinnmail.net · (512) 555-0147 · linkedin.com/in/averyquinn\n\nEXPERIENCE\n- PM";
const MEMORY = ["Located in Round Rock, TX 78664", "Has a green card"];
const facts = applicantFacts({ resumes: [RESUME], memory: MEMORY });

test("facts come from the résumé header and what the user told Muse", () => {
  assert.deepEqual(facts, { answers: [], country: "United States", full: "Avery Quinn", first: "Avery", last: "Quinn", email: "avery@quinnmail.net", phone: "(512) 555-0147",
    city: "Round Rock, TX", postal: "78664", linkedin: "linkedin.com/in/averyquinn", github: "", authorized: true, sponsorship: false });
  assert.deepEqual([applicantFacts({ resumes: [RESUME] }).authorized, applicantFacts({ resumes: [RESUME] }).city], [null, "Austin, TX"], "no fact, no answer");
});

test("standard fields get answers; open questions don't", () => {
  const yn = [{ value: "", label: "Select…" }, { value: "1", label: "Yes" }, { value: "0", label: "No" }];
  const cases = [
    [{ label: "Legal First Name", type: "text" }, "Avery"],
    [{ label: "Legal Last Name", type: "text" }, "Quinn"],
    [{ label: "Email", type: "email" }, "avery@quinnmail.net"],
    [{ label: "Phone", type: "text" }, "(512) 555-0147"],
    [{ label: "Location (City)", type: "text" }, "Round Rock, TX"],
    [{ label: "What's your postal code?", type: "text" }, "78664"],
    [{ label: "Are you legally authorized to work in the United States?", type: "select", options: yn }, "Yes"],
    [{ label: "Do you now, or will you ever, require employment sponsorship?", type: "select", options: yn }, "No"],
    [{ label: "By selecting \"I agree\", I understand that Toast will process my data", type: "checkbox" }, "true"],
    [{ label: "Gender", type: "select", options: [{ value: "m", label: "Male" }, { value: "d", label: "Decline To Self Identify" }] }, "Decline To Self Identify"],
    [{ label: "LinkedIn Profile", type: "text" }, "linkedin.com/in/averyquinn"],
    [{ label: "Why do you want to work at Toast?", type: "textarea" }, null],
    [{ label: "Desired salary", type: "text" }, null],
    [{ label: "Password", type: "password", sensitive: true }, null]
  ];
  for (const [field, want] of cases) assert.equal(answerFor(field, facts), want, field.label);
});

test("placeholders are recognised", () => {
  for (const v of ["[Your Email]", "[Your Phone Number]", "<email>", "your email", "name@example.com", "N/A", "TBD"]) assert.equal(isPlaceholder(v), true, v);
  for (const v of ["avery@quinnmail.net", "(512) 555-0147", "Round Rock, TX", "Yes"]) assert.equal(isPlaceholder(v), false, v);
});

test("browser_fill refuses placeholders and reports values the site didn't keep", async () => {
  const fields = [{ selector: "#email", label: "Email", required: true, value: "" }, { selector: "#phone", label: "Phone", required: true, value: "" }, { selector: "#auth", label: "Authorized?", required: true, value: "" }];
  const sent = [];
  const ctx = { clientTool: async (name, input) => {
    if (name === "browser_snapshot") return { title: "Apply", url: "https://boards.greenhouse.io/acme/jobs/1", text: "" };
    if (name === "browser_fields") return { fields: sent.length ? fields.map(f => f.selector === "#phone" ? { ...f, value: "(512) 555-0147" } : f) : fields };
    sent.push(input.fields); return { filled: input.fields.map(f => f.selector), skipped: [], failed: [] };
  } };
  const out = await browser.tools.find(t => t.name === "browser_fill").run({ fields: [{ selector: "#email", value: "[Your Email]" }, { selector: "#phone", value: "(512) 555-0147" }, { selector: "#auth", value: "Yes" }] }, ctx, { act() {} });
  assert.deepEqual(sent, [[{ selector: "#phone", value: "(512) 555-0147" }, { selector: "#auth", value: "Yes" }]], "the placeholder never reached the page");
  assert.deepEqual(out.filled, ["#phone"]);
  assert.deepEqual(out.failed.map(f => [f.selector, f.error.slice(0, 30)]), [["#email", "“[Your Email]” is a placeholde"], ["#auth", "the site didn't keep this valu"]]);
});

test("no Submit card while a required field is empty or a placeholder", async () => {
  let cards = 0;
  const form = { title: "Apply", url: "https://boards.greenhouse.io/acme/jobs/1", fields: [{ selector: "#n", label: "Name", required: true, value: "Avery Quinn" }, { selector: "#e", label: "Email", required: true, value: "[Your Email]" }, { selector: "#z", label: "Postal code", required: true, value: "" }] };
  const ctx = { clientTool: async name => name === "browser_describe" ? { text: "Submit application", submits: true } : name === "browser_fields" ? form : {} };
  await assert.rejects(browser.tools.find(t => t.name === "browser_click").run({ selector: "#s", description: "Submit" }, ctx, { ask: async () => { cards++; return true; } }), /Not ready to submit: these required fields are empty or hold a placeholder: Email; Postal code/);
  assert.equal(cards, 0);
});

test("applying, code fills the standard fields from facts before the model runs", async () => {
  const goal = { id: "g1", goal: "Land 3 interviews", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: "https://job-boards.greenhouse.io/toast/jobs/7" }] };
  const t = setup({ repoSeed: { goals: [goal], docs: [{ id: "d1", title: "Résumé", text: RESUME, t: 1 }] }, script: [{ text: "Filled." }] });
  t.deps.store && await t.store.saveMessage?.(U, { id: "m0", role: "user", text: "hi", t: 0 });
  const yn = [{ value: "", label: "Select…" }, { value: "1", label: "Yes" }, { value: "0", label: "No" }];
  const form = { title: "Apply – Toast", url: "https://job-boards.greenhouse.io/toast/jobs/7", fields: [
    { selector: "#first", label: "Legal First Name", type: "text", required: true, value: "" },
    { selector: "#email", label: "Email", type: "email", required: true, value: "" },
    { selector: "#auth", label: "Are you legally authorized to work in the United States?", type: "select", options: yn, required: true, value: "" },
    { selector: "#why", label: "Why Toast?", type: "textarea", value: "" }] };
  const running = t.turn({ text: "fill in the Toast application" });
  let filled = null;
  for (let n = 1; n <= 10; n++) {
    const req = await waitForEvent(t.events, "client_tool", n).catch(() => null);
    if (!req) break;
    if (req.name === "browser_fill" && !filled) filled = req.input.fields;
    const result = { browser_focus: { focused: form.url, opened: false }, browser_snapshot: { title: form.title, url: form.url, text: "Apply" }, browser_fields: form, browser_fill: { filled: (req.input?.fields || []).map(f => f.selector), skipped: [], failed: [] } }[req.name];
    await answerWait(t.store, U, req.waitId, { result });
  }
  await running;
  assert.deepEqual(filled, [{ selector: "#first", value: "Avery" }, { selector: "#email", value: "avery@quinnmail.net" }]);
});

test("what the user said in chat fills gaps memory left (postal code, green card)", () => {
  const f = applicantFacts({ resumes: [RESUME], memory: ["Located in Round Rock, TX"], said: ["Can you enter for me: Round Rock, TX 78664", "I have a green card"] });
  assert.deepEqual([f.city, f.postal, f.authorized, f.sponsorship], ["Round Rock, TX", "78664", true, false]);
  assert.equal(applicantFacts({ resumes: [RESUME], said: ["I don't need sponsorship, I'm a US citizen"] }).sponsorship, false);
});
