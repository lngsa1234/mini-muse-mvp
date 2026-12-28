// Applying step by step (server/agent/workflows/apply/apply.js): check the posting, tailor the
// résumé, then the form; each step is saved, so the next message carries on
// from it. And what must not change: which path "2" and "apply to 2" take.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U, tailorsResume, waitForCard } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { makeIntents } from "../server/agent/intent/route.js";
import { waitingAnswer } from "../server/agent/intent/replies.js";
import { tailoredDoc, pickResume } from "../server/agent/applicant/resume.js";
import { proposeNext, nextJobs, alreadyDecided } from "../server/agent/workflows/find-jobs/shortlist.js";
import { findJobs } from "../server/agent/workflows/find-jobs/find-jobs.js";
import { LlmError, errorCode } from "../server/agent/model/llm.js";
import { fakeChrome } from "../evals/engine/run-full-app.mjs";
import { applyLabel, normApplication, nextStatus, upsertApplication } from "../public/js/features/goals/model.js";

const CV = "Avery Quinn\nAustin, TX · avery@quinnmail.net · (512) 555-0147\n\nEXPERIENCE\nSenior Product Manager, Acme Robotics, 2019 - 2025\n- Led AI agent products end to end.\n\nEDUCATION\nMS Computer Science";
const URL_ = "https://job-boards.greenhouse.io/gomotive/jobs/222";
const posting = (more = {}) => async () => ({ status: 200, json: { closed: false, text: "Own the roadmap for connected products. ".repeat(12), facts: {}, ...more } });
const job = (more = {}) => ({ company: "Motive", role: "Senior PM, AI", status: "saved", fit: 80, url: URL_, ...more });
const goal = apps => ({ id: "g1", goal: "Land 3 interviews in 30 days", t: 1, steps: [], applications: apps });
const yn = [{ value: "", label: "Select…" }, { value: "1", label: "Yes" }, { value: "0", label: "No" }];
const F = (selector, label, more = {}) => ({ selector, label, type: "text", required: true, value: "", ...more });
const FORM = (...extra) => ({ title: "Job Application for Senior PM, AI at Motive", url: URL_, fields: [F("#first", "First Name"), F("#last", "Last Name"), F("#email", "Email"), F("#resume", "Resume/CV", { type: "file", attached: "" }), ...extra] });
const PAGE = { title: "Job Application for Senior PM, AI at Motive", url: URL_, text: "Apply for this job", buttons: [{ selector: "#go", text: "Submit application", submits: true }] };

// A turn (or several) with a fake Chrome tab that keeps what's typed into it.
function world({ form = FORM(), apps = [job()], docs = [{ id: "d1", title: "Avery Quinn résumé", text: CV, t: 1 }], services = {}, script = [], state } = {}) {
  const t = setup({ repoSeed: { goals: apps ? [goal(apps)] : [], docs }, services: { jobPosting: posting(), ...services }, script });
  t.llm.json = tailorsResume;
  const chrome = fakeChrome({ form, page: PAGE });
  const names = []; let seen = 0;
  const say = async text => {
    if (state) await t.store.patchState(U, state);
    let done = false, out, err;
    t.turn({ text }).then(m => { done = true; out = m; }, e => { done = true; err = e; });
    while (!done) {
      const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
      for (; seen < reqs.length; seen++) {
        names.push(reqs[seen].name);
        let r; try { r = { result: chrome.answer(reqs[seen]) }; } catch (e) { r = { error: e.message }; }
        await answerWait(t.store, U, reqs[seen].waitId, r);
      }
      const card = t.events.filter(e => e[0] === "msg").map(e => e[1]?.acts?.find(a => a.approval === "pending")).find(Boolean);
      if (card && world.approve != null) await answerWait(t.store, U, card.id, { answer: world.approve });
      await new Promise(r => setTimeout(r, 3));
    }
    if (err) throw err;
    return out;
  };
  return { t, say, names, chrome, app: (company = "Motive") => t.repo.data.goals[0].applications.find(a => a.company === company) };
}

test("tailor first, then the form: the tailored résumé is written before Chrome is touched and is the one attached", async () => {
  const w = world({ form: FORM(F("#sal", "Desired salary")), script: [{ text: "I filled the form." }] });
  let docsWhenChromeOpened = null;
  const answer = w.chrome.answer; w.chrome.answer = r => { docsWhenChromeOpened ??= w.t.repo.data.docs.length; return answer(r); };
  const msg = await w.say("apply to Motive");
  assert.equal(docsWhenChromeOpened, 2, "the tailored résumé was already in the Library");
  assert.match(w.chrome.state.form.fields.find(f => f.selector === "#resume").attached, /Motive.*\.pdf$/);
  assert.equal(w.app().status, "drafted");
  assert.deepEqual([w.app().apply.step, w.app().apply.waiting], ["needs_answers", ["Desired salary"]]);
  assert.deepEqual([msg.applyingTo.progress.step, msg.applyingTo.progress.waiting], ["needs_answers", ["Desired salary"]]);
  assert.match(msg.text, /1\. Desired salary\?/);
  assert.equal(applyLabel(w.app()), "Needs your answer: Desired salary");
});

test("'around 200k, and can you continue' answers the one open question and carries on, without starting over", async () => {
  world.approve = false;
  const w = world({ form: FORM(F("#sal", "Desired salary")), script: [{ text: "I filled the form." }, { text: "Your salary is in. It's ready to submit." }] });
  await w.say("apply to Motive");
  const docs = w.t.repo.data.docs.length;
  await w.say("around 200k, and can you continue");
  world.approve = null;
  assert.equal(w.chrome.state.form.fields.find(f => f.selector === "#sal").value, "around 200k");
  assert.equal(w.app().apply.step, "ready");
  assert.equal(w.t.repo.data.docs.length, docs, "not tailored again");
  const state = await w.t.store.getState(U);
  assert.equal(state.applicant.salary, "around 200k", "and the profile has it for next time");
  assert.equal(w.chrome.state.submitted, false);
});

test("a closed posting stops before the résumé and Chrome, and says why", async () => {
  const w = world({ services: { jobPosting: async () => ({ status: 200, json: { closed: true, text: "", facts: { closed: true } } }) } });
  const msg = await w.say("apply to Motive");
  assert.match(msg.text, /Motive.*posting is closed, so I didn't apply/);
  assert.deepEqual(w.names, []);
  assert.equal(w.t.repo.data.docs.length, 1);
  assert.deepEqual([w.app().apply.step, w.app().apply.reason, w.app().status], ["blocked", "the posting is closed", "saved"]);
  assert.deepEqual(nextJobs(w.t.repo.data.goals), [], "and it isn't proposed next");
});

test("tailoring failed: Muse asks, never attaches the original silently; 'use my original résumé' then does", async () => {
  const w = world({ script: [{ text: "Filled and ready." }] });
  w.t.llm.json = async () => ({});
  const msg = await w.say("apply to Motive");
  assert.match(msg.text, /couldn't tailor your résumé for Motive.*“use my original résumé”/);
  assert.ok(!w.names.includes("browser_upload"));
  assert.equal(w.app().apply.step, "blocked");
  world.approve = false;
  await w.say("use my original résumé");
  world.approve = null;
  assert.match(w.chrome.state.form.fields.find(f => f.selector === "#resume").attached, /^Avery Quinn Resume.*\.pdf$/);
  assert.equal(w.app().apply.original, true);
  assert.equal(w.t.repo.data.docs.length, 1);
});

test("out of OpenAI credits: the reply says so instead of a bare failure", async () => {
  assert.equal(errorCode(429, "You have no credits remaining. Add credits to continue"), "no_credits");
  assert.equal(errorCode(429, "Rate limit reached for gpt-4o"), "rate_limited");
  const w = world();
  w.t.llm.json = async () => { throw new LlmError("You have no credits remaining.", "no_credits", 429); };
  const msg = await w.say("apply to Motive");
  assert.match(msg.text, /couldn't tailor your résumé for Motive.*out of credits/);
  assert.deepEqual(w.names, []);
});

test("a link that isn't on the tracker gets a tailored résumé too, and is tracked", async () => {
  const w = world({ apps: [], script: [{ text: "Filled." }] });
  world.approve = false;
  await w.say(`fill in the application for me: ${URL_}`);
  world.approve = null;
  assert.ok(w.t.repo.data.docs.some(d => d.title === "Résumé — Motive · Senior PM, AI"), w.t.repo.data.docs.map(d => d.title).join(" | "));
  assert.match(w.chrome.state.form.fields.find(f => f.selector === "#resume").attached, /Motive/);
  assert.equal(w.app().apply.step, "ready");
});

test("the Submit card names the résumé it will send; a confirmed submit ends the steps", async () => {
  const w = world({ script: [{ text: "It's ready to submit." }] });
  const running = w.say("apply to Motive");
  const card = await waitForCard(w.t.events);
  assert.ok(card.card.rows.some(([k, v]) => /resume/i.test(k) && /Motive.*\.pdf \(attached\)/.test(v)), JSON.stringify(card.card.rows));
  await answerWait(w.t.store, U, card.id, { answer: true });
  const msg = await running;
  assert.match(msg.text, /^Submitted: the site confirmed/);
  assert.deepEqual([w.app().status, w.app().apply.step], ["applied", "confirmed"]);
  assert.equal(applyLabel(w.app()), "");
});

test("the profile fills the form; blank work authorization is asked, never guessed", async () => {
  const legal = [F("#auth", "Are you legally authorized to work in the United States?", { type: "select", options: yn }), F("#spon", "Will you now or in the future require sponsorship?", { type: "select", options: yn })];
  const a = world({ form: FORM(...legal), state: { memory: [{ id: "m", fact: "My green card application is pending" }] }, script: [{ text: "Filled." }] });
  const asked = await a.say("apply to Motive");
  assert.match(asked.text, /1\. Are you legally authorized.*\n2\. Will you now or in the future require sponsorship\?/);
  assert.deepEqual(a.chrome.state.form.fields.slice(-2).map(f => f.value), ["", ""]);
  world.approve = false;
  const b = world({ form: FORM(...legal), state: { applicant: { full: "Avery J. Quinn", email: "me@new.net", authorized: "yes", sponsorship: "yes" } }, script: [{ text: "Filled." }] });
  await b.say("apply to Motive");
  world.approve = null;
  assert.deepEqual(b.chrome.state.form.fields.filter(f => f.type !== "file").map(f => f.value), ["Avery", "Quinn", "me@new.net", "1", "1"]);
});

test("a plain reply is taken as the answer only when it fits the one open question", () => {
  const prev = (q, waiting = [q]) => ({ text: `To finish, I need:\n1. ${q}?`, applyingTo: { progress: { step: "needs_answers", waiting } } });
  assert.equal(waitingAnswer("around 200k, and can you continue", prev("Desired salary")), "Desired salary? around 200k");
  assert.equal(waitingAnswer("yes", prev("Are you willing to relocate")), "Are you willing to relocate? yes");
  assert.equal(waitingAnswer("two weeks", prev("Notice period")), "Notice period? two weeks");
  for (const m of ["thanks, looks great", "what's typical for this role?", "find me 3 other jobs", "continue", "1. $200k", "2 jobs at Motive please apply"]) assert.equal(waitingAnswer(m, prev("Desired salary")), "", m);
  assert.equal(waitingAnswer("200k", prev("Desired salary", ["Desired salary", "Notice period"])), "", "two open questions: numbered answers");
});

test("unchanged: which path a number or a company name takes after each list", () => {
  const apps = [job({ company: "Engine", role: "Senior PM", url: "https://job-boards.greenhouse.io/engine/jobs/111" }), job(), job({ company: "Via", role: "Lead PM", url: "https://job-boards.greenhouse.io/via/jobs/333" })];
  const shortlist = "Here are the best fits:\n" + apps.map((a, i) => `${i + 1}. [${a.role} at ${a.company}](${a.url}): strong fit`).join("\n") + "\n\nWhich ones should I apply to? Reply with the numbers.";
  const rows = [
    [shortlist, "2", false], [shortlist, "apply to 2", true], [shortlist, "apply to #2", true], [shortlist, "1 and 3", false], [shortlist, "apply to 1 and 3", true], [shortlist, "apply to Motive", true],
    [proposeNext(apps), "2", true], [proposeNext(apps), "apply to 2", false], [proposeNext(apps), "apply to #2", false], [proposeNext(apps), "1 and 3", false], [proposeNext(apps), "apply to 1 and 3", false], [proposeNext(apps), "apply to Motive", true]];
  for (const [list, say, byCode] of rows) assert.equal(!!makeIntents([{ role: "assistant", text: list }], [goal(apps)]).wantsToApply(say), byCode, `${list.slice(0, 7)} | ${say}`);
  assert.equal(makeIntents([{ role: "assistant", text: shortlist }], [goal(apps)]).applicationToOpen("apply to 2"), URL_);
});

test("two openings at one company each get their own résumé", () => {
  const docs = [{ id: "a", title: "Résumé — Motive · Senior PM, AI", text: CV, t: 2 }, { id: "o", title: "Avery Quinn résumé", text: CV, t: 1 }];
  assert.equal(tailoredDoc(docs, { company: "Motive", role: "Senior PM, AI" }).id, "a");
  assert.equal(tailoredDoc(docs, { company: "Motive", role: "Director of Payments" }), null);
  assert.equal(pickResume(docs, { company: "Motive", role: "Director of Payments" }).id, "o");
});

test("find_jobs leaves out jobs already applied to or not wanted", async () => {
  const goals = [goal([job({ status: "applied" }), job({ company: "Via", role: "Lead Product Manager", status: "skipped", url: "https://x.example/9" })])];
  const jobs = [{ company: "gomotive", title: "Senior PM, AI", url: URL_ + "?gh_src=x" }, { company: "via", title: "Lead Product Manager", url: "https://job-boards.greenhouse.io/via/jobs/9" }, { company: "engine", title: "Senior Product Manager, Applied AI", url: "https://job-boards.greenhouse.io/engine/jobs/1" }];
  const scored = [];
  const out = await findJobs({ themes: [{ titles: ["Senior Product Manager"], domains: ["applied AI"] }], location: "remote" }, { decided: alreadyDecided(goals), search: async () => ({ jobs }), score: async p => { scored.push(p.company); return { overall: 90, verdict: "strong", dealbreakers: [], facts: {} }; }, now: Date.now() });
  assert.deepEqual([...new Set(scored)], ["engine"]);
  assert.ok(out.searched.skipped_already_decided >= 2);
});

test("not interested: only on the user's word, and Muse doesn't bring it back", async () => {
  const goals = (await import("../server/agent/tools/goals.js")).default, run = goals.tools.find(t => t.name === "track_application").run;
  const world2 = (text, status = "saved") => { const t = setup({ repoSeed: { goals: [goal([job({ status })])] } }); return { t, ctx: { userText: text, goals: () => t.repo.listGoals(), repo: t.repo, changed() {}, now: () => new Date() } }; };
  const h = { turnActions: () => [], act() {} }, ask = (ctx, status) => run({ goal_id: "g1", company: "Motive", role: "Senior PM, AI", status }, ctx, h);
  const a = world2("I'm not interested in Motive"); await ask(a.ctx, "skipped");
  assert.equal(a.t.repo.data.goals[0].applications[0].status, "skipped");
  await assert.rejects(ask(world2("find more jobs").ctx, "skipped"), /Only mark/);
  await assert.rejects(ask(world2("find more jobs", "skipped").ctx, "saved"), /isn't interested/);
  assert.deepEqual([nextStatus("rejected"), nextStatus("skipped")], ["saved", "saved"]);
});

test("a status change keeps the saved step, and unknown steps are dropped", () => {
  const [a] = upsertApplication([normApplication(job({ apply: { step: "ready", t: 5 } }))], normApplication({ company: "Motive", role: "Senior PM, AI", status: "drafted" }));
  assert.deepEqual([a.status, a.apply.step], ["drafted", "ready"]);
  assert.equal(normApplication(job({ apply: { step: "hacked" } })).apply, undefined);
});
