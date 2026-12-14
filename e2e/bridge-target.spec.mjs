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
