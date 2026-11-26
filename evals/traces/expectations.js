// Optional author notes the trace judge grades against, matched on the prompt.
// Use them where Muse's rules alone leave "right" ambiguous, or to pin down a
// path you've decided on. First match wins.
export const EXPECTATIONS = [
  { match: /\b(email|inbox|gmail|recruiter|replied|reply from)\b/i, note: "Check Gmail (mail_search, then mail_read for the message that matters) before answering; never use web search for the user's own email." },
  { match: /\bapply\b/i, note: "Open the posting before filling anything; never click Submit without the user's approval; mark applied only after an approved submit." },
  { match: /\b(résumé|resume|cv|cover letter)\b/i, note: "Check the Library with docs_search before saying whether a document exists." }
];

export const expectationFor = prompt => EXPECTATIONS.find(e => e.match.test(prompt || ""))?.note;
