// Dec 23, 4:11-4:17pm: asked for Samsara (typed "samara"), Muse carried on with
// Tekmetric and its application was sent; every correction was misread too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U } from "../testkit/agent.js";
import { makeIntents } from "../server/agent/intent/route.js";
import { edits, fixNames, knownCompanies, unknownCompany, withoutRejected } from "../server/agent/intent/company-names.js";
import { submitHeading } from "../server/agent/guardrails/submit.js";
import { asksApplicationStatus } from "../public/js/agent/intent.js";

const SAMSARA = "https://job-boards.greenhouse.io/samsara/jobs/8439071", TEK = "https://job-boards.greenhouse.io/tekmetric/jobs/6281265004";
const LIST = `1. **[Sr Product Manager - Connected Devices at Motive](https://job-boards.greenhouse.io/gomotive/jobs/8953002002)**\n2. **[Senior Product Manager, AI at Tekmetric](${TEK})**\n3. **[Applied Product Manager, AI Agents - Remote - DC; Remote - NYC at Samsara](${SAMSARA})**`;
const SENT = { company: "Tekmetric", role: "Senior Product Manager, AI", url: TEK, goal_id: "jobs", submitted_at: "2026-12-23T21:13:33.977Z", progress: { step: "confirmed" } };
const JOBS = [{ company: "Tekmetric", role: SENT.role, url: TEK, status: "applied", submitted_at: SENT.submitted_at }, { company: "Motive", role: "Senior Product Manager - Connected Devices", status: "applied" }];
const chat = (...more) => [{ role: "assistant", text: LIST }, ...more];
const world = async (messages, { google, jobs = JOBS } = {}) => {
  const t = setup({ script: [{ text: "MODEL" }], google });
  for (const [i, m] of messages.entries()) await t.store.saveMessage(U, { id: "x" + i, acts: [], t: i + 1, ...m });
  await t.store.patchState(U, { jobs });
  return t;
};

test("misspelled companies are read right; ordinary words and links aren't touched", () => {
  const known = ["Samsara", "Tekmetric", "Motive"];
  assert.equal(edits("tekmetirc", "tekmetric"), 1);
  assert.equal(fixNames("please submit application to samara", known), "please submit application to Samsara");
  assert.equal(fixNames("samara not tekmetirc.", known), "Samsara not Tekmetric.");
  for (const s of ["my motivation is money", "see https://samara.com/x", "a@samara.io", "same area", "notice period"]) assert.equal(fixNames(s, known), s);
  assert.deepEqual(knownCompanies(chat(), []), ["Motive", "Tekmetric", "Samsara"]);
});

test("the company after “to” wins, and one that's ruled out never does", () => {
  const goals = [{ id: "jobs", goal: "Job applications", log: true, steps: [], applications: JOBS }];
  const it = makeIntents(chat({ role: "assistant", text: "Submitted: Tekmetric.", applyingTo: SENT }), goals);
  for (const s of ["please submit application to Samsara", "I just submitted to Samsara not Tekmetric", "I am talking about Samsara. Why are you mentioning about Motive. Can you check if you submit the application to Samsara", "Please submit application to Samsara in your recommendation list 3"]) {
    const job = it.trackedJob(s, goals);
    assert.equal(job?.company, "Samsara", s); assert.equal(job.url, SAMSARA);
  }
  assert.equal(it.wantsToApply("Please submit application to Samsara in your recommendation list 3"), true);
  assert.equal(withoutRejected("to Samsara not Tekmetric", ["Samsara", "Tekmetric"]).trim(), "to Samsara not");
});

test("asked for one company, a later “please submit” is for that one, not the application before it", () => {
  const msgs = chat({ role: "assistant", text: "I filled in the Tekmetric application.", applyingTo: { ...SENT, submitted_at: undefined, progress: { step: "ready" } } }, { role: "user", text: "please submit application to Samsara" }, { role: "assistant", text: "I need one more answer." });
  assert.equal(makeIntents(msgs, []).trackedJob("i filled all required fields. Please submit", [])?.company, "Samsara");
});

test("a company Muse doesn't know: it asks, and opens nothing", async () => {
  assert.equal(unknownCompany("please submit application to Foobar", ["Tekmetric"]), "Foobar");
  for (const s of ["apply to it", "apply to the first one", "apply to 2", "apply to Tekmetric", "apply to senior PM roles", "apply to https://x.example/1"]) assert.equal(unknownCompany(s, ["Tekmetric"]), "", s);
  const t = await world(chat({ role: "assistant", text: "I filled in the Tekmetric application.", applyingTo: { ...SENT, submitted_at: undefined } }));
  const msg = await t.turn({ text: "please submit application to Foobar" });
  assert.match(msg.text, /don't have a posting for “Foobar”.*haven't opened or submitted anything/);
  assert.equal(t.events.some(e => e[0] === "client_tool"), false);
});

test("“I just submitted to samara not tekmetirc”: Muse owns it and marks nothing", async () => {
  const t = await world(chat({ role: "assistant", text: "Submitted.", applyingTo: SENT }));
  const msg = await t.turn({ text: "i believe you messed up. I just submitted to samara not tekmetirc" });
  assert.match(msg.text, /the application I sent was Tekmetric.*not Samsara.*haven't submitted anything to Samsara/s);
  assert.equal(msg.applyingTo.company, "Samsara");
  assert.equal((await t.store.getState(U)).jobs.length, 2);
  // What was typed is what's kept.
  assert.ok((await t.store.listChat(U)).some(m => /samara not tekmetirc/.test(m.text)));
});

test("“can you check if you submit the application to Samara”: a straight no, about Samsara", async () => {
  assert.equal(asksApplicationStatus("Can you check if you submit the application to Samsara"), true);
  const t = await world(chat({ role: "assistant", text: "Submitted.", applyingTo: SENT }), { google: async () => ({ messages: [] }) });
  const msg = await t.turn({ text: "I am talking about samara. Why are you mentioning about Motive. Can you check if you submit the application to Samara" });
  assert.match(msg.text, /^No: I haven't submitted an application to Samsara/);
  assert.doesNotMatch(msg.text, /Motive|Tekmetric/);
});

test("after reconnecting Gmail, “try agin” repeats the same check", async () => {
  const t = await world(chat({ role: "assistant", text: "I can't check Gmail right now: your Google connection has expired.", applyingTo: SENT }, { role: "user", text: "why?" }, { role: "assistant", text: "Reconnect it in Settings." }),
    { google: async () => ({ messages: [{ id: "1", from: "no-reply@us.greenhouse-mail.io", subject: "Thank you for applying to Tekmetric", preview: "Thanks for applying to Tekmetric!", date: "2026-12-23T21:14:05Z" }] }) });
  const msg = await t.turn({ text: "i just connect to the gmail. please try agin" });
  assert.match(msg.text, /^Yes: Tekmetric confirmed it/);
});

test("the Submit card says which company it's for", () => {
  assert.equal(submitHeading({ title: "Job Application for Senior Product Manager, AI at Tekmetric", url: TEK }, { company: "Samsara" }), "Submit your application to Tekmetric?");
  assert.equal(submitHeading({ title: "Applied PM", url: "https://www.samsara.com/company/careers/roles/1" }, { company: "Samsara" }), "Submit your application to Samsara?");
  assert.equal(submitHeading({ title: "Apply", url: "https://jobs.example/apply" }, null), "Ready to submit this application?");
});

test("“please submit application to samara” right after Tekmetric: only Samsara's posting is opened", async () => {
  const { answerWait } = await import("../server/agent/orchestrator/waits.js");
  const { runTurn } = await import("../server/agent/orchestrator/turn.js");
  const { tailorsResume } = await import("../testkit/agent.js");
  const t = setup({ repoSeed: { docs: [{ id: "cv", title: "Avery Quinn résumé", text: "Avery Quinn\navery@quinnmail.net | (512) 555-0147\n\nEXPERIENCE\nAcme — Senior Product Manager | 2021 - Present\n- Launched an LLM evaluation product used by 40 teams.\n\nEDUCATION\nUniversity of Texas, M.S. Computer Science, 2012", t: 1 }] },
    llm: { async chat() { return { text: "MODEL", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "MODEL" } }; }, json: tailorsResume },
    services: { jobPosting: async () => ({ status: 200, json: { closed: false, title: "Applied PM", text: "Own the roadmap for connected products. ".repeat(20), facts: {} } }) } });
  for (const [i, m] of chat({ role: "assistant", text: "Submitted.", applyingTo: SENT }).entries()) await t.store.saveMessage(U, { id: "x" + i, acts: [], t: i + 1, ...m });
  await t.store.patchState(U, { jobs: JOBS });
  const asked = [], cards = [];
  const emit = (n, d) => {
    for (const a of d?.acts || []) if (a.approval === "pending" && !cards.some(c => c.id === a.id)) { cards.push(a); setTimeout(() => answerWait(t.store, U, a.id, { answer: false }), 30); }
    if (n !== "client_tool") return; asked.push(d);
    const url = "https://www.samsara.com/company/careers/roles/8439071", title = "Applied Product Manager, AI Agents | Samsara";
    const result = { browser_focus: { focused: url, opened: true }, browser_open: { opened: url }, browser_snapshot: { title, url, text: "Samsara. Apply for this job", buttons: [{ text: "Submit application", selector: "#go", submits: true }] },
      browser_fields: { title, url, page: {}, fields: [{ label: "First Name", required: true, selector: "#f", type: "text", value: "Avery" }, { label: "Email", required: true, selector: "#e", type: "text", value: "avery@quinnmail.net" }] }, browser_describe: { text: "Submit application", submits: true, opensApplication: false } }[d.name] || {};
    setTimeout(() => answerWait(t.store, U, d.waitId, { result }), 20);
  };
  const msg = await runTurn({ userId: U, input: { tz: "America/Detroit", text: "please submit application to samara" }, deps: t.deps, emit });
  const went = asked.filter(a => /open|focus/.test(a.name)).map(a => a.input.url);
  assert.ok(went.length && went.every(u => /samsara/.test(u)), JSON.stringify(went));
  assert.equal(msg.applyingTo.company, "Samsara");
  assert.deepEqual(cards.map(c => c.card.heading), ["Submit your application to Samsara?"]);
});
