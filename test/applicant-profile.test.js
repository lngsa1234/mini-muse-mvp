// The applicant profile (Settings → Application profile), and the answers that
// must never be worked out: work authorization and sponsorship. "I do not have
// a green card" used to fill in "authorized: Yes, sponsorship: No".
import { test } from "node:test";
import assert from "node:assert/strict";
import { applicantFacts, answerFor, workStatus } from "../server/agent/applicant/facts.js";
import { answersToSave, learnProfile } from "../server/agent/memory/saved-answers.js";
import { sameQuestion } from "../server/agent/forms/fields.js";
import { cleanProfile, contactFromResume } from "../public/js/features/jobs/profile.js";

const yn = [{ label: "Yes" }, { label: "No" }];
const AUTH = { label: "Are you legally authorized to work in the United States?", type: "select", options: yn };
const SPONSOR = { label: "Will you now or in the future require sponsorship?", type: "select", options: yn };
const legal = opts => { const f = applicantFacts(opts); return [answerFor(AUTH, f), answerFor(SPONSOR, f)]; };

test("a plain statement about the user answers the legal questions", () => {
  for (const s of ["I have a green card", "Has a green card", "User has a green card.", "I'm a US citizen", "I am a U.S. citizen.", "US citizen", "I am a lawful permanent resident", "I don't need sponsorship, I'm a US citizen", "I live in Detroit and I have a green card."])
    assert.deepEqual(legal({ said: [s] }), ["Yes", "No"], s);
  assert.deepEqual(legal({ resumes: ["Avery Quinn\nAustin, TX | U.S. Citizen | avery@quinnmail.net"] }), ["Yes", "No"]);
});

test("a denial, a pending case, someone else's status or a question is never a yes", () => {
  for (const s of ["I do not have a green card", "I don't have a green card", "My green card application is pending", "I'm waiting for my green card", "I applied for a green card", "My wife has a green card", "My husband is a US citizen", "I have a green card interview next month", "I hope to be a permanent resident soon", "My green card expired", "Do I need a green card for this job?", "I had a green card", "I'm not a US citizen", "How do I become a US citizen?", "I have no green card"])
    assert.deepEqual(legal({ said: [s] }), [null, null], s);
  assert.deepEqual(legal({ memory: ["Has a green card"], said: ["I do not have a green card"] }), [null, null], "statements that disagree: ask");
  assert.deepEqual(legal({ resumes: ["Avery Quinn\n- Built the green card renewal app for a US citizen services team"] }), [null, null], "a résumé bullet about work isn't the user's status");
  assert.deepEqual(legal({ said: ["I'm on an H-1B"] }), [null, "Yes"]);
  assert.equal(workStatus(["I'm authorized to work in the US"]).sponsorship, null, "a work permit doesn't rule out sponsorship");
});

test("the profile decides the legal answers over chat, résumé and memory; blank means ask", () => {
  assert.deepEqual(legal({ profile: { authorized: "yes", sponsorship: "yes" }, said: ["I have a green card"] }), ["Yes", "Yes"]);
  assert.deepEqual(legal({ profile: { authorized: "no" } }), ["No", null]);
  assert.deepEqual(legal({ profile: { email: "a@b.co" } }), [null, null]);
});

test("questions that only look like the usual ones aren't answered from the US yes/no", () => {
  const f = applicantFacts({ profile: { authorized: "yes", sponsorship: "no" } });
  const a = label => answerFor({ label, type: "select", options: yn }, f);
  assert.equal(a("Are you authorized to work in Canada?"), null);
  assert.equal(a("Are you able to work in the US without sponsorship?"), "Yes");
  assert.equal(a("Are you legally authorized to work in the United States without visa sponsorship?"), "Yes");
  assert.equal(a("What is your work authorization status?"), null);
  const needs = applicantFacts({ profile: { authorized: "yes", sponsorship: "yes" } });
  assert.equal(answerFor({ label: "Can you work without employer sponsorship?", options: yn }, needs), "No");
});

test("contact details and preferences come from the profile", () => {
  const f = applicantFacts({ resumes: ["Avery Quinn\nAustin, TX · old@mail.net"], profile: { full: "Avery J Quinn", email: "new@mail.net", city: "Detroit, MI", salary: "$200k", notice: "2 weeks", relocate: "no", onsite: "yes" } });
  const a = (label, more = {}) => answerFor({ label, type: "text", ...more }, f);
  assert.deepEqual([a("First Name"), a("Last Name"), a("Email"), a("Location (City)"), a("Country")], ["Avery", "Quinn", "new@mail.net", "Detroit, MI", "United States"]);
  assert.deepEqual([a("Desired salary"), a("Desired salary", { type: "number" }), a("Notice period"), a("Current salary")], ["$200k", "200000", "2 weeks", null]);
  assert.equal(a("Are you willing to relocate?", { options: yn }), "No");
  assert.equal(a("Can you work on-site in Detroit?", { options: yn }), "Yes");
  assert.equal(a("Can you work on-site in Foster City 5 days a week?", { options: yn }), null, "another city, not relocating: ask");
  assert.equal(a("What are your salary expectations?", { options: [{ label: "$100k-$150k" }, { label: "$200k-$250k" }] }), "$200k-$250k");
});

test("this chat's answer to the exact question beats the profile; the profile beats an old saved one", () => {
  const q = { label: "What is your desired salary range?", type: "text" };
  const memory = answersToSave(["What is your desired salary range? $150k"], []).map(fact => ({ fact }));
  assert.equal(answerFor(q, applicantFacts({ memory })), "$150k");
  assert.equal(answerFor(q, applicantFacts({ memory, profile: { salary: "$200k" } })), "$200k");
  assert.equal(answerFor(q, applicantFacts({ memory, profile: { salary: "$200k" }, said: ["What is your desired salary range? $220k"] })), "$220k");
});

test("short questions are saved and reused", () => {
  for (const q of ["Desired salary?", "Notice period?", "GPA?"]) {
    const memory = answersToSave([`${q} ANSWER`], []).map(fact => ({ fact }));
    assert.equal(answerFor({ label: q.replace("?", ""), type: "text" }, applicantFacts({ memory })), "ANSWER", q);
  }
  assert.equal(sameQuestion("Notice period?", "Pay period"), false);
});

test("answers given on an application fill only blank profile fields, only when clear", () => {
  const lines = ["Are you legally authorized to work in the United States? yes", "Will you require sponsorship? No", "Desired salary? $200k", "Are you authorized to work in Canada? no", "What is your current salary? $180k"];
  assert.deepEqual(learnProfile(lines, {}), { authorized: "yes", sponsorship: "no", salary: "$200k" });
  assert.deepEqual(learnProfile(lines, { authorized: "no", sponsorship: "yes", salary: "$1" }), {});
  assert.deepEqual(learnProfile(["Are you authorized to work in the US? depends on the start date"], {}), {});
});

test("the profile keeps known fields only, and a résumé pre-fills contact details only", () => {
  assert.deepEqual(cleanProfile({ full: "  A  B ", authorized: "maybe", sponsorship: "no", ssn: "x", city: "" }), { full: "A B", sponsorship: "no" });
  assert.deepEqual(contactFromResume("Avery Quinn\nAustin, TX 78701 · avery@quinnmail.net · (512) 555-0147 · US citizen"), { full: "Avery Quinn", email: "avery@quinnmail.net", phone: "(512) 555-0147", city: "Austin, TX", postal: "78701" });
});
