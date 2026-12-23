/*
 * Sentences a reply must not contain when they aren't true: "successfully
 * submitted" with no confirmation, "Gmail isn't connected" while it is.
 */

// Sentences a reply must not contain when nothing confirmed the submit, and the
// ones that hand the checking to the user.
const CLAIMS = /[^.!?\n]*(?:successfully (?:submitted|processed|sent|completed)|has been (?:successfully )?(?:submitted|processed|sent|completed)|was (?:successfully )?(?:submitted|processed)|(?:submitted|processed|completed) successfully|application is (?:now )?(?:submitted|complete))[^.!?\n]*[.!?]?/gi;
const CHECK_YOURSELF = /[^.!?\n]*\bcheck (?:your |the )?(?:browser |application )?(?:email|e-mail|inbox|gmail|tab|page|browser)[^.!?\n]*[.!?]?/gi;
export const withoutClaims = text => String(text || "").replace(CLAIMS, "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();
export const withoutCheckYourself = text => String(text || "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();
// Sentences claiming Gmail/email isn't connected or should be (re)connected, or
// telling the user to look through their own email. When Gmail works they're
// false; the model copies them from older messages (14:36: it searched Gmail,
// got 8 messages, then wrote "Gmail is still not connected").
const NOT_CONNECTED = /[^.!?\n]*(?:\b(?:gmail|e-?mail|inbox|google)\b[^.!?\n]*\b(?:(?:is|was|still|isn'?t|wasn'?t|not)\s+(?:still\s+)?(?:not\s+)?connected|disconnected|re-?connect\w*|connect(?:ing|ed)?\s+(?:it|gmail|google)?\s*(?:on|in|from)\s+the\s+connectors?)|\b(?:re-?connect\w*|connect\w*)\s+(?:gmail|google|your (?:e-?mail|inbox))|\bconnect(?:ing)? (?:it|them) (?:on|in|from) the connectors?\b|\blog (?:in|into) your (?:e-?mail|gmail|inbox)\b|\bmanual(?:ly)? check\b)[^.!?\n]*[.!?]?/gi;
// "I can't check your email right now" after a search that worked (Dec 15, 22:57).
const CANT_CHECK = /[^.!?\n]*\b(?:can'?t|cannot|unable to|not able to)\s+(?:check|access|search|read|look (?:at|in|through))\s+(?:your\s+)?(?:e-?mails?|gmail|inbox|messages)\b[^.!?\n]*[.!?]?/gi;
// A list item emptied by that ("2. **Gmail**:") goes too, but only one this
// emptied: it used to drop every all-bold item, so with Gmail connected a job
// shortlist lost its "1. **[Senior PM at Engine](link)**" lines (Dec 21 evals).
const EMPTY_ITEM = /^\s*(?:\d+\.|[-*])\s*(?:\*\*[^*]*\*\*:?)?\s*$/;
export const withoutNotConnected = text => String(text || "").split("\n").map(line => {
  const left = line.replace(NOT_CONNECTED, "").replace(CANT_CHECK, "");
  return left !== line && EMPTY_ITEM.test(left) ? "" : left;
}).join("\n").replace(/\n{3,}/g, "\n\n").trim();
