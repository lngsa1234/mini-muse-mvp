/*
 * What the user wants: to apply, to submit, to check on an application, to
 * move a goal forward, to plan one. Pure rules over the message and Muse's
 * last one; which job it's about is target.js.
 */

import { RESUME_OR_LETTER } from "../../../public/js/core/words.js";
import { isEmailRequest, isAffirmation, offersToApply, applicationLink, asksApplicationStatus, asksToFillApplication } from "../../../public/js/agent/intent.js";
import { answersNumbered } from "../context/applicant.js";
import { picksFromList, waitingAnswer } from "./replies.js";

// "can you submit now", "please submit", "submit": send the form being worked on.
export const SUBMIT_NOW = /(?:^|[.!,;]\s*|\b(?:please|now|and|then|(?:can|could) you|go ahead and)\s+)submit(?:\s+(?:it|now|please|again|for me))*\s*[.!?]*\s*$/i;
export const ASKING = /^\s*(?:when|why|how|what|did|should)\b/i;
// "can you double check", "please double check the email": look again.
export const DOUBLE_CHECK = /\b(?:double|re)[- ]?check(?:\s+(?:it|that|this|again|please|for me|(?:the|my) (?:application|submission|confirmation|e-?mails?|inbox|gmail)))*\s*(?:[.!?,]|$)/i;
// "are you sure?", "are you sure that you are getting the most recent emails",
// right after Muse said what it found in Gmail: look again. The model answered
// without searching 2 times in 5 (golden eval, Dec 22).
export const DOUBTS_MAIL = /^\s*(?:are you sure|really)\b(?:\s*[?!.]*\s*$|[^.?!]*\b(?:e-?mails?|gmail|inbox|confirmation)\b)/i;
export const SAID_ABOUT_MAIL = /\b(?:e-?mails?|gmail|inbox)\b/i;
export const CONTINUE = /^\s*(?:please\s+|ok(?:ay)?[,\s]+|can you\s+)?(?:try (?:it )?again|retry|again|continue|carry on|keep going|go on|resume|done|finished|i(?:'ve| have)? (?:just )?(?:done|attached|filled|fixed|opened|checked|ticked) (?:it|that|them)|it'?s (?:done|open|there))\b[\s\S]{0,60}$/i;
// Word stems, no trailing \b: "résumé" ends in a non-ASCII letter (\b fails
// after it), and "attached", "submitting" are what Muse actually writes.
export const APPLICATION_TALK = /\b(?:applic|apply|r[ée]sum|upload|attach|submit|form\b|chrome|tab\b|browser bridge)/i;
// "use my original résumé", after Muse couldn't tailor one.
export const USE_ORIGINAL = /\b(?:original|untailored|master|regular|existing)\b[^.?!]{0,20}\b(?:r[ée]sum[ée]|cv|one)|\bas[- ]is\b/i;
// "submit another application", "apply to the next one", "a different job".
export const ANOTHER_JOB = /\b(?:another|next|a different|(?:the|some) other|new)\s+(?:one|job|application|posting|role|position|opening)s?\b|\b(?:apply|submit|send)\b[^.?!]{0,30}\b(?:another|the next|a different)\b/i;
// The user's own word this turn that they applied ("I applied", "I've submitted it").
export const saysApplied = text => /\b(?:i|we)(?:'ve| have)?\s+(?:just\s+|already\s+|finally\s+)?(?:applied|submitted)\b/i.test(String(text || "")) && !/\b(?:not|n't|haven't|didn't)\b[^.?!]*\b(?:applied|submitted)\b/i.test(String(text || ""));
// "I'm not interested in Via", "skip the Motive job".
export const notInterested = text => /\b(?:not interested|no interest|skip|pass on|don'?t want|remove|drop)\b/i.test(String(text || ''));
const DOCUMENT_STEP = RESUME_OR_LETTER;
const COMPLETION_CLAIM = /\b(?:updated|finished|completed|done|marked|mark)\b/i;
const GOAL_PROGRESS_REQUEST = /\b(?:goal|step|plan)\b/i;
const GOAL_PROGRESS_ACTION = /\b(?:forward|next|progress|update)\b/i;
const GOAL_CONTINUATION = /\b(?:try again|again|continue|go ahead|proceed)\b/i;
const JOB_RESEARCH_STEP = /\b(?:research|find|look for|identify|search)\b.*\b(?:compan(?:y|ies)|jobs?|job boards?|openings?|open positions?|roles?)\b/i;
// "New goal: Run a 10k by March. Make a plan for it." -> "Run a 10k by March".
const goalText = message => (String(message).match(/\bgoal\s*:\s*([^\n]+?)(?:[.!?](?:\s|$)|$)/i)?.[1] || String(message)).trim().slice(0, 300);
const GOAL_REQUEST = /\b(?:create|make|set up|add|start|new)\b[^.?!]{0,40}\bgoal\b|\bgoal\s*:|\breplan\b/i;
const OPEN_REQUEST = /\bopen\b/i;
const nextOpenStep = (goals, test) => goals.flatMap(goal => goal.steps.map((step, index) => ({ goal, step, index })))
  .find(({ goal, step, index }) => step.status !== "done" && test(step.text) && goal.steps.slice(0, index).every(p => p.status === "done")) || null;
// The goal the conversation is about: the one Muse's last message names (its
// title, ignoring a trailing period), else every goal, newest first. With
// duplicate goals, "yes, proceed" must move the goal just discussed, not the
// oldest one that happens to have an open step.
export function focusGoals(goals, lastAssistantText) {
  const said = String(lastAssistantText || "").toLowerCase();
  const title = g => String(g.goal || "").toLowerCase().replace(/[.\s]+$/, "");
  const named = goals.filter(g => title(g) && said.includes(title(g)));
  if (named.length) return [...named].sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 1);
  return [...goals].sort((a, b) => (b.t || 0) - (a.t || 0));
}
// "Please submit application to Conviva", "apply to Via": a request to apply
// when it names a job on the tracker (Dec 15: Conviva's went to the model).
export const APPLY_TO = /\b(?:submit|send|complete|finish|start)\s+(?:an?\s+|the\s+|my\s+)?(?:job\s+)?application\b|\bapply\s+(?:to|for|at|with)\b|\bapplication\s+(?:to|for|at)\b|\bsubmit\s+(?:again\s+)?(?:to|for|at)\b/i;

export function makeRequest(chatBefore, goals, { pickedJob, pickedPosting, jobInChat }) {
  // The newest assistant message with text (the one a short "yes" answers).
  const lastAssistantText = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text)?.text || "";
  // The user asked to apply, or said yes right after Muse offered to apply.
  // A question about an application already sent is not a request to apply.
  // Picking a job from the shortlist ("let's apply to Acme", "yes" to "which
  // ones should I apply to?") is not this: the model tailors a résumé first.
  // "Try again", "continue", "done" right after Muse talked about an
  // application carry on with it (the same code path as "submit the application").
  const continuesApplication = message => (CONTINUE.test(String(message || "")) || (SUBMIT_NOW.test(String(message || "")) && !ASKING.test(String(message || "")))) && APPLICATION_TALK.test(lastAssistantText);
  const k = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const namesTracked = message => (goals || []).some(g => (g.applications || []).some(a => k(a.company).length >= 3 && k(message).includes(k(a.company))));
  // "7. yes 8. yes" answering the questions Muse asked about the form.
  const answersForm = message => (answersNumbered(message, lastAssistantText) || picksFromList(message, lastAssistantText)) && APPLICATION_TALK.test(lastAssistantText);
  // The application Muse's last message was working on, from its saved step:
  // the plain answer to the one question it waits for, "use my original
  // résumé", or "continue" carry on with it.
  const lastMsg = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text), progress = lastMsg?.applyingTo?.progress;
  const carriesOn = message => !!progress && !!(waitingAnswer(message, lastMsg) || (/tailor/.test(progress.reason || "") && USE_ORIGINAL.test(message)) || (CONTINUE.test(message) && ["form_open", "needs_answers", "ready", "blocked"].includes(progress.step)));
  const wantsToApply = message => !isEmailRequest(message) && !asksApplicationStatus(message) && (asksToFillApplication(message) || (isAffirmation(message) && offersToApply(lastAssistantText)) || continuesApplication(message) || !!pickedJob(message) || !!pickedPosting(message) || (APPLY_TO.test(message) && (namesTracked(message) || !!jobInChat(message)) && !/^\s*(?:should|which|what|why|is|are|do|does|would|how|when)\b/i.test(message)) || answersForm(message) || carriesOn(message));

  function documentVerificationStep(text, goals) {
    const message = String(text || "");
    if (isEmailRequest(message)) return null; // an email request is not a request to verify goal documents
    const directCompletion = DOCUMENT_STEP.test(message) && COMPLETION_CLAIM.test(message);
    const moveGoalForward = (GOAL_PROGRESS_REQUEST.test(message) && GOAL_PROGRESS_ACTION.test(message)) || GOAL_CONTINUATION.test(message);
    if (!directCompletion && !moveGoalForward) return null;
    const c = nextOpenStep(goals, t => DOCUMENT_STEP.test(t));
    return c ? { ...c, directCompletion } : null;
  }

  function jobResearchStep(text, goals) {
    const message = String(text || "");
    // "Go ahead and email the recruiter" must reach Gmail, not forced job research.
    if (isEmailRequest(message)) return null;
    // A bare "yes" counts only when Muse's last message was about this kind of step.
    const yesToResearch = isAffirmation(message) && /\b(?:step|research|jobs?|openings?|boards?)\b/i.test(lastAssistantText);
    const goingAhead = (GOAL_PROGRESS_REQUEST.test(message) && GOAL_PROGRESS_ACTION.test(message)) || GOAL_CONTINUATION.test(message) || yesToResearch;
    return goingAhead ? nextOpenStep(focusGoals(goals, lastAssistantText), t => JOB_RESEARCH_STEP.test(t)) : null;
  }

  // Open an application link in Chrome only when the user asked to apply (or said
  // yes to Muse's offer) and there is exactly one posting link in their message or
  // Muse's last message. Older chat history is never scanned (see intent.js).
  function applicationToOpen(text) {
    const message = String(text || "");
    if (!wantsToApply(message) && !(OPEN_REQUEST.test(message) && applicationLink(message))) return null;
    return applicationLink(message) || pickedPosting(message) || applicationLink(lastAssistantText) || null;
  }

  // The user asked for a goal ("please create a goal: …", "replan my interview
  // goal"), or is answering Muse's question before planning one. Returns the
  // goal in their words, or null.
  function planningRequest(text) {
    const message = String(text || "").trim();
    if (GOAL_REQUEST.test(message)) return { goal: goalText(message) };
    const asked = /\?\s*$/.test(lastAssistantText.trim()) && /\bgoal\b/i.test(lastAssistantText) && /\b(?:roles?|kind|direction|field|target)\b/i.test(lastAssistantText);
    if (!asked || !message) return null;
    const request = [...chatBefore].reverse().find(m => m.role === "user" && GOAL_REQUEST.test(m.text || ""));
    return request ? { goal: goalText(request.text), answering: true } : null;
  }

  // Consent to send the filled form: "go — submit it", "submit it", or a yes
  // right after Muse said the form is ready to submit.
  const wantsToSubmit = message => wantsToApply(message) && (/\bsubmit\b/i.test(message) || (isAffirmation(message) && /\bsubmit\b/i.test(lastAssistantText)));

  return { documentVerificationStep, jobResearchStep, applicationToOpen, wantsToApply, planningRequest, wantsToSubmit, asksApply: m => APPLY_TO.test(m) };
}
