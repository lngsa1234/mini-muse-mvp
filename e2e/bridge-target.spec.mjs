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
