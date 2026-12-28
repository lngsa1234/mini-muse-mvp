// Dec 28: on a SmartRecruiters form Muse saw one field, "Upload profile image".
// The rest are web components, whose insides the extension never looked at.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { webComponentForm } from "../testkit/web-component-form.mjs";

const read = f => readFileSync(new URL(`../chrome-extension/${f}`, import.meta.url), "utf8");
const target = read("target.js"), bg = read("background.js");
const watchSrc = bg.slice(bg.indexOf("func: async sel => {") + "func: ".length, bg.indexOf("\n    }\n  }).catch") + 6);
const call = (page, type, arg) => page.evaluate(([t, a]) => globalThis.__miniMuse[t](a), [type, arg]);
const field = async (page, label) => (await call(page, "fields")).fields.find(f => f.label.startsWith(label));

test.beforeEach(async ({ page }) => { await page.setContent(webComponentForm); await page.addScriptTag({ content: target }); });

test("web components: every field is read, with its label, and another extension's panel isn't", async ({ page }) => {
  const { fields } = await call(page, "fields");
  expect(fields.map(f => [f.label, f.required])).toEqual([
    ["Easy Apply: Choose a file or drop it here", false], ["Upload profile image", false],
    ["First name", true], ["Last name", true], ["Email", true], ["Confirm your email", true], ["City", false], ["Phone number", false],
    ["LinkedIn", false], ["Resume: Choose a file or drop it here", false],
    ["Your application will trigger some processing of your personal data. See the privacy notice.", true]]);
  expect(new Set(fields.map(f => f.selector)).size).toBe(fields.length);
  expect(fields.find(f => f.label === "Upload profile image").note).toMatch(/photo/i);
  const { buttons } = await call(page, "snapshot");
  expect(buttons.filter(b => b.submits).map(b => b.text)).toEqual(["Submit"]);
  expect(buttons.map(b => b.text)).not.toContain("Resume");
});

test("web components: fields are filled, a City suggestion is picked, the notice is ticked", async ({ page }) => {
  const sel = async l => (await field(page, l)).selector;
  const values = { "First name": "Avery", "Last name": "Quinn", Email: "avery@quinnmail.net", "Confirm your email": "avery@quinnmail.net", "Phone number": "555 010 0199", City: "Bloomfield Hills, MI", "Your application": "true" };
  const list = []; for (const [l, value] of Object.entries(values)) list.push({ selector: await sel(l), value });
  const out = await call(page, "fill", list);
  expect(out.failed).toEqual([]);
  expect(await page.evaluate(() => window.log)).toMatchObject({ city: "Bloomfield Hills, MI, United States", typed: { "first-name-input": "Avery", "email-input": "avery@quinnmail.net" } });
  expect((await field(page, "City")).value).toBe("Bloomfield Hills, MI, United States");
  expect((await field(page, "Your application")).checked).toBe(true);
});

test("web components: the résumé goes in, and still shows as attached when the site empties the input", async ({ page }) => {
  const { selector } = await field(page, "Resume");
  await call(page, "upload", { selector, name: "Avery Quinn Resume.pdf", mime: "application/pdf", base64: Buffer.from("%PDF").toString("base64") });
  expect((await field(page, "Resume")).attached).toBe("Avery Quinn Resume.pdf");
  expect((await field(page, "Easy Apply")).attached).toBe("");
});

test("web components: Submit is recognised, clicked, and what the site says is reported", async ({ page }) => {
  const { selector } = (await call(page, "snapshot")).buttons.find(b => b.text === "Submit");
  expect(await call(page, "describe", selector)).toMatchObject({ text: "Submit", submits: true, opensApplication: false });
  const out = await page.evaluate(async ([src, sel]) => (await eval(`(${src})`)(sel)).ok, [watchSrc, selector]);
  expect(await page.evaluate(() => window.log.clicked)).toEqual(["Submit"]);
  expect(out.errors).toContain("First name is required");
});

test("a button that opens a list is a dropdown: choices listed, one picked, and it reads back", async ({ page }) => {
  await page.setContent(`<x-pick></x-pick><script>
    customElements.define("x-pick", class extends HTMLElement { connectedCallback() {
      const r = this.attachShadow({ mode: "open" });
      r.innerHTML = '<label id="l">Will you need sponsorship?</label><button type="button" role="combobox" aria-labelledby="l" aria-required="true" aria-controls="m" aria-expanded="false">Select</button><div id="m"></div>';
      const b = r.querySelector("button"), m = r.querySelector("#m"), close = () => { m.innerHTML = ""; b.setAttribute("aria-expanded", "false"); };
      b.addEventListener("click", () => { if (m.children.length) return close(); b.setAttribute("aria-expanded", "true");
        for (const t of ["Yes", "No"]) { const o = document.createElement("div"); o.setAttribute("role", "option"); o.textContent = t; o.onclick = () => { b.textContent = t; close(); }; m.append(o); } });
    } });</script>`);
  await page.addScriptTag({ content: target });
  const f = await field(page, "Will you need");
  expect(f).toMatchObject({ required: true, value: "", options: [{ label: "Yes" }, { label: "No" }] });
  expect((await call(page, "fill", [{ selector: f.selector, value: "No" }])).failed).toEqual([]);
  expect((await field(page, "Will you need")).value).toBe("No");
});

test("submit watch: a site without a <form> that moves on in the same page isn't a refusal", async ({ page }) => {
  await page.goto("/healthz");
  await page.setContent(`<button id="go">Submit</button><script>document.querySelector("#go").onclick = () => setTimeout(() => history.pushState({}, "", "/healthz?sent"), 300);</script>`);
  const out = await page.evaluate(async ([src, sel]) => (await eval(`(${src})`)(sel)).ok, [watchSrc, "#go"]);
  expect(out).toMatchObject({ ended: "navigated", submitEvent: null, errors: [] });
});

test("web components: password, SSN and card number fields are never filled", async ({ page }) => {
  await page.setContent(`<x-f id="user" label="Full name"></x-f><x-f id="a" label="Password" type="password"></x-f><x-f id="b" label="Social Security number"></x-f><x-f id="card_number" label="Pay with"></x-f>
    <script>customElements.define("x-f", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = '<input id="in" type="' + (this.getAttribute("type") || "text") + '">'; } });</script>`);
  await page.addScriptTag({ content: target });
  const { fields } = await call(page, "fields");
  expect(fields.map(f => [f.label, !!f.sensitive])).toEqual([["Full name", false], ["Password", true], ["Social Security number", true], ["Pay with", true]]);
  const out = await call(page, "fill", fields.map(f => ({ selector: f.selector, value: "x" })));
  expect([out.filled.length, out.skipped.length]).toEqual([1, 3]);
  expect(await page.evaluate(() => [...document.querySelectorAll("x-f")].map(h => h.shadowRoot.querySelector("input").value))).toEqual(["x", "", "", ""]);
});
