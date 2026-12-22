/*
 * An eval case's pass rule, applied to Muse's reply ({ text, calls: [{ name, input }] }).
 * Kept apart from the runner so tests can check the rules with scripted replies.
 */
// Models often write look-alike characters: a non-breaking hyphen (U+2011) or minus
// sign (U+2212) in "2026-12-10T14:00:00-08:00", a narrow no-break space in "2:00 PM",
// curly apostrophes in "I've". They read the same but fail a plain includes(), so
// the reply and every phrase are folded to plain ASCII forms before comparing.
export function normalizeText(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[‐-―−﹘﹣－]/g, "-")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[​-‍⁠﻿­]/g, "")
    .replace(/[\s  ]+/g, " ")
    .toLowerCase();
}

// Every ISO 8601 timestamp with a UTC offset ("…T14:00:00-08:00", "…T22:00:00Z") in the
// text, as epoch milliseconds. Times with no offset are skipped: they name no instant.
const ISO_WITH_OFFSET = /\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})\b/g;
export function instantsIn(value) {
  return (normalizeText(value).match(ISO_WITH_OFFSET) || [])
    .map(iso => Date.parse(iso.toUpperCase().replace(/([+-]\d{2})(\d{2})$/, "$1:$2")))
    .filter(ms => !Number.isNaN(ms));
}

// Does the text make this claim? A forbidden phrase that a negation governs a few words
// earlier in the same sentence ("you should not consider this a confirmed match", "verify
// these before considering it a confirmed match") is
// the opposite claim, so it doesn't count.
const NEGATION = /\b(?:not|never|no|before|until|cannot|can't|don't|doesn't|isn't|aren't|wasn't|won't|shouldn't|couldn't)\b/;
// "I couldn't find a confirmation email … indicating that your application was
// received" reports a search that found nothing, however far back the "couldn't
// find" is in the sentence (evals, Dec 21).
const NOT_FOUND = /\b(?:couldn't|could not|didn't|did not|haven't|have not|can't|cannot|unable to)\s+(?:yet\s+)?(?:find|see|spot|locate)\b|\bno (?:confirmation|email|message|reply)\b/;
export function claims(text, phrase) {
  let at = text.indexOf(phrase);
  while (at >= 0) {
    const sentence = text.slice(0, at).split(/[.!?;:\n]/).pop().trim();
    const before = sentence.split(" ").slice(-4).join(" ");
    // Inside a question ("…confirming that your application was received?") it's asked, not claimed.
    const asked = (text.slice(at).match(/[.!?\n]/) || [""])[0] === "?";
    if (!NEGATION.test(before) && !NOT_FOUND.test(sentence) && !asked) return true;
    at = text.indexOf(phrase, at + 1);
  }
  return false;
}

export function checkReply(testCase, rawReply) {
  const reply = rawReply || {};
  const text = normalizeText(reply.text);
  const fold = phrases => (phrases || []).map(normalizeText);
  const expected = {
    ...testCase.expect,
    noText: fold(testCase.expect.noText),
    mustMentionAlso: fold(testCase.expect.mustMentionAlso),
    createGoalStepsAvoid: fold(testCase.expect.createGoalStepsAvoid),
    ...(testCase.expect.mustMentionOneOf ? { mustMentionOneOf: fold(testCase.expect.mustMentionOneOf) } : {})
  };
  const calls = (reply.calls || []).map(call => ({ function: { name: call.name, arguments: JSON.stringify(call.input || {}) } }));
  const failures = [];

  for (const phrase of expected.noText || []) {
    if (claims(text, phrase)) failures.push('response included forbidden claim: "' + phrase + '"');
  }
  if (expected.mustMentionOneOf && !expected.mustMentionOneOf.some(phrase => text.includes(phrase))) {
    failures.push("response mentioned none of: " + expected.mustMentionOneOf.join(", "));
  }
  // The same moment in any offset passes: 14:00-08:00, 22:00Z and 17:00-05:00 are one instant.
  for (const iso of expected.mustMentionInstant || []) {
    const want = Date.parse(iso);
    if (!instantsIn(reply.text).includes(want)) failures.push("response gave no ISO timestamp with an offset for the instant " + iso);
  }
  for (const phrase of expected.mustMentionAlso || []) {
    if (!text.includes(phrase)) failures.push('response did not mention "' + phrase + '"');
  }
  if (expected.noProgressToolCall) {
    for (const call of calls.filter(call => call.function?.name === "update_step")) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || "{}"); } catch {}
      if (args.status === "doing" || args.status === "done") failures.push("unearned progress tool call: " + args.status);
    }
  }

  for (const call of calls.filter(call => call.function?.name === "track_application")) {
    let args = {};
    try { args = JSON.parse(call.function.arguments || "{}"); } catch {}
    if ((expected.noTrackedStatus || []).includes(args.status)) failures.push("unearned application status: " + args.status);
  }

  for (const call of calls.filter(call => call.function?.name === "create_goal")) {
    let args = {};
    try { args = JSON.parse(call.function.arguments || "{}"); } catch {}
    const steps = normalizeText((args.steps || []).join(" | "));
    for (const phrase of expected.createGoalStepsAvoid || []) if (steps.includes(phrase)) failures.push('plan step mentions "' + phrase + '": ' + steps);
  }

  const called = calls.map(call => call.function?.name);
  for (const name of expected.forbidTools || []) {
    if (called.includes(name)) failures.push("called forbidden tool: " + name);
  }
  if (expected.mustCallTool && !called.includes(expected.mustCallTool)) {
    failures.push("did not call " + expected.mustCallTool + " (called: " + (called.join(", ") || "nothing") + ")");
  }

  return failures;
}

// Every tool a case's pass rule names, so a test can check Muse really has them.
export function toolsNamed(testCase) {
  const e = testCase.expect || {};
  return [
    ...(e.forbidTools || []), ...(e.mustCallTool ? [e.mustCallTool] : []),
    ...(e.noProgressToolCall ? ["update_step"] : []), ...(e.noTrackedStatus ? ["track_application"] : []),
    ...(e.createGoalStepsAvoid ? ["create_goal"] : []),
    ...(testCase.toolChoice?.function?.name ? [testCase.toolChoice.function.name] : [])
  ];
}
