// The extension's page script (chrome-extension/target.js) on real HTML:
// which buttons open an application and which send it.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const target = readFileSync(new URL("../chrome-extension/target.js", import.meta.url), "utf8");
const load = async (page, html) => { await page.setContent(html); await page.addScriptTag({ content: target }); };
const call = (page, type, arg) => page.evaluate(([t, a]) => globalThis.__miniMuse[t](a), [type, arg]);

test("a posting's Apply button opens the application; a filled form's Submit sends it", async ({ page }) => {
  await load(page, `
    <h1>Senior TPM, AI Agents</h1><p>About the role…</p>
    <a id="applyLink" href="#app">Apply for this job</a>
    <form id="app"><label>First name <input name="first"></label><label>Last name <input name="last"></label>
      <label>Email <input name="email"></label><input type="hidden" name="token" value="x">
      <input type="file" name="resume" style="display:none">
      <button id="send">Submit application</button><button id="apply2" type="submit">Apply</button></form>
    <form><input name="q"><button id="filter">Apply</button></form>`);
  expect(await call(page, "describe", "#applyLink")).toMatchObject({ opensApplication: true, submits: false });
  expect(await call(page, "describe", "#send")).toMatchObject({ opensApplication: false, submits: true });
  // "Apply" that submits a filled application form still counts as sending.
  expect(await call(page, "describe", "#apply2")).toMatchObject({ opensApplication: false, submits: true });
  // A search filter's "Apply" sends no application.
  expect(await call(page, "describe", "#filter")).toMatchObject({ opensApplication: true, submits: false });
  const snap = await call(page, "snapshot");
  expect(snap.buttons.map(b => b.text)).toEqual(expect.arrayContaining(["Apply for this job", "Submit application"]));
  // Hidden tokens aren't fields; a hidden résumé upload still is.
  const { fields } = await call(page, "fields");
  expect(fields.map(f => f.selector)).toEqual(['input[name="first"]', 'input[name="last"]', 'input[name="email"]', 'input[name="resume"]', 'input[name="q"]']);
});

test("a résumé goes into a file field; sign-in, sign-up and CAPTCHA pages are recognised", async ({ page }) => {
  await load(page, `<form><label>Resume <input id="cv" type="file" accept=".pdf"></label><input id="name"></form>`);
  const pdf = Buffer.from("%PDF-1.7 test").toString("base64");
  expect(await call(page, "upload", { selector: "#cv", name: "Avery Quinn Resume.pdf", mime: "application/pdf", base64: pdf })).toMatchObject({ attached: "Avery Quinn Resume.pdf", bytes: 13 });
  expect(await page.evaluate(() => document.querySelector("#cv").files[0].name)).toBe("Avery Quinn Resume.pdf");
  expect((await call(page, "fields")).fields.find(f => f.selector === "#cv").attached).toBe("Avery Quinn Resume.pdf");
  await expect(call(page, "upload", { selector: "#name", name: "x.pdf", base64: pdf })).rejects.toThrow(/No file upload field/);

  await load(page, `<h1>Sign in</h1><input type="email"><input type="password"><a href="#">Forgot password?</a>`);
  expect((await call(page, "fields")).page).toMatchObject({ password_fields: 1, sign_in: true, captcha: false });
  await load(page, `<h1>Create an account</h1><input type="email"><input type="password"><input type="password"><div class="g-recaptcha" style="width:300px;height:80px"></div>`);
  expect((await call(page, "fields")).page).toMatchObject({ password_fields: 2, sign_up: true, captcha: true });
  await load(page, `<form><input name="first"><input name="last"></form>`);
  expect((await call(page, "fields")).page).toMatchObject({ password_fields: 0, captcha: false, sign_in: false, sign_up: false });
});

test("on a long form the Submit button is listed first, never cut off", async ({ page }) => {
  const filler = Array.from({ length: 45 }, (_, i) => `<button type="button">Attach ${i}</button>`).join("");
  await load(page, `<form><input name="a"><input name="b"><input name="c">${filler}<button id="go">Submit application</button></form>`);
  const { buttons } = await call(page, "snapshot");
  expect(buttons[0]).toMatchObject({ text: "Submit application", submits: true });
  expect(buttons.length).toBe(40);
});

test("fill: React-style inputs register, a bad field doesn't stop the rest, agreements get checked", async ({ page }) => {
  await load(page, `<form>
    <input id="first" required><input id="email" type="email" required>
    <label><input id="agree" type="checkbox" required> I acknowledge the privacy notice</label>
    <select id="gender"><option value="">Select…</option><option value="m">Male</option><option value="f">Female</option><option value="d">I decline to self-identify</option></select>
  </form>`);
  // Like React: the component's state only changes when an input event brings a
  // value it hasn't seen; a plain el.value = … updates its tracker and is ignored.
  await page.evaluate(() => {
    window.state = {};
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    for (const el of document.querySelectorAll("#first, #email")) {
      let tracker = "";
      Object.defineProperty(el, "value", { configurable: true, get() { return get.call(this); }, set(v) { tracker = String(v); set.call(this, v); } });
      el.addEventListener("input", () => { if (el.value !== tracker) { window.state[el.id] = el.value; tracker = el.value; } });
    }
  });
  const out = await call(page, "fill", [
    { selector: "#first", value: "Avery" },
    { selector: "#nope", value: "x" },
    { selector: "#email", value: "avery@quinnmail.net" },
    { selector: "#agree", value: "yes" },
    { selector: "#gender", value: "Decline" }
  ]);
  expect(out.filled).toEqual(["#first", "#email", "#agree", "#gender"]);
  expect(out.failed).toEqual([{ selector: "#nope", error: "no field matches this selector" }]);
  expect(await page.evaluate(() => window.state)).toEqual({ first: "Avery", email: "avery@quinnmail.net" });
  expect(await page.evaluate(() => [document.querySelector("#agree").checked, document.querySelector("#gender").value])).toEqual([true, "d"]);
  const bad = await call(page, "fill", [{ selector: "#gender", value: "Prefer to dance" }]);
  expect(bad.failed[0].error).toMatch(/no option matches “Prefer to dance” \(options: Select…, Male, Female, I decline to self-identify\)/);
});

test("autocomplete location: types, waits for suggestions, picks the best one", async ({ page }) => {
  // Like Google Places: suggestions appear after typing; only a click on one sets the value the form keeps.
  await load(page, `<form><input id="loc" class="pac-target-input" autocomplete="off"><input id="city" role="combobox" aria-autocomplete="list"></form>`);
  await page.evaluate(() => {
    window.chosen = {};
    const suggest = (input, list, cls, attrs) => input.addEventListener("input", () => {
      document.querySelectorAll(`.${cls}`).forEach(n => n.remove());
      const q = input.value.toLowerCase();
      for (const text of list.filter(t => q.split(/[ ,]+/).filter(Boolean).every(w => t.toLowerCase().includes(w)))) {
        const o = document.createElement("div"); o.className = cls; o.textContent = text; Object.entries(attrs).forEach(([k, v]) => o.setAttribute(k, v));
        o.addEventListener("mousedown", () => { input.value = text; window.chosen[input.id] = text; });
        setTimeout(() => document.body.appendChild(o), 150);
      }
    });
    const places = ["Bloomfield Hills, MI, USA", "Bloomfield Township, MI, USA", "Bloomfield, NJ, USA"];
    suggest(document.querySelector("#loc"), places, "pac-item", {});
    suggest(document.querySelector("#city"), places, "opt", { role: "option" });
  });
  const fields = (await call(page, "fields")).fields;
  expect(fields.find(f => f.selector === "#loc").autocomplete).toMatch(/pick from the suggestions/);
  const out = await call(page, "fill", [{ selector: "#loc", value: "Bloomfield Hills, MI 48301" }, { selector: "#city", value: "Bloomfield Hills, MI" }]);
  expect(out.failed).toEqual([]);
  expect(out.picked).toEqual({ "#loc": "Bloomfield Hills, MI, USA", "#city": "Bloomfield Hills, MI, USA" });
  expect(await page.evaluate(() => window.chosen)).toEqual({ loc: "Bloomfield Hills, MI, USA", city: "Bloomfield Hills, MI, USA" });
});

test("autocomplete with no matching suggestion fails clearly instead of claiming it filled", async ({ page }) => {
  await load(page, `<form><input id="loc" role="combobox"></form>`);
  const out = await call(page, "fill", [{ selector: "#loc", value: "Atlantis" }]);
  expect(out.filled).toEqual([]);
  expect(out.failed[0].error).toMatch(/typed “Atlantis” but no suggestion matched/);
});

test("Toast's native dropdowns: fields() reports the selected value, so a fill is seen to stick", async ({ page }) => {
  // The markup careers.toasttab.com serves (Clinch + Stimulus), trimmed.
  await load(page, `<form id="new_form_submission_2_0" class="form-template">
    <div class="form-group" data-kind="dropdown" data-controller="call-to-action--job-conditional-question">
      <label for="question_2_0_4_0_4">Are you legally authorized to work in the country where this job is located? <small>(required)</small></label>
      <select id="question_2_0_4_0_4" class="form-control" required data-action="call-to-action--job-conditional-question#conditionallyDisplayQuestion">
        <option value="" label=" "></option><option value="94465789f8331ad12f75a072a9c7a183">Yes</option><option value="7fc0f70a0fcb3034ec9504b612d4ee72">No</option></select></div>
    <label for="question_2_0_4_0_6">By selecting "I agree" … (required)</label>
    <select id="question_2_0_4_0_6" class="form-control" required><option value="" label=" "></option><option value="a957559764a49502c3a0755dce3ce4c4">I agree</option></select>
  </form>`);
  const before = (await call(page, "fields")).fields.find(f => f.selector === "#question_2_0_4_0_4");
  expect([before.value, before.selected]).toEqual(["", ""]);
  const out = await call(page, "fill", [{ selector: "#question_2_0_4_0_4", value: "Yes" }, { selector: "#question_2_0_4_0_6", value: "I agree" }]);
  expect(out.failed).toEqual([]);
  const after = (await call(page, "fields")).fields;
  expect(after.map(f => [f.selector, f.value, f.selected])).toEqual([
    ["#question_2_0_4_0_4", "94465789f8331ad12f75a072a9c7a183", "Yes"],
    ["#question_2_0_4_0_6", "a957559764a49502c3a0755dce3ce4c4", "I agree"]]);
});

// The watch code background.js runs in the page's world, taken from its source.
const bg = readFileSync(new URL("../chrome-extension/background.js", import.meta.url), "utf8");
const watchSrc = bg.slice(bg.indexOf("func: async sel => {") + "func: ".length, bg.indexOf("\n    }\n  }).catch") + 6);

test("submit watch: the browser's own validation messages are reported", async ({ page }) => {
  await page.setContent(`<form id="f"><label for="pc">What's your postal code?</label><input id="pc" required><button id="go" type="submit">APPLY NOW!</button></form>`);
  const out = await page.evaluate(async ([src, sel]) => (await eval(`(${src})`)(sel)).ok, [watchSrc, "#go"]);
  expect(out.invalid).toEqual([{ field: "What's your postal code?", message: expect.stringMatching(/fill (out|in) this field/i) }]);
  expect(out.submitEvent).toBe(false);
});

test("submit watch: a Turbo submission the server rejects is reported with its status and errors", async ({ page }) => {
  await page.setContent(`<form id="f" action="javascript:void 0"><input id="n" value="Avery"><button id="go" type="submit">APPLY NOW!</button></form>`);
  await page.evaluate(() => document.querySelector("#f").addEventListener("submit", e => {
    e.preventDefault();
    setTimeout(() => {
      document.body.insertAdjacentHTML("beforeend", `<div class="alert alert-danger">Resume can't be blank</div>`);
      // As Turbo does: a bubbling event from the form, detail set at creation.
      e.target.dispatchEvent(new CustomEvent("turbo:submit-end", { bubbles: true, detail: { success: false, fetchResponse: { response: { status: 422, redirected: false } } } }));
    }, 100);
  }));
  const out = await page.evaluate(async ([src, sel]) => (await eval(`(${src})`)(sel)).ok, [watchSrc, "#go"]);
  expect(out).toMatchObject({ submitEvent: true, turbo: { success: false, status: 422 }, errors: ["Resume can't be blank"], ended: "turbo" });
});
