// The extension's page script against a form built with the real react-select
// library, the way Greenhouse's newer job boards (Conviva, Dec 16) render
// Country, Location and every Yes/No question. Before this, the picks went in
// but fields() read them back as empty, so Muse called them failed and refused
// to submit. Source of the fixture: e2e/fixtures/src/greenhouse-react-select.jsx.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const target = readFileSync(new URL("../chrome-extension/target.js", import.meta.url), "utf8");
const html = readFileSync(new URL("./fixtures/greenhouse-react-select.html", import.meta.url), "utf8");
const call = (page, type, arg) => page.evaluate(([t, a]) => globalThis.__miniMuse[t](a), [type, arg]);
const load = async page => {
  await page.setContent(html);
  await page.waitForSelector("#question_6");
  await page.addScriptTag({ content: target });
};
const field = (form, sel) => form.fields.find(f => f.selector === sel);

test("react-select dropdowns: options are listed before filling, picks are read back after", async ({ page }) => {
  await load(page);
  const before = await call(page, "fields");
  // Every dropdown's choices, so the model (and code) can pick an exact label.
  expect(field(before, "#question_4").options.map(o => o.label)).toEqual(["I have read and acknowledge the Candidate Privacy Notice"]);
  expect(field(before, "#gender").options.map(o => o.label)).toContain("Decline To Self Identify");
  expect(field(before, "#country").options.map(o => o.label)).toContain("United States +1");
  expect(field(before, "#question_2")).toMatchObject({ required: true, value: "" });
  // react-select's hidden "required" twins aren't fields; the dropdowns they
  // belong to are required. The async location box has no options to list.
  expect(before.fields.every(f => f.label)).toBe(true);
  expect(field(before, "#question_6").required).toBe(true);
  expect(field(before, "#gender").required).toBe(false);
  expect(field(before, "#candidate-location").options).toBeUndefined();
  // Reading the options leaves no menu open and nothing picked.
  expect(await page.locator(".select__menu").count()).toBe(0);

  const out = await call(page, "fill", [
    { selector: "#first_name", value: "Ling" },
    { selector: "#email", value: "lngsa.wang@gmail.com" },
    { selector: "#country", value: "United States" },
    { selector: "#candidate-location", value: "Bloomfield Hills, MI" },
    { selector: "#question_2", value: "Yes" },
    { selector: "#question_3", value: "No" },
    { selector: "#question_4", value: "I have read and acknowledge the Candidate Privacy Notice" },
    { selector: "#question_5", value: "yes" },
    { selector: "#gender", value: "Decline To Self Identify" }
  ]);
  expect(out.failed).toEqual([]);
  expect(out.picked).toMatchObject({ "#country": "United States +1", "#candidate-location": "Bloomfield Hills, Michigan, United States", "#question_2": "Yes", "#question_3": "No" });

  const after = await call(page, "fields");
  expect(field(after, "#first_name").value).toBe("Ling");
  expect(field(after, "#country").value).toBe("United States +1");
  expect(field(after, "#candidate-location").value).toBe("Bloomfield Hills, Michigan, United States");
  expect(field(after, "#question_2").value).toBe("Yes");
  expect(field(after, "#question_3").value).toBe("No");
  expect(field(after, "#question_4").value).toMatch(/acknowledge/);
  expect(field(after, "#question_5").value).toBe("Yes");
  expect(field(after, "#gender").value).toBe("Decline To Self Identify");
  expect(field(after, "#question_6").value).toBe("");
  // What the page itself shows agrees.
  await expect(page.locator(".select__single-value")).toHaveText(["United States +1", "Bloomfield Hills, Michigan, United States", "Yes", "No", "I have read and acknowledge the Candidate Privacy Notice", "Yes", "Decline To Self Identify"]);
});

test("a react-select value with no matching option fails with the real choices listed", async ({ page }) => {
  await load(page);
  const out = await call(page, "fill", [{ selector: "#question_6", value: "$300k" }]);
  expect(out.failed).toHaveLength(1);
  expect(out.failed[0].error).toMatch(/\$150k-\$200k/);
  expect(await page.locator(".select__single-value").count()).toBe(0);
});

// Chrome slows a background tab's timers to about one a second. Counted in
// steps, one location box took most of a minute and nothing after it was filled
// (Samsara, Dec 23).
for (const worker of [true, false]) test(`in a background tab a form still fills in seconds (${worker ? "with" : "without"} the extension's own clock)`, async ({ page }) => {
  await page.setContent(html);
  await page.waitForSelector("#question_6");
  await page.evaluate(worker => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = (f, ms = 0, ...a) => real(f, Math.max(1000, ms), ...a);
    Object.defineProperty(document, "hidden", { get: () => true });
    window.chrome = { runtime: { sendMessage: worker ? m => new Promise(r => real(() => r(true), m.ms)) : () => Promise.reject(new Error("no worker")) } };
  }, worker);
  await page.addScriptTag({ content: target });
  const t0 = Date.now();
  const out = await call(page, "fill", [
    { selector: "#candidate-location", value: "Nowhere That Exists" },
    { selector: "#question_2", value: "Yes" }, { selector: "#first_name", value: "Ling" }
  ]);
  expect(Date.now() - t0).toBeLessThan(worker ? 11_000 : 20_000);
  expect(out.filled.sort()).toEqual(["#first_name", "#question_2"]);
  expect(out.failed.map(f => f.selector)).toEqual(["#candidate-location"]);
});
