// Toast, Dec 15 13:21: APPLY NOW! -> Turbo 202, then a page asking for the code
// Toast emailed. Muse called it "no confirmation", said Gmail wasn't connected
// (the Google token had expired: "Bad Request"), and claimed "processed successfully".
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { withoutClaims } from "../server/agent/guardrails/claims.js";
import { codeIn } from "../server/agent/intent/replies.js";
import { isCodeStep } from "../server/agent/workflows/apply/confirm.js";

const TOAST = "https://careers.toasttab.com/jobs/senior-principal-product-manager-vision-ai-experiences-remote-united-states?gh_jid=8402925";
const goal = () => ({ id: "g1", goal: "Land at least one interview within 30 days", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: TOAST }] });
const formPage = { title: "Senior Principal Product Manager - Vision AI Experiences", url: TOAST, text: "Apply", buttons: [{ text: "APPLY NOW!", selector: "#form_submit_2_0", submits: true }] };
const form = { title: formPage.title, url: TOAST, fields: [{ selector: "#form_email_2_0_2", label: "Email (required)", type: "email", required: true, value: "avery@quinnmail.net" }] };
const codePage = { title: formPage.title, url: TOAST, text: "Check your email. We've emailed you a verification code. Enter the code to finish your application.", buttons: [{ text: "Verify", selector: "#verify", submits: true }] };
const codeForm = { title: formPage.title, url: TOAST, fields: [{ selector: "#verification_code", label: "Verification code", type: "text", required: true, value: "" }] };
const thanks = { title: "Thank you", url: TOAST, text: "Thank you for applying! We've received your application.", buttons: [] };

function fakeSite() {
  let step = "form", code = "";
  return {
    get step() { return step; },
    answer(req) {
      const r = { browser_focus: { focused: TOAST, opened: false },
        browser_describe: req.input?.selector === "#verify" ? { text: "Verify", submits: true } : { text: "APPLY NOW!", submits: true },
        browser_snapshot: step === "form" ? formPage : step === "code" ? codePage : thanks,
        browser_fields: step === "form" ? form : step === "code" ? { ...codeForm, fields: [{ ...codeForm.fields[0], value: code }] } : { fields: [] } }[req.name];
      if (req.name === "browser_fill") { code = req.input.fields[0].value; return { filled: [req.input.fields[0].selector], skipped: [], failed: [] }; }
      if (req.name === "browser_click") { const s = req.input.selector; if (s === "#form_submit_2_0") step = "code"; if (s === "#verify" && code === "482913") step = "done";
        return { clicked: s, ended: "turbo", submitEvent: true, turbo: { success: true, status: 202 }, errors: [] }; }
      return r;
    }
  };
}
async function drive(t, running, site, cards = []) {
  let seen = 0, done = false, out;
  running.then(m => { done = true; out = m; }, e => { done = true; out = e; });
  while (!done) {
    const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
    for (; seen < reqs.length; seen++) await answerWait(t.store, U, reqs[seen].waitId, { result: site.answer(reqs[seen]) });
    const card = t.events.filter(e => e[0] === "msg").map(e => e[1]?.acts?.find(a => a.approval === "pending")).find(Boolean);
    if (card && !cards.includes(card.id)) { cards.push(card.id); await answerWait(t.store, U, card.id, { answer: true }).catch(() => {}); }
    await new Promise(r => setTimeout(r, 5));
  }
  return out;
}
async function submit(t) {
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "Filled.", acts: [], applyingTo: { company: "Toast", role: "Senior PM", url: TOAST, goal_id: "g1" }, t: 1 });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
}
const script = () => [{ tools: [call("browser_click", { selector: "#form_submit_2_0", description: "Submit the application" })] }, { text: "The application has been processed successfully! Please check your browser tab or email." }, { text: "ok" }];

test("the code Toast emailed is read from Gmail and entered; one approval in all", async () => {
  const google = async path => path === "mail/search" ? { messages: [{ from: "Toast Careers <no-reply@toasttab.com>", subject: "Your Toast verification code", preview: "Your code is 482913. It expires in 10 minutes.", date: new Date(Date.now() + 30_000).toISOString() }] } : {};
  const t = setup({ repoSeed: { goals: [goal()] }, google, script: script() });
  await submit(t);
  const site = fakeSite(), cards = [];
  const msg = await drive(t, t.turn({ text: "looks good" }), site, cards);
  assert.equal(site.step, "done");
  assert.equal(cards.length, 1, "the code didn't ask for a second approval");
  assert.match(msg.text, /^Submitted: the site confirmed it received your Toast “Senior PM” application\. I've marked it applied\./);
  assert.doesNotMatch(msg.text, /processed successfully|check your/i);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
});

test("Gmail can't be read (expired): Muse asks for the code, says why, and enters the one the user pastes", async () => {
  const google = async () => { throw new Error("Your Google connection has expired. Reconnect Google in Mini Muse's Settings."); };
  const t = setup({ repoSeed: { goals: [goal()] }, google, script: script() });
  await submit(t);
  const site = fakeSite();
  const msg = await drive(t, t.turn({ text: "looks good" }), site);
  assert.equal(msg.text, "Almost done: Toast accepted the form and emailed you a verification code to finish the application. Paste the code here and I'll enter it. (I couldn't read it from Gmail myself: your Google connection has expired (reconnect Google in Settings).)");
  assert.equal(msg.applyingTo.step, "code");
  const next = await drive(t, t.turn({ text: "the code is 482913" }), site);
  assert.equal(site.step, "done");
  assert.match(next.text, /^Submitted: the site confirmed it received your Toast/);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
});

test("the 13:21 reply's claims are removed; codes and code pages are recognised", () => {
  assert.equal(withoutClaims("The application for the Senior PM position at Toast has been processed successfully! However, there is no confirmation displayed on the page yet.\n\nPlease check your browser tab or email for a confirmation from Toast."), "However, there is no confirmation displayed on the page yet.");
  assert.deepEqual(["Your code is 482913", "Code: AB12CD", "the code is 482913", "48301 Bloomfield"].map(codeIn), ["482913", "AB12CD", "482913", "48301"]);
  assert.equal(isCodeStep(codePage, null), true);
  assert.equal(isCodeStep(formPage, form), false);
});

// The emails the 13:43 trace's mail_search returned (name changed).
const toastMail = [
  { from: "Toast Recruiting <user-7e9d@toast.mail.clinchtalent.com>", subject: "Please verify your login at Toast Careers", date: "2026-12-15T18:21:06.000Z",
    preview: "Hello Avery Here is the code required to complete your form on the Toast careers website. GKB35 This email was generated because of a form submitted on the Toast website, which had your contact details." },
  { from: "no-reply@us.greenhouse-mail.io", subject: "Thanks for applying to Toast!", date: "2026-12-14T15:24:09.000Z",
    preview: "Hi Avery, Thanks for your interest in becoming a Toaster! We're excited that you've chosen to apply for a role with us! You can now rest assured that we've received your application." },
  { from: "Toast Recruiting <user-7e9d@toast.mail.clinchtalent.com>", subject: "Please verify your login at Toast Careers", date: "2026-12-14T15:23:06.000Z",
    preview: "Hello Avery Here is the code required to complete your form on the Toast careers website. KOP91 This email was generated because of a form submitted on the Toast website, which had your contact details." }];

test("Toast's 5-character code (GKB35) is read from its email", () => {
  assert.equal(codeIn(`${toastMail[0].subject} ${toastMail[0].preview}`), "GKB35");
  assert.equal(codeIn(`${toastMail[2].subject} ${toastMail[2].preview}`), "KOP91");
});

test("13:43 'Please check if application is complete': Muse checks Gmail itself and reports the waiting code", async () => {
  const t = setup({ repoSeed: { goals: [goal()] }, google: async () => ({ messages: toastMail }), script: [{ text: "Gmail isn't connected, so I can't check." }] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "I clicked Submit…", acts: [], applyingTo: { company: "Toast", role: "Senior PM", url: TOAST, goal_id: "g1" }, t: 1 });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
  const msg = await t.turn({ text: "Please check if applioctaion is complete", tz: "America/Detroit" });
  assert.match(msg.text, /^Not finished yet: Toast emailed a verification code on Dec 15, 1:21 PM \(“Please verify your login at Toast Careers”\) and is waiting for it: \*\*GKB35\*\*\./);
  assert.match(msg.text, /Also in your Gmail: “Thanks for applying to Toast!” on Dec 14, 10:24 AM/);
  assert.deepEqual([msg.applyingTo.step, msg.applyingTo.code], ["code", "GKB35"]);
  assert.equal(t.llm.seen.length, 0, "answered from Gmail, not by the model");
  // "enter the code" uses it.
  const site = fakeSite(); site.answer({ name: "browser_click", input: { selector: "#form_submit_2_0" } });
  const asked = [];
  const answerAndLog = req => { asked.push([req.name, req.input]); return site.answer(req); };
  await drive(t, t.turn({ text: "enter the code" }), { answer: answerAndLog });
  assert.deepEqual(asked.find(a => a[0] === "browser_fill")[1].fields, [{ selector: "#verification_code", value: "GKB35" }]);
});

test("a reply claiming Gmail isn't connected, while it is, loses that line", async () => {
  const t = setup({ repoSeed: { goals: [goal()] }, google: async () => ({ messages: [] }), script: [{ text: "Gmail isn't connected, so I can't check for confirmation emails. You can connect it on the Connectors page.\n\nAnything else?" }] });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
  const msg = await t.turn({ text: "thanks" });
  assert.equal(msg.text, "Anything else?");
});

test("14:36 'Please check again' on the application in progress is answered from Gmail, not the model", async () => {
  const t = setup({ repoSeed: { goals: [goal()] }, google: async () => ({ messages: toastMail }), script: [{ text: "Gmail is still not connected." }] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "Not confirmed yet.", acts: [], applyingTo: { company: "Toast", role: "Senior PM", url: TOAST, goal_id: "g1" }, t: 1 });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
  const msg = await t.turn({ text: "Please check again", tz: "America/Detroit" });
  assert.match(msg.text, /^Not finished yet: Toast emailed a verification code on Dec 15, 1:21 PM/);
  assert.equal(t.llm.seen.length, 0);
});

test("14:36's reply loses every false 'not connected' / 'check it yourself' line; history is cleaned before the model sees it", async () => {
  const { withoutNotConnected } = await import("../server/agent/guardrails/claims.js");
  const { buildMessages } = await import("../server/agent/orchestrator/prompt.js");
  const reply = "It appears that I didn't find any confirmation from Toast regarding your application, and Gmail is still not connected, so I can't check further details.\n\n### Suggested Actions:\n1. **Manual Check**:\n   - Log into your email account to see if there is a confirmation from Toast.\n\n2. **Reconnect Gmail**: Consider connecting Gmail in the Connectors page.\n\nAnything else?";
  const left = withoutNotConnected(reply);
  assert.doesNotMatch(left, /not connected|log into|reconnect|connectors|manual check/i);
  assert.match(left, /Anything else\?$/);
  const chat = [{ role: "user", text: "check" }, { role: "assistant", text: "Gmail isn't connected, so I can't check. You can connect it on the Connectors page.\n\nThe form is filled." }, { role: "user", text: "again" }];
  const on = JSON.stringify(buildMessages("sys", chat, { gmailOn: true }));
  assert.doesNotMatch(on, /isn't connected|Connectors page/);
  assert.match(on, /The form is filled\./);
  assert.match(JSON.stringify(buildMessages("sys", chat)), /isn't connected/, "left alone when Gmail isn't on");
});
