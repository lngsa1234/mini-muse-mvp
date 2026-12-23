// Pure intent checks on the user's message (no DOM or state), so they can be
// unit-tested in Node. run.js uses these to decide which deterministic
// pre-steps (forced web research, document checks, browser apply) may run.

// "email", "e-mail", "emails", "gmail", "mail", "send a message to … by email".
const EMAIL_REQUEST = /\b(?:e-?mails?|gmail|mail)\b/i;

export const isEmailRequest = text => EMAIL_REQUEST.test(String(text || ""));

// A short go-ahead like "yes", "yes please", "ok", "sure", "go ahead".
const AFFIRM = /^\s*(?:y|yes|yeah|yep|sure|ok(?:ay)?|please|go(?: ahead| for it)?|do it|sounds good|send it|ship it)(?:[\s,!.]+(?:please|thanks|thank you|go ahead|do it))*[\s!.]*$/i;
export const isAffirmation = text => AFFIRM.test(String(text || ""));

// Did this assistant message offer to fill in or submit an application form?
// "Which ones should I apply to?" and "I'll tailor a résumé for this
// application" are not: a "yes" to those picks a job, it doesn't hand Muse
// the form.
export const offersToApply = text => FORM_OFFER.test(String(text || ""));
const FORM_OFFER = /\b(?:proceed with (?:applying|(?:the|your|this) application)|click (?:the )?submit|ready (?:for me )?to submit|(?:say|tell me) go|(?:want|like) me to submit|shall I submit|fill (?:in|out)|auto-?fill|submit (?:it|the|your|my|this)|(?:apply|application) (?:on|through|via|in) (?:the )?(?:site|website|page|portal|chrome|browser|online)|apply online|open (?:the |its |this )?(?:application|posting|page)\b[^.?!]{0,40}\bchrome|(?:shall|should|can|may) I (?:go ahead and )?apply (?:for|to) (?:you|it|this|that|them)|(?:like|want) me to (?:go ahead and )?apply\b|apply (?:for|to) (?:it|this|that|the [\w -]{1,40}?) for you)\b/i;

// The user handed Muse the application itself: fill in or submit the form,
// apply on the site, or "apply for this job for me". Naming the job to apply
// to ("let's apply to ParallelPartners") picks it for a tailored résumé first.
export const asksToFillApplication = text => FORM_REQUEST.test(String(text || "")) || GO_SUBMIT.test(String(text || "")) || AGAIN.test(String(text || ""));
// "reapply to Toast", "refill the application", "apply again", "resubmit"
const AGAIN = /\b(?:re-?apply|re-?fill|re-?submit|apply again|fill (?:it|the (?:form|application)) (?:in |out )?again)\b/i;
// "Go — submit Toast", "yes, submit the Toast application", "ok submit"
const GO_SUBMIT = /^\s*(?:go|yes|yep|ok(?:ay)?|sure|great|perfect|looks good)\b[\s,.!—–-]*(?:please\s+)?submit\b/i;
const FORM_REQUEST = /\b(?:fill (?:in|out)|auto-?fill|submit (?:it|the|my|this|that)|application form|(?:apply|application) (?:on|through|via|in) (?:the )?(?:site|website|page|portal|chrome|browser|online)|apply online|apply\b[^.?!]{0,60}\bfor me)\b/i;

// A question about an application that already went out ("did my application go
// through?", "any reply on the Acme application?"), not a request to apply now.
// An explicit action ("fill in", "apply to", "submit it") still counts as applying.
const APPLICATION_STATUS = /\b(?:went|go(?:ne)? through|status|check (?:on|whether|if)|did (?:i|it|they|my)|was (?:it|my)|have i|hear(?:d)? back|any (?:reply|replies|response|news|update)|confirm(?:ed|ation)?|received|track(?:ing)?)\b|\bis (?:it|the|my)\b[^?.]{0,50}\b(?:done|complete|completed|finished|submitted|through)\b/i;
const APPLY_ACTION = /\b(?:apply (?:to|for|now)|fill (?:in|out|it)|submit (?:it|the|my|this)|start (?:the|my|an) application)\b/i;
// "Can you check if you submitted the application to Samsara", "did you submit it?"
const DID_YOU_SUBMIT = /\b(?:check|see|sure|know|tell me|confirm)\s+(?:if|whether|that)\s+(?:you|it|i|we|my)\b[^.?!]*\b(?:submit|sent|appl)|\b(?:did|have) (?:you|i|we)\b[^.?!]*\b(?:submit|sen[dt]|appl(?:y|ied))/i;
export const asksApplicationStatus = text => DID_YOU_SUBMIT.test(String(text || "")) || APPLICATION_STATUS.test(String(text || "")) && !APPLY_ACTION.test(String(text || ""));

// Links that are search or listing pages, or general job sites, never count as an application.
const NOT_A_POSTING = /(?:indeed|linkedin|glassdoor|zippia|jooble|ziprecruiter|monster|builtin\w*|simplyhired|dice)\.com|\/search\b|[?&](?:q|query|keywords?)=/i;
const JOB_LINK = /apply|application|careers?|posting|greenhouse|lever\.co|myworkdayjobs|smartrecruiters|workable|icims|ashbyhq|\/jobs?\//i;

// The single job-posting link in this text, or null if there are none or several.
export function applicationLink(text) {
  const links = [...new Set([...String(text || "").matchAll(/https?:\/\/[^\s)\]<>"']+/gi)].map(m => m[0].replace(/[.,;:!?]+$/, "")))]
    .filter(url => JOB_LINK.test(url) && !NOT_A_POSTING.test(url));
  return links.length === 1 ? links[0] : null;
}
