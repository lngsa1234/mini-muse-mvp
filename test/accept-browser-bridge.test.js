// Acceptance tests: Browser bridge (docs/specs/browser-bridge.md), one per criterion.
// Tools run against a fake relay; the extension script runs in a vm with a fake page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import browser from "../server/agent/tools/browser.js";

const tool = name => browser.tools.find(t => t.name === name);
// The click tools first ask the extension what the element is (browser_describe).
const relayCtx = (el = { text: "Submit application", submits: true, opensApplication: false }) => { const sent = []; return { sent, timeouts: { pageLoad: 0 }, clientTool: async (name, input) => { if (name === "browser_describe") return el; if (name === "browser_snapshot") return { title: "Apply – Acme", url: "https://boards.greenhouse.io/acme/jobs/1", text: "Apply", buttons: [] }; if (name === "browser_fields") return { title: "Apply – Acme", url: "https://boards.greenhouse.io/acme/jobs/1", fields: [{ selector: "#first", label: "First Name", type: "text", value: "Avery" }, { selector: "#email", label: "Email", type: "email", value: "avery@quinnmail.net" }] }; sent.push([name, input]); return { clicked: input.selector }; } }; };

test("browser-bridge AC2: browser_fill refuses when there are no fields", async () => {
  const ctx = relayCtx();
  await assert.rejects(tool("browser_fill").run({ fields: [] }, ctx, { act: () => {} }), /No fields to fill\./);
  assert.equal(ctx.sent.length, 0);
});

test("browser-bridge AC3: clicking Submit shows the filled form and a Submit now button", async () => {
  const ctx = relayCtx(); const cards = [];
  const h = { ask: async (_tool, card) => { cards.push(card); return true; }, act() {}, refusal: () => "refused" };
  await tool("browser_click").run({ selector: "#submit", description: "Submit application" }, ctx, h);
  assert.equal(cards[0].heading, "Submit your application to Acme?");
  assert.equal(cards[0].yes, "Submit now");
  assert.deepEqual(ctx.sent, [["browser_click", { selector: "#submit", watch: true }]]);
});

test("browser-bridge AC4: a click the user doesn't approve clicks nothing", async () => {
  for (const answer of [false, undefined]) {
    const ctx = relayCtx({ text: "Next", submits: false, opensApplication: false });
    const h = { ask: async () => answer, refusal: () => "The user declined." };
    const out = await tool("browser_click").run({ selector: "#next", description: "Next page" }, ctx, h);
    assert.equal(out, "The user declined.");
    assert.equal(ctx.sent.length, 0);
  }
});

// A minimal page for the extension's content script.
function fakeField({ tag = "input", type = "text", name = "", id = "", autocomplete = "" }) {
  const attrs = { type, name, autocomplete };
  return { tagName: tag.toUpperCase(), nodeType: 1, type, name, id, value: "", required: false, labels: [], placeholder: "", parentElement: null,
    getAttribute: k => attrs[k] ?? null, hasAttribute: k => k in attrs, className: "", getClientRects: () => [{}] };
}

test("browser-bridge AC5: password, SSN and card number fields are marked sensitive and not filled", async () => {
  const els = [
    fakeField({ name: "full_name", id: "name" }),
    fakeField({ type: "password", name: "pw", id: "pw" }),
    fakeField({ name: "ssn", id: "ssn" }),
    fakeField({ name: "card_number", id: "cc" })
  ];
  const byId = Object.fromEntries(els.map(e => [e.id, e]));
  const document = {
    title: "Apply", body: { innerText: "" },
    querySelectorAll: sel => sel === "*" ? els : sel.startsWith("#") && byId[sel.slice(1)] ? [byId[sel.slice(1)]] : [],
    querySelector: sel => byId[sel.slice(1)] || null
  };
  const ctx = { document, location: { href: "https://jobs.example/apply" }, getComputedStyle: () => ({ visibility: "visible" }),
    window: {}, Event: class {}, InputEvent: class {}, KeyboardEvent: class {}, MouseEvent: class {} };
  ctx.globalThis = ctx;
  ctx.ShadowRoot = class {};
  for (const e of els) { e.focus = () => {}; e.dispatchEvent = () => {}; e.matches = sel => /\binput\b/.test(sel); e.getRootNode = () => document; }
  vm.runInNewContext(await readFile(new URL("../chrome-extension/target.js", import.meta.url), "utf8"), ctx);

  // Results come from the vm realm; copy them into this one before comparing.
  const here = v => JSON.parse(JSON.stringify(v));
  const { fields } = here(await ctx.__miniMuse.fields());
  assert.deepEqual(fields.filter(f => f.sensitive).map(f => f.selector), ["#pw", "#ssn", "#cc"]);
  assert.ok(!fields.find(f => f.selector === "#name").sensitive);

  const out = here(await ctx.__miniMuse.fill(["#name", "#pw", "#ssn", "#cc"].map(selector => ({ selector, value: "x" }))));
  assert.deepEqual(out.filled, ["#name"]);
  assert.deepEqual(out.skipped, ["#pw", "#ssn", "#cc"]);
  assert.equal(byId.pw.value, "");
});

test("browser-bridge: a button that only opens the application is clicked without a card", async () => {
  const ctx = relayCtx({ text: "Apply for this job", submits: false, opensApplication: true }); const cards = []; const acts = [];
  const h = { ask: async (_t, card) => { cards.push(card); return true; }, act: a => acts.push(a), refusal: () => "refused" };
  const out = await tool("browser_click").run({ selector: "#apply", description: "Open the application" }, ctx, h);
  assert.equal(cards.length, 0);
  assert.deepEqual(ctx.sent, [["browser_click", { selector: "#apply" }]]);
  assert.match(acts[0], /opened the application form/);
  assert.match(out.note, /sent nothing/);
});

test("browser-bridge: 'Apply' that sends a filled form, or an extension that can't check, still asks", async () => {
  for (const el of [{ text: "Apply", submits: true, opensApplication: false }, null]) {
    const cards = [];
    const ctx = { sent: [], clientTool: async (name, input) => { if (name === "browser_describe") { if (!el) throw new Error("This page can't run browser_describe"); return el; } if (name === "browser_fields") return { title: "Apply – Acme", url: "https://boards.greenhouse.io/acme/jobs/1", fields: [{ selector: "#first", label: "First Name", type: "text", value: "Avery" }, { selector: "#email", label: "Email", type: "email", value: "avery@quinnmail.net" }] }; ctx.sent.push([name, input]); return {}; } };
    await tool("browser_click").run({ selector: "#go", description: "Apply" }, ctx, { ask: async (_t, c) => { cards.push(c); return false; }, refusal: () => "declined" });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].heading, "Submit your application to Acme?");
    assert.equal(ctx.sent.length, 0);
  }
});

test("the Submit card lists what the form will send, from the Submit button's frame", async () => {
  const { submitSummary } = await import("../server/agent/guardrails/submit.js");
  const form = { title: "Senior TPM, AI Agents – ParallelPartners", fields: [
    { selector: "#q", label: "Search jobs", type: "text", value: "" },
    { selector: "frame:4 #first_name", label: "First Name *", type: "text", value: "Avery", required: true },
    { selector: "frame:4 #email", label: "Email", type: "email", value: "avery@quinnmail.net", required: true },
    { selector: "frame:4 #phone", label: "Phone", type: "text", value: "", required: true },
    { selector: "frame:4 #resume", label: "Resume/CV", type: "file", attached: "Avery Quinn Resume - ParallelPartners.pdf" },
    { selector: "frame:4 #sponsor", label: "Need sponsorship?", type: "select", value: "no", options: [{ value: "no", label: "No" }, { value: "yes", label: "Yes" }] },
    { selector: "frame:4 #terms", label: "I agree", type: "checkbox", checked: true },
    { selector: "frame:4 #pw", label: "Password", type: "password", sensitive: true }
  ] };
  assert.deepEqual(submitSummary(form, "frame:4 #submit_app"), [
    ["Page", "Senior TPM, AI Agents – ParallelPartners"],
    ["First Name", "Avery"],
    ["Email", "avery@quinnmail.net"],
    ["Resume/CV", "Avery Quinn Resume - ParallelPartners.pdf (attached)"],
    ["Need sponsorship?", "No"],
    ["I agree", "Yes"],
    ["Still empty (required)", "Phone"]
  ]);
  assert.deepEqual(submitSummary(null, "#s"), [["Form", "Couldn't read the form; check it in the tab"]]);
});

test("browser_fill finds the real field when the model drops the frame prefix or makes up a selector", async () => {
  const { resolveField } = await import("../server/agent/tools/browser.js");
  const fields = [
    { selector: "frame:4 #first_name", label: "First Name" },
    { selector: "frame:4 #candidate-location", label: "Location (City)" },
    { selector: "frame:4 #question_123", label: "Postal code" },
    { selector: "frame:4 #pw", label: "Password", sensitive: true }
  ];
  assert.equal(resolveField({ selector: "#first_name", value: "A" }, fields).selector, "frame:4 #first_name");
  assert.equal(resolveField({ selector: "#location", value: "Bloomfield Hills, MI" }, fields).selector, "frame:4 #candidate-location");
  assert.equal(resolveField({ label: "Postal Code", value: "48301" }, fields).selector, "frame:4 #question_123");
  assert.equal(resolveField({ selector: "#password", value: "x" }, fields).unmatched, "#password", "never redirected onto a sensitive field");
  assert.equal(resolveField({ selector: "#favorite_color", value: "blue" }, fields).unmatched, "#favorite_color");
});
