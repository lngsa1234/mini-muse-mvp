// Dec 15 (Toast): the click came back "submitted: unconfirmed", the model said
// "successfully submitted", told the user to check their email, and the job
// stayed "drafted" — with Gmail connected the whole time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findConfirmation, companyKeys } from "../server/agent/workflows/apply/confirm.js";
import { withoutClaims } from "../server/agent/guardrails/claims.js";
import { setup, waitForEvent, call, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";

const TOAST = "https://careers.toasttab.com/jobs/senior-principal-product-manager-vision-ai-experiences-remote-united-states?gh_jid=8402925";
const job = { company: "Toast", url: TOAST };

test("a confirmation email is recognised by the company (or its site name) and its wording", () => {
  assert.deepEqual(companyKeys(job), ["toast", "toasttab"]);
  const at = "2026-12-15T17:36:48Z";
  const mail = [
    { from: "Toast Careers <no-reply@toasttab.com>", subject: "Toast newsletter", preview: "New features", date: "2026-12-15T17:40:00Z" },
    { from: "Acme <jobs@acme.example>", subject: "Thank you for applying", preview: "", date: "2026-12-15T17:40:00Z" },
    { from: "Toast Talent <talent@toasttab.com>", subject: "Thank you for applying to Toast!", preview: "We've received your application for Senior Principal…", date: "2026-12-15T17:37:30Z" }
  ];
  assert.equal(findConfirmation(mail, job, at).subject, "Thank you for applying to Toast!");
  assert.equal(findConfirmation([{ ...mail[2], date: "2026-12-01T00:00:00Z" }], job, at), null, "an older one doesn't count");
});

test("a claim of success is removed when nothing confirmed it", () => {
  const text = "The application for the Senior PM position at Toast has been successfully submitted!\n\n- Email: x\n\nPlease check your email or the application tab for any confirmation from Toast.";
  assert.equal(withoutClaims(text), "- Email: x");
});

const goal = extra => ({ id: "g1", goal: "Land at least one interview within 30 days", t: 1, steps: [{ text: "Apply", owner: "user", status: "todo" }], applications: [{ company: "Toast", role: "Senior PM", status: "drafted", url: TOAST, ...extra }] });
const form = { title: "Senior Principal Product Manager - Vision AI Experiences", url: TOAST, fields: [{ selector: "#form_email_2_0_2", label: "Email (required)", type: "email", required: true, value: "avery@quinnmail.net" }] };
const page = (text = "Apply") => ({ title: form.title, url: TOAST, text, buttons: [{ text: "APPLY NOW!", selector: "#form_submit_2_0", submits: true }] });
const google = mail => { const g = async (path, body) => { if (path === "mail/search") { g.queries.push(body.query); return { messages: mail }; } throw new Error("no " + path); }; g.queries = []; return g; };

// Runs a turn to the end, answering the extension's requests and approving the
// Submit card as they appear.
async function drive(t, running, answer) {
  let seen = 0, done = false, out;
  running.then(m => { done = true; out = m; });
  while (!done) {
    const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
    for (; seen < reqs.length; seen++) await answerWait(t.store, U, reqs[seen].waitId, { result: answer(reqs[seen]) });
    const card = t.events.filter(e => e[0] === "msg").map(e => e[1]?.acts?.find(a => a.approval === "pending")).find(Boolean);
    if (card && !card.answered) { card.answered = true; await answerWait(t.store, U, card.id, { answer: true }).catch(() => {}); }
    await new Promise(r => setTimeout(r, 5));
  }
  return out;
}

async function submitTurn({ afterText, mail }) {
  const g = google(mail);
  const t = setup({ repoSeed: { goals: [goal()] }, google: g, script: [
    { tools: [call("browser_click", { selector: "#form_submit_2_0", description: "Submit the application" })] },
    { text: "The application for Toast has been successfully submitted! Please check your email for a confirmation." },
    { text: "Hi!" }] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "Filled.", acts: [], applyingTo: { company: "Toast", role: "Senior PM", url: TOAST, goal_id: "g1" }, t: 1 });
  await t.store.patchState(U, { connectors: { mail: { on: true, writes: "ask" } } });
  let clicked = false;
  const msg = await drive(t, t.turn({ text: "looks good" }), req => {
    if (req.name === "browser_click") clicked = true;
    return { browser_focus: { focused: TOAST, opened: false }, browser_describe: { text: "APPLY NOW!", submits: true }, browser_fields: form, browser_snapshot: clicked ? page(afterText) : page(), browser_click: { clicked: "#form_submit_2_0" } }[req.name];
  });
  return { t, msg, g };
}

test("no thank-you page, but Toast's email is in Gmail: Muse says so and marks it applied", async () => {
  const at = new Date(Date.now() + 60_000).toISOString();
  const { t, msg, g } = await submitTurn({ afterText: "Apply", mail: [{ from: "Toast Talent <talent@toasttab.com>", subject: "Thank you for applying to Toast!", preview: "", date: at }] });
  assert.match(msg.text, /^Submitted: Toast emailed a confirmation \(“Thank you for applying to Toast!”\)\. I've marked it applied\./);
  assert.doesNotMatch(msg.text, /successfully submitted|check your email/i);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
  assert.match(g.queries[0], /"toast" OR "toasttab"/);
});

test("nothing yet: pending, then a later turn finds the email and says so", async () => {
  const mail = [];
  const { t, msg } = await submitTurn({ afterText: "Apply", mail });
  assert.match(msg.text, /^I clicked Submit on your Toast “Senior PM” application, but the page shows no confirmation and nothing from them is in your Gmail yet\. I'll keep checking Gmail/);
  assert.deepEqual([t.repo.data.goals[0].applications[0].status, t.repo.data.goals[0].applications[0].confirmation], ["drafted", "pending"]);
  mail.push({ from: "Toast <no-reply@toasttab.com>", subject: "Application received: Senior PM", preview: "", date: new Date(Date.now() + 60_000).toISOString() });
  const next = await t.turn({ text: "hi" });
  assert.match(next.text, /^Good news: Toast emailed a confirmation for your application \(“Application received: Senior PM”\), so I've marked it applied\./);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
});

test("the page shows the thank-you: submitted, marked applied, no Gmail needed", async () => {
  const { t, msg, g } = await submitTurn({ afterText: "Thank you for applying! We've received your application.", mail: [] });
  assert.match(msg.text, /^Submitted: the site confirmed it received your Toast “Senior PM” application\. I've marked it applied\./);
  assert.equal(t.repo.data.goals[0].applications[0].status, "applied");
  assert.equal(g.queries.length, 0);
});

test("a refused submit says why, from what the site answered", async () => {
  const { refusal } = await import("../server/agent/guardrails/submit.js");
  assert.equal(refusal({ invalid: [{ field: "What's your postal code?", message: "Please fill out this field." }] }), "What's your postal code?: Please fill out this field.");
  assert.equal(refusal({ submitEvent: true, turbo: { success: false, status: 422 }, errors: ["Resume can't be blank"] }), "the server answered 422 (“Resume can't be blank”)");
  assert.equal(refusal({ submitEvent: false, ended: "timeout", errors: [] }), "the form never submitted (the click didn't start a submission)");
  assert.equal(refusal({ submitEvent: true, turbo: { success: true, status: 200 }, errors: [] }), "");
  assert.equal(refusal({ clicked: "#s" }), "", "an older extension's plain click: no claim either way");
});

test("removing a false 'Gmail isn't connected' keeps bold list items, like a job shortlist's titles", async () => {
  const { withoutNotConnected } = await import("../server/agent/guardrails/claims.js");
  const list = "Top jobs:\n\n1. **[Senior PM at Engine](https://jobs/engine)**\n   - **Fit**: 86\n2. **Chainguard**\n   - **Fit**: 84";
  assert.equal(withoutNotConnected(list), list, "nothing to remove, nothing removed");
  assert.equal(withoutNotConnected(list + "\n\nGmail isn't connected, so I can't check for replies."), list);
  assert.equal(withoutNotConnected("1. **Check Gmail**: Gmail is not connected.\n2. **Apply**"), "2. **Apply**");
});
