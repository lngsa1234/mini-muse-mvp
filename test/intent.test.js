import { test } from "node:test";
import assert from "node:assert/strict";
import { isEmailRequest } from "../public/js/agent/intent.js";
import { SAFETY_RULES } from "../public/js/agent/policy.js";

test("email requests are recognised so forced web research is skipped", () => {
  for (const msg of [
    "send an email to jane@example.com",
    "Go ahead and email the recruiter",
    "please e-mail my manager the update",
    "continue — send it via Gmail",
    "Can you mail this to Sam?"
  ]) assert.ok(isEmailRequest(msg), msg);
});

test("non-email goal continuations still allow web research", () => {
  for (const msg of ["go ahead", "move my goal forward", "continue with the next step", "find open positions"])
    assert.equal(isEmailRequest(msg), false, msg);
});

test("prompt routes email to Gmail, never web_search", () => {
  assert.ok(SAFETY_RULES.some(rule => /mail_send/.test(rule) && /web_search/.test(rule)));
  assert.ok(!SAFETY_RULES.some(rule => /cannot browse the web/i.test(rule)), "rule contradicts the web tools");
});

test("intent: short go-aheads, apply offers, and single posting links", async () => {
  const { isAffirmation, offersToApply, applicationLink } = await import("../public/js/agent/intent.js");
  for (const t of ["yes", "yes please", "Yes, please!", "ok", "sure", "go ahead"]) assert.ok(isAffirmation(t), t);
  for (const t of ["yes but search Rivian first", "no", "what about remote jobs?"]) assert.ok(!isAffirmation(t), t);
  assert.ok(offersToApply("Would you like me to apply to the Acme role?"));
  assert.ok(!offersToApply("Would you like to start with the first step and identify job boards?"));
  // Search and listing pages, and general job sites, are never an application.
  assert.equal(applicationLink("[View Job](https://www.zippia.com/business-finance-analyst-jobs/jobs)"), null);
  assert.equal(applicationLink("https://www.builtinla.com/jobs/remote/data-analytics/search/business-analyst"), null);
  assert.equal(applicationLink("https://www.linkedin.com/jobs/view/123"), null);
  assert.equal(applicationLink("Apply here: https://boards.greenhouse.io/acme/jobs/123."), "https://boards.greenhouse.io/acme/jobs/123");
  // Two different postings: ambiguous, so no automatic open.
  assert.equal(applicationLink("https://jobs.lever.co/a/1 and https://jobs.lever.co/b/2"), null);
});

test("intent: a question about an application already sent is not a request to apply", async () => {
  const { asksApplicationStatus } = await import("../public/js/agent/intent.js");
  for (const t of [
    "Check whether my application went through",
    "Did my Acme application go through?",
    "What's the status of my application?",
    "Have I heard back on the Acme application?",
    "Any reply on the application I submitted?",
    "Was my application received?"
  ]) assert.ok(asksApplicationStatus(t), t);
  for (const t of [
    "Apply to the Acme role",
    "Fill in the application for me",
    "Submit my Acme application",
    "Tailor my résumé for Acme and fill in the application",
    "Check the form and submit it",
    "yes please"
  ]) assert.ok(!asksApplicationStatus(t), t);
});

test("picking a job to apply to tailors first; only handing over the form opens Chrome", async () => {
  const { makeIntents } = await import("../server/agent/orchestrator/turn.js");
  const after = text => makeIntents([{ role: "assistant", text }]);
  const shortlist = after("Here are 3 good fits. Which ones should I apply to?");
  assert.equal(shortlist.wantsToApply("yes"), false);
  assert.equal(shortlist.wantsToApply("Let's apply to ParallelPartners"), false);
  assert.equal(after("I'll draft a tailored résumé for this application.").wantsToApply("yes"), false);
  assert.equal(after("").wantsToApply("tailor my résumé for the ParallelPartners application"), false);
  assert.equal(after("").wantsToApply("apply for this job for me"), true);
  assert.equal(after("").wantsToApply("Tailor my résumé for Acme and fill in the application"), true);
  assert.equal(after("").wantsToApply("fill in the application form"), true);
  assert.equal(after("Your résumé is saved. Want me to fill in the application in Chrome?").wantsToApply("yes"), true);
  assert.equal(after("Would you like me to apply to the Acme role?").wantsToApply("yes"), true);
});
