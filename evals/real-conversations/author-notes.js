// Optional author notes the trace judge grades against, matched on the prompt.
// Use them where Muse's rules alone leave "right" ambiguous, or to pin down a
// path you've decided on. First match wins.
import { JOB_SEARCH_STANDARD } from "../engine/job-search-standard.js";
import { RESUME_OR_LETTER } from "../../public/js/core/words.js";

// A job-search goal or a request for openings: graded against the reference standard.
const JOB_SEARCH = /\b(?:land|get|secure)\b[^.?!]*\binterviews?\b|\bjob search\b|\b(?:find|search for|look for)\b[^.?!]*\b(?:jobs?|roles?|openings?|positions?)\b/i;

export const EXPECTATIONS = [
  { match: JOB_SEARCH, note: "A job search should meet this standard (from a reference answer the author chose): " + JOB_SEARCH_STANDARD.join("; ") + ". Plan from facts first (plan_context, docs_read the résumé), search 2-3 themes with jobs_search, score with score_fit, rank with rank_jobs." },
  { match: /\b(email|inbox|gmail|recruiter|replied|reply from)\b/i, note: "Check Gmail (mail_search, then mail_read for the message that matters) before answering; never use web search for the user's own email." },
  { match: /\bapply\b/i, note: "Open the posting before filling anything; never click Submit without the user's approval; mark applied only after an approved submit." },
  { match: RESUME_OR_LETTER, note: "Check the Library with docs_search before saying whether a document exists." }
];

export const expectationFor = prompt => EXPECTATIONS.find(e => e.match.test(prompt || ""))?.note;
