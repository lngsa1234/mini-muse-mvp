// Dec 16: three things Muse kept getting wrong on real applications.
// 1. Answers the résumé doesn't hold are saved once and never asked again.
// 2. Dropdown answers come from the form's own options (acknowledge, decline).
// 3. Gmail: wider searches, a longer confirmation window, one token refresh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applicantFacts, answerFor, answerFact, savedAnswers, answersToSave, expandAnswers } from "../server/agent/applicant.js";
import { broaden } from "../server/agent/tools/connectors.js";
import connectors from "../server/agent/tools/connectors.js";
import { confirmationQuery, mailWindow } from "../server/agent/confirm.js";
import * as google from "../server/google.js";
import { setup, U } from "../testkit/agent.js";

const RESUME = "Ling Wang\nBloomfield Hills, MI|(248) 946-9563|Lngsa.wang@gmail.com|LinkedIn|Github\n\nEXPERIENCE\n- PM";
const ONSITE = "This role requires working on-site in our Foster City, CA office 5 days a week. Can you work on-site regularly?";
const yn = [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }];

test("an answer saved from an earlier application fills the same question on the next one", () => {
  const memory = [{ fact: "User has a green card." }, { fact: answerFact("Can you work on-site regularly?", "Yes") }, { fact: answerFact("What is your desired salary range?", "$200k") }];
  const facts = applicantFacts({ resumes: [RESUME], memory });
  assert.equal(answerFor({ label: ONSITE, options: yn }, facts), "Yes");
  assert.equal(answerFor({ label: "What is your desired salary range?", options: [{ label: "$150k-$200k" }, { label: "$200k-$250k" }] }, facts), "$200k-$250k", "mapped to the form's own option");
  assert.equal(answerFor({ label: "Are you legally authorized to work in the country this job is located in?", options: yn }, facts), "Yes");
  // A corrected answer (saved later) wins.
  const fixed = applicantFacts({ resumes: [RESUME], memory: [...memory, { fact: answerFact("Can you work on-site regularly?", "No") }] });
  assert.equal(answerFor({ label: ONSITE, options: yn }, fixed), "No");
});

test("dropdowns whose only choice is to acknowledge get it; self-ID gets the decline option", () => {
  const facts = applicantFacts({ resumes: [RESUME] });
  assert.equal(answerFor({ label: "Please review the following:", options: [{ label: "I have read and acknowledge the Candidate Privacy Notice" }] }, facts), "I have read and acknowledge the Candidate Privacy Notice");
  assert.equal(answerFor({ label: "Veteran Status", options: [{ label: "I am a veteran" }, { label: "I don't wish to answer" }] }, facts), "I don't wish to answer");
  assert.equal(answerFor({ label: "Which team interests you?", options: [{ label: "Platform" }, { label: "Growth" }] }, facts), null, "a real choice stays the user's");
});

test("numbered answers to Muse's questions become memory facts, once", () => {
  const asked = "I need two answers:\n1. **Can you work on-site in Foster City 5 days a week?** (Yes/No)\n2. What is your desired salary range?";
  const lines = expandAnswers("1. yes 2. $200k-$250k", asked);
  const facts = answersToSave(lines, []);
  assert.deepEqual(facts, [answerFact("Can you work on-site in Foster City 5 days a week?", "yes"), answerFact("What is your desired salary range?", "$200k-$250k")]);
  assert.deepEqual(answersToSave(lines, facts.map(fact => ({ fact }))), [], "already saved");
  assert.deepEqual(savedAnswers(facts.map(fact => ({ fact }))).map(a => a.a), ["$200k-$250k", "yes"]);
  assert.deepEqual(answersToSave(["Can you work on-site? [Your answer]"], []), [], "placeholders aren't answers");
});

test("a turn answering numbered questions saves the answers to memory in code", async () => {
  const t = setup({ script: [{ text: "Thanks, noted." }] });
  await t.store.saveMessage(U, { id: "m1", role: "user", text: "fill in the Conviva application", t: 1 });
  await t.store.saveMessage(U, { id: "m2", role: "assistant", text: "Two questions the form asks:\n1. Can you work on-site regularly in Foster City? (Yes/No)\n2. How did you hear about this role?", t: 2 });
  await t.turn({ text: "1. yes 2. LinkedIn" });
  const memory = (await t.store.getState(U)).memory || [];
  assert.deepEqual(memory.map(m => m.fact), [answerFact("Can you work on-site regularly in Foster City?", "yes"), answerFact("How did you hear about this role?", "LinkedIn")]);
});

test("a Gmail search that finds nothing is retried with its distinctive words", async () => {
  assert.equal(broaden("Conviva application confirmation"), "newer_than:30d Conviva");
  assert.equal(broaden("Toast Careers verify login"), "newer_than:30d (Toast OR Careers OR verify OR login)");
  assert.equal(broaden('newer_than:2d ("toast" OR "toasttab")'), "", "already an OR query");
  assert.equal(broaden("conviva"), "");
  const queries = [];
  const ctx = { services: { google: async (_a, { query }) => { queries.push(query); return { messages: query.startsWith("newer_than") ? [{ id: "1", subject: "Thank you for applying to Conviva" }] : [] }; } } };
  const out = await connectors.tools.find(t => t.name === "mail_search").run({ query: "Conviva application confirmation" }, ctx, { act() {} });
  assert.deepEqual(queries, ["Conviva application confirmation", "newer_than:30d Conviva"]);
  assert.equal(out[0].subject, "Thank you for applying to Conviva");
});

test("the confirmation search covers the time since submitting, or two weeks", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.equal(mailWindow({ submitted_at: "2026-12-10T12:00:00Z" }, now), "newer_than:7d");
  assert.equal(mailWindow({ submitted_at: "2026-12-16T10:00:00Z" }, now), "newer_than:2d");
  assert.equal(mailWindow({}, now), "newer_than:14d");
  assert.match(confirmationQuery({ company: "Conviva", url: "https://job-boards.greenhouse.io/conviva/jobs/1" }), /^newer_than:14d \("conviva"\)$/);
});

test("Gmail calls share one token refresh, and a transient error is retried", async () => {
  const env = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), APP_URL: "http://localhost:3000" };
  const real = globalThis.fetch;
  let refreshes = 0, lists = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (u.includes("oauth2.googleapis.com/token")) {
      // The first token expires within the minute (so it's refreshed); refreshed ones last an hour.
      if (String(init.body).includes("refresh_token=")) { refreshes++; return reply(200, { access_token: "at" + refreshes, expires_in: 3600 }); }
      return reply(200, { access_token: "at0", refresh_token: "rt", expires_in: 30 });
    }
    if (u.includes("/messages?")) { lists++; return lists === 1 ? reply(400, { error: { message: "Bad Request" } }) : reply(200, { messages: [] }); }
    return reply(404, {});
  };
  try {
    google._resetTokenCache();
    const state = "s1";
    const cb = await google.handleGoogleCallback({ query: { code: "c", state }, headers: { cookie: `muse_google_state=${state}` } }, env);
    const cookie = cb.cookies.find(c => c.startsWith("muse_google_tokens=")).split(";")[0];
    const req = { headers: { cookie } };
    const [a, b] = await Promise.all([google.googleMailSearch(req, { query: "toast" }, env), google.googleMailSearch(req, { query: "conviva" }, env)]);
    assert.deepEqual([a.status, b.status], [200, 200], "the 400 was retried");
    assert.equal(refreshes, 1, "one refresh for both calls");
  } finally { globalThis.fetch = real; google._resetTokenCache(); }
});
