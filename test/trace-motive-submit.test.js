// Motive, Dec 22 (12:47-12:50pm), replayed from the traces: Muse asked again for
// boxes already picked, said "Not submitted" about an application that went
// through, then couldn't find Motive's email though it was already in Gmail.
import { test } from "node:test";
import assert from "node:assert/strict";
import MOTIVE from "../evals/engine/simulated/motive-form.json" with { type: "json" };
import { setup, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { refusal, realInvalid, submitSummary } from "../server/agent/guardrails/submit.js";
import { findConfirmation, companyKeys } from "../server/agent/workflows/apply/confirm.js";
import { jobFromPage } from "../public/js/agent/jobpage.js";
import { fakeChrome } from "../evals/engine/run-full-app.mjs";

const URL = MOTIVE.url + "?jr_id=abc123", TITLE = MOTIVE.title;
const CV = "Avery Quinn\nBloomfield Hills, MI | (248) 555-0142 | avery@quinnmail.net\nEXPERIENCE\n- Product manager, connected vehicles";
const BOXES = MOTIVE.fields.filter(f => f.type === "checkbox").map(f => f.label);
const invalid = left => left.map(field => ({ field, message: "Please check this box if you want to proceed." }));
// Everything answered but the ten boxes, except the ones ticked.
const form = (ticked = []) => ({ ...MOTIVE, url: URL, fields: MOTIVE.fields.map(f =>
  f.type === "checkbox" ? { ...f, checked: ticked.includes(f.label) }
    : f.type === "file" ? { ...f, attached: f.selector === "#resume" ? "Avery Quinn Resume.pdf" : "" }
    : f.required ? { ...f, value: f.options ? f.options[0].value : "Avery", chosen: true } : f) });
const page = { title: TITLE, url: URL, text: "Apply for this job", buttons: [{ selector: "#submit", text: "Submit application", submits: true }] };
const LISTED = `The application still needs:\n1. **What matters most to you?**\n${BOXES.map(b => `   - ${b}`).join("\n")}\n\nThen I can submit the application.`;
const OLD_JOB = { company: "", role: TITLE, url: URL };   // as saved before this fix
const promo = { id: "p1", from: "Shop <news@shop.example>", subject: "40% off everything", preview: "Download the application", date: "2026-12-17T20:03:36.000Z" };
const motiveMail = date => ({ id: "m" + date, from: "no-reply@gomotive.com", subject: "Thank you for applying to Motive", preview: "Hello Avery, we received your application for Sr Product Manager - Connected Devices", date });

async function run({ text, chat = [], ticked = [], report, mail = [], script = [] }) {
  const queries = [], calls = [];
  const google = async (path, body) => { queries.push(body.query); return { messages: /motive/i.test(body.query) ? mail : [promo] }; };
  const t = setup({ repoSeed: { docs: [{ id: "d1", title: "Avery Quinn Resume", text: CV, t: 1 }] }, google, script });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
  for (const [i, m] of chat.entries()) await t.store.saveMessage(U, { id: "c" + i, acts: [], t: i + 1, ...m });
  const chrome = fakeChrome({ form: form(ticked), page });
  let seen = 0, done = false, msg;
  const running = t.turn({ text }).then(m => { done = true; msg = m; });
  while (!done) {
    const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
    for (; seen < reqs.length; seen++) {
      const r = reqs[seen]; calls.push(r);
      let a; try { a = { result: chrome.answer(r) }; } catch (e) { a = { error: e.message }; }
      if (r.name === "browser_click" && report) { chrome.state.submitted = false; a = { result: { clicked: "#submit", ...report } }; }
      await answerWait(t.store, U, r.waitId, a);
    }
    const card = t.events.filter(e => e[0] === "msg").map(e => e[1]?.acts?.find(a => a.approval === "pending")).find(Boolean);
    if (card) await answerWait(t.store, U, card.id, { answer: true }).catch(() => {});
    await new Promise(r => setTimeout(r, 5));
  }
  await running;
  return { t, msg, calls, queries, clicked: calls.some(c => c.name === "browser_click"), ticked: chrome.state.form.fields.filter(f => f.checked).map(f => f.label), models: t.llm.seen.length };
}

test("12:47 'can you submit the application': boxes picked in an earlier message are ticked, not asked again", async () => {
  const out = await run({ text: "can you submit the application", chat: [
    { role: "assistant", text: LISTED, applyingTo: OLD_JOB },
    { role: "user", text: "Career growth, Remote work, Culture" },
    { role: "assistant", text: "Please tick those yourself, then I can submit the application." }] });
  assert.deepEqual(out.ticked, ["Career Growth", "Remote Work", "Culture"]);
  assert.ok(out.clicked);
});

test("12:47 with nothing picked yet: one plain question, no click, no notes meant for the model", async () => {
  const out = await run({ text: "can you submit the application", chat: [{ role: "assistant", text: "Ready to submit the application?", applyingTo: OLD_JOB }] });
  assert.match(out.msg.text, /^I filled in the Motive application\.\n\nTo finish the application, I need:\n1\. Pick any that apply: Career Growth/);
  assert.doesNotMatch(out.msg.text, /browser_fill|can.t access an application page|Browser Bridge/);
  assert.ok(!out.clicked);
  assert.equal(out.msg.applyingTo.company, "Motive");
});

const REPORT = { ended: "navigated", submitEvent: false, errors: [], invalid: invalid(BOXES.slice(3)) };
const FILLED_CHAT = [{ role: "assistant", text: "These required boxes are empty. Fill them, then ask me to submit the application.", applyingTo: OLD_JOB }];

test("12:48 'i just filled them. can you submit now': handled in code, and never 'Not submitted' when the page moved on", async () => {
  const out = await run({ text: "i just filled them. can you submit now", ticked: BOXES.slice(0, 3), chat: FILLED_CHAT, report: REPORT });
  assert.ok(out.clicked);
  assert.equal(out.models, 0, "no model step needed");
  assert.doesNotMatch(out.msg.text, /not submitted|didn't accept/i);
  assert.match(out.msg.text, /^I clicked Submit on your Motive .* application, but the page shows no confirmation and nothing from them is in your Gmail yet/);
  assert.equal(out.msg.applyingTo.confirmation, "pending");
  assert.ok(out.msg.applyingTo.submitted_at);
  const card = out.t.events.filter(e => e[0] === "msg").flatMap(e => e[1].acts).find(a => a.card);
  assert.ok(!card.card.rows.some(r => /Still empty/.test(r[0])), "the card doesn't call the other seven boxes empty");
});

test("12:48 with Motive's email already in: submitted", async () => {
  const out = await run({ text: "i just filled them. can you submit now", ticked: BOXES.slice(0, 3), chat: FILLED_CHAT, report: REPORT, mail: [motiveMail(new Date(Date.now() + 1000).toISOString())] });
  assert.match(out.msg.text, /^Submitted: Motive emailed a confirmation/);
});

const AFTER = [{ role: "user", text: "can you submit now" }, { role: "assistant", text: "Not submitted: the site didn't accept the application.", applyingTo: OLD_JOB }];
for (const text of ["can you double check. it seems submited successfully", "I have received the confirmation email. can you double check"])
  test(`12:49-12:50 "${text}": searches by company and finds the email`, async () => {
    const out = await run({ text, chat: AFTER, mail: [motiveMail("2026-12-22T17:49:19.000Z"), motiveMail("2026-12-17T19:12:11.000Z")] });
    assert.match(out.msg.text, /^Yes: Motive confirmed it — “Thank you for applying to Motive” on Dec 22, 12:49/);
    assert.match(out.queries[0], /"motive" OR "gomotive"/);
    assert.equal(out.models, 0);
  });

test("an earlier application's email isn't proof of this one", async () => {
  const out = await run({ text: "can you double check", chat: [{ role: "assistant", text: "I clicked Submit on your application.", applyingTo: { ...OLD_JOB, company: "Motive", role: "Sr PM", submitted_at: "2026-12-22T17:48:45.000Z" } }], mail: [motiveMail("2026-12-17T19:12:11.000Z")] });
  assert.match(out.msg.text, /^Not confirmed: .*There is an earlier one, “Thank you for applying to Motive” on Dec 17/);
});

test("'are you sure' looks again only after an answer about email and an application", async () => {
  const mail = [motiveMail("2026-12-22T17:49:19.000Z")], script = [{ text: "from the model" }];
  const said = text => [{ role: "assistant", text, applyingTo: OLD_JOB }];
  const missed = "I couldn't find a confirmation email for your application.";
  for (const text of ["are you sure that you are geting the most recent emails", "are you sure?"])
    assert.match((await run({ text, chat: said(missed), mail, script })).msg.text, /^Yes: Motive confirmed it/, text);
  assert.equal((await run({ text: "are you sure?", chat: said("Your meeting is at 3pm."), mail, script })).msg.text, "from the model");
  assert.equal((await run({ text: "show me my most recent emails", chat: said(missed), mail, script })).msg.text, "from the model");
});

test("12:50 the model's own vague Gmail search gets the company's mail first", async () => {
  const out = await run({ text: "hmm that seems off, the message from them is there", chat: AFTER, mail: [motiveMail("2026-12-22T17:49:19.000Z")],
    script: [{ tools: [{ id: "c1", name: "mail_search", input: { query: "application confirmation" } }] }, { text: "Found it." }] });
  const result = out.t.llm.seen[1].messages.filter(m => m.role === "tool").at(-1).content;
  assert.ok(result.indexOf("gomotive") >= 0 && result.indexOf("gomotive") < result.indexOf("40% off"));
});

test("untracked and pending: the next message reports the email when it arrives", async () => {
  const sent = { company: "Motive", role: "Sr PM", url: URL, submitted_at: "2026-12-22T17:48:45.000Z", confirmation: "pending" };
  const out = await run({ text: "hi", chat: [{ role: "assistant", text: "I clicked Submit.", applyingTo: sent }], mail: [motiveMail("2026-12-22T17:49:19.000Z")], script: [{ text: "Hi!" }] });
  assert.match(out.msg.text, /^Good news: Motive emailed a confirmation/);
  assert.equal(out.msg.applyingTo.confirmation, "email");
});

test("what counts as refused", () => {
  assert.equal(refusal(REPORT), "");
  assert.match(refusal({ ...REPORT, ended: "timeout" }), /^Leadership: /);
  assert.deepEqual(realInvalid(REPORT.invalid, form(BOXES.slice(0, 3))), [], "the question has its answer");
  assert.equal(realInvalid(REPORT.invalid, form([])).length, 7, "nothing ticked: really missing");
  assert.equal(realInvalid([{ field: "Phone *", message: "Fill in" }], form(BOXES.slice(0, 3))).length, 1);
  assert.ok(submitSummary(form([]), "#submit").some(r => r[0] === "Still empty (required)"));
});

test("the company comes from the page, and matches whole names", () => {
  assert.deepEqual(jobFromPage({ title: TITLE, url: URL }), { role: "Sr Product Manager - Connected Devices", company: "Motive" });
  assert.equal(jobFromPage({ title: "Careers", url: "https://jobs.lever.co/acme/1" }).company, "Acme");
  assert.equal(jobFromPage({ title: "Home / X", url: "https://x.com/home" }).company, "");
  assert.deepEqual(companyKeys({ company: "Motive", url: URL }), ["motive", "gomotive"]);
  const other = { from: "AutoCo <hr@automotive.example>", subject: "Thank you for applying", preview: "The automotive team", date: "2026-12-22T18:00:00Z" };
  assert.equal(findConfirmation([other], { company: "Motive", url: URL }, null), null);
});

test("words that aren't a request to submit don't submit", async () => {
  for (const text of ["should I submit now?", "when can you submit?", "I didn't submit"]) {
    const out = await run({ text, ticked: BOXES.slice(0, 3), chat: FILLED_CHAT, script: [{ text: "Up to you." }] });
    assert.ok(!out.clicked, text);
  }
});
