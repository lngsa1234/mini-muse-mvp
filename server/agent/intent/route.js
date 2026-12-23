/*
 * One message -> one result, and the only thing the orchestrator acts on:
 *
 *   { request, target, route }
 *   request  what they want: apply, status, said_applied, enter_code, …, other
 *   target   the job it's about, or null
 *   route    "workflows/apply", "workflows/find-jobs", "workflows/plan-goal",
 *            "ask" (Muse needs to know which one), or "model"
 *
 * It's on the turn's trace as agent.intent.
 */

import { isEmailRequest, asksApplicationStatus } from "../../../public/js/agent/intent.js";
import { unknownCompany, rejected } from "./company-names.js";
import { saysApplied, APPLICATION_TALK, ANOTHER_JOB, DOUBLE_CHECK, DOUBTS_MAIL, SAID_ABOUT_MAIL, makeRequest } from "./request.js";
import { sameUrl, makeTarget, trackedAt } from "./target.js";
import { codeIn } from "./replies.js";

// Everything the rules can say about this chat, for decide() and the workflows.
export function makeIntents(chatBefore, goals = []) {
  const target = makeTarget(chatBefore, goals);
  return { ...target, ...makeRequest(chatBefore, goals, target) };
}

// Look at Gmail again for the application this chat is on.
function checksAgain(text, { chatBefore, applyingTo, lastAssistantText }) {
  if (!applyingTo?.company) return false;
  return /^\s*(?:please\s+|can you\s+|ok(?:ay)?,?\s+)?(?:check|look|try)(?: it| that)? (?:again|once more)\b|^\s*(?:re-?check|any (?:update|news|word)s?)\b/i.test(text)
    // "I just connected Gmail, please try again", after a check that couldn't run.
    || /\b(?:re-?)?connect(?:ed)?\b/i.test(text) && /\b(?:again|agin|retry|check|now)\b/i.test(text) && [...chatBefore].reverse().filter(m => m.role === "assistant").slice(0, 3).some(m => /I can't check/.test(m.text || ""))
    || DOUBLE_CHECK.test(text) && APPLICATION_TALK.test(`${lastAssistantText} ${text}`)
    || DOUBTS_MAIL.test(text) && SAID_ABOUT_MAIL.test(lastAssistantText) && APPLICATION_TALK.test(lastAssistantText);
}

// s: { text, chatBefore, goals, docs, applyingTo (the application this chat is
// on), resume, intents }
export function decide({ text, chatBefore, goals, docs, applyingTo, resume, intents }) {
  if (resume) return { request: "answered_card", target: null, route: "model" };
  intents.setTailoredJobs(docs);
  const document = intents.documentVerificationStep(text, goals);
  if (document) return { request: "document_step", target: null, route: "workflows/plan-goal", document };
  // Kept beside the result: a job-research step can come with an application,
  // and a goal can be planned when no application is in the way.
  const also = { research: intents.jobResearchStep(text, goals), planning: intents.planningRequest(text) };
  const mail = isEmailRequest(text), stranger = unknownCompany(text, intents.companies());
  const ask = { request: "apply", target: null, route: "ask", unknown: stranger, companies: intents.companies(), ...also };
  // The job they name, else the one this chat is on. Never the one it's on when
  // they named a company Muse doesn't know.
  const about = () => intents.trackedJob(text, goals) || (!stranger && applyingTo?.company ? { ...applyingTo } : null);

  if (saysApplied(text)) {
    const target = about();
    // "I just submitted to Samsara, not Tekmetric", right after Muse sent Tekmetric's.
    const sent = applyingTo?.submitted_at && applyingTo.company ? applyingTo : null;
    const wrong = sent && target?.company && sent.company.toLowerCase() !== target.company.toLowerCase() && rejected(text, [sent.company]).length > 0;
    if (wrong) return { request: "sent_wrong_company", target, route: "workflows/apply", sent, ...also };
    if (target?.company) return { request: "said_applied", target, route: "workflows/apply", ...also };
  }
  if (asksApplicationStatus(text) || checksAgain(text, { chatBefore, applyingTo, lastAssistantText: intents.lastAssistantText })) {
    const target = about();
    if (target?.company) return { request: "status", target, route: "workflows/apply", ...also };
    // A company Muse knows nothing of: still theirs to check, by its name.
    if (stranger) return { request: "status", target: { company: stranger, role: "" }, route: "workflows/apply", ...also };
  }
  // The site is waiting for the code it emailed, and the user pasted it (or
  // says to use the one Muse found).
  const code = applyingTo?.step === "code" ? codeIn(text) || (/\b(?:enter|use|type|finish|go ahead|do it|yes)\b/i.test(text) ? applyingTo.code || "" : "") : "";
  if (code) return { request: "enter_code", target: applyingTo, route: "workflows/apply", code, ...also };

  const url = intents.applicationToOpen(text);
  // "Submit another application": code proposes the next tracked job (Dec 15:
  // the model asked for the company and link though find_jobs had ranked several).
  if (!url && ANOTHER_JOB.test(text) && !mail) return { request: "another_job", target: null, route: "workflows/apply", ...also };
  // Asked for a company Muse has no posting for, while on another application
  // (Dec 23: asked for Samsara, sent Tekmetric's).
  if (stranger && applyingTo?.company && intents.asksApply(text) && !mail) return ask;

  const wants = intents.wantsToApply(text);
  if (wants || url) {
    const tracked = wants ? intents.trackedJob(text, goals) : null;
    // A link Muse opened (from its last message) is still a tracked job: its
    // tailored résumé, its tracker entry (Dec 15: Conviva's link went straight
    // to the page and got Toast's résumé).
    const target = url ? trackedAt(goals, url) || intents.jobInChat("", url) || (tracked && (sameUrl(tracked.url, url) || !tracked.url) ? tracked : null) : tracked;
    return { request: wants ? "apply" : "open_posting", target, route: "workflows/apply", url, wants, ...also };
  }
  if (also.research) return { request: "find_jobs", target: null, route: "workflows/find-jobs", ...also };
  if (also.planning) return { request: "plan_goal", target: null, route: "workflows/plan-goal", ...also };
  return { request: "other", target: null, route: "model", ...also };
}

// The result as one line for the trace.
export const intentLine = d => JSON.stringify({ request: d.request, target: d.target ? { company: d.target.company || "", role: d.target.role || "" } : null, route: d.route, ...(d.unknown ? { unknown: d.unknown } : {}) });
