// Gmail is checked for confirmations minutes after a submit, without a message
// from the user (Samsara wrote one minute after the submit, Dec 23).
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U } from "../testkit/agent.js";
import { checkConfirmations } from "../server/agent/workflows/apply/watch-mail.js";
import { dispatchAgent } from "../server/api/agent.js";

const NOW = Date.parse("2026-12-23T21:45:00Z"), at = m => new Date(NOW - m * 60_000).toISOString();
const samsara = { company: "Samsara", role: "Applied Product Manager, AI Agents", url: "https://www.samsara.com/company/careers/roles/8439071", status: "drafted", submitted_at: at(7), confirmation: "pending", t: NOW - 7 * 60_000 };
const mail = (o = {}) => ({ id: "m1", from: "no-reply@us.greenhouse-mail.io", subject: "Thank you for applying to Samsara", preview: "We received your application.", date: at(6), ...o });
const world = async ({ jobs = [], chat = [], mails = [], fail } = {}) => {
  const t = setup({ script: [{ text: "MODEL" }] }), asked = [];
  await t.store.patchState(U, { jobs });
  for (const m of chat) await t.store.saveMessage(U, m);
  const google = async (action, body) => { asked.push(body.query); if (fail) throw new Error(fail); return { messages: mails }; };
  return { ...t, asked, check: () => checkConfirmations(U, { store: t.store, repo: t.repo, google, now: () => NOW }), jobs: async () => (await t.store.getState(U)).jobs, chat: () => t.store.listChat(U) };
};

test("a confirmation marks the application and leaves one note, however often it's checked", async () => {
  const w = await world({ jobs: [samsara], mails: [mail()] });
  const out = await w.check();
  assert.equal(out.notes.length, 1);
  assert.match(out.notes[0].text, /^Samsara confirmed your “Applied Product Manager, AI Agents” application by email/);
  const [a] = await w.jobs();
  assert.deepEqual([a.status, a.confirmation, a.url], ["applied", "email: Thank you for applying to Samsara", samsara.url]);
  assert.equal((await w.check()).notes.length, 0);
  assert.equal((await w.chat()).length, 1);
});

test("another company's email, or one from before the submit, confirms nothing", async () => {
  for (const m of [mail({ subject: "Thank you for applying to Tekmetric" }), mail({ date: at(600) })]) {
    const w = await world({ jobs: [samsara], mails: [m] });
    assert.equal((await w.check()).changed, false);
    assert.equal((await w.jobs())[0].confirmation, "pending");
  }
});

test("a job the user sent themselves: company and role marks it, company alone only asks", async () => {
  const via = { company: "Via", role: "Senior Product Manager, Transit", url: "https://boards.greenhouse.io/via/jobs/2", status: "saved", t: NOW - 60 * 60_000 };
  const both = await world({ jobs: [via], mails: [mail({ subject: "Thanks for applying to Via", preview: "Your application for Senior Product Manager, Transit was received" })] });
  assert.equal((await both.check()).notes.length, 1);
  assert.equal((await both.jobs())[0].status, "applied");
  const one = await world({ jobs: [via], mails: [mail({ subject: "Thanks for applying to Via" })] });
  assert.match((await one.check()).notes[0].text, /doesn't say which role.*tell me “I applied to Via”/);
  assert.equal((await one.jobs())[0].status, "saved");
  assert.equal((await one.check()).notes.length, 0, "asked once");
});

test("nothing to wait for: Gmail isn't touched. A turn running: it waits", async () => {
  const idle = await world({ jobs: [{ ...samsara, status: "applied", confirmation: "email: x" }] });
  assert.deepEqual(await idle.check(), { notes: [], changed: false }); assert.equal(idle.asked.length, 0);
  const busy = await world({ jobs: [samsara], mails: [mail()], chat: [{ id: "a", role: "assistant", text: "", live: true, updatedAt: NOW, t: NOW, acts: [] }] });
  assert.equal((await busy.check()).busy, true); assert.equal(busy.asked.length, 0);
});

test("an expired Google connection is said once a day, not on every check", async () => {
  const w = await world({ jobs: [samsara], fail: "Google connection expired. Reconnect Google." });
  assert.match((await w.check()).notes[0].text, /can't check Gmail for Samsara's confirmation.*Reconnect Google/);
  assert.equal((await w.check()).notes.length, 0);
});

test("a note doesn't change what the user is answering", async () => {
  const Q = "How did you hear about us?";
  const w = await world({ jobs: [samsara], mails: [mail()], chat: [{ id: "a", role: "assistant", acts: [], t: 1, text: `To finish the application, I need:\n1. ${Q}`, applyingTo: { company: "Tekmetric", role: "PM", url: "https://t.example/jobs/1", progress: { step: "needs_answers", waiting: [Q] } } }] });
  assert.equal((await w.check()).notes.length, 1);
  await w.turn({ text: "linkedin" });
  assert.match(JSON.stringify((await w.store.getState(U)).memory), /How did you hear about us\?: linkedin/i);
});

test("the API answers without touching Gmail when Google isn't connected", async () => {
  const out = await dispatchAgent({}, { method: "POST", action: "confirmations", userId: U, body: {} }, () => ({ connected: false }));
  assert.deepEqual(out, { status: 200, json: { notes: [], changed: false } });
});

test("checks are due 2, 5, 15 and 60 minutes after a submit, on opening, and on coming back", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../public/js/workflow/confirmations.js", import.meta.url), "utf8");
  const pure = src.replace(/^import .*$/gm, "").replace(/^let lastAt[\s\S]*$/m, "");
  const { checkDue } = await import("data:text/javascript," + encodeURIComponent(pure));
  const s = { jobs: [samsara], plans: [] }, sub = Date.parse(samsara.submitted_at), M = 60_000;
  const due = (mins, last) => checkDue(s, sub + last * M, sub + mins * M);
  assert.deepEqual([[1, 0.5], [2, 1], [3, 2], [5, 3], [10, 5], [15, 10], [60, 20], [120, 61]].map(([m, l]) => due(m, l)), [false, true, false, true, false, true, true, false]);
  assert.equal(checkDue(s, 0, sub + 9 * M), true, "just opened");
  assert.equal(checkDue(s, sub, sub + 3 * M, { back: true }), false);
  assert.equal(checkDue(s, sub, sub + 6 * M, { back: true }), true);
  assert.equal(checkDue({ jobs: [], plans: [] }, 0, sub), false);
});
