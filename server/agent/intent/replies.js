/*
 * Short replies, read against what Muse just said: "2", "proceed with 3",
 * "7. yes 8. no", "linkedin".
 */
import { expandAnswers } from "../context/applicant.js";

const ORDINAL = { first: 1, top: 1, second: 2, third: 3, fourth: 4, fifth: 5, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5 };
export function nthPosting(message, assistantText) {
  const m = String(message || "").match(/\b(?:apply(?: to| for)?|go with|let'?s do|start (?:with|on)|(?:proceed|continue|move forward|go ahead) with)\s+(?:to\s+)?(?:the\s+)?(?:job\s+)?(?:#|no\.?\s*|number\s+)?(first|top|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\b(?:\s+(?:one|1|job|posting))?/i);
  if (!m || /\?\s*$/.test(String(message))) return null;
  const n = ORDINAL[m[1].toLowerCase()] || parseInt(m[1], 10);
  const line = String(assistantText || "").split("\n").find(l => new RegExp(`^\\s*\\**${n}[.)]\\s`).test(l));
  return line?.match(/\]\((https?:\/\/[^)\s]+)\)/)?.[1] || null;
}
// "Career growth, Remote work, Culture" right under Muse's list of a form's
// options: every item the user named is one Muse listed (Motive, Dec 21).
export function picksFromList(message, assistantText) {
  const m = String(message || "").trim(), sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!m || m.length > 200 || /\?/.test(m)) return false;
  const items = m.split(/,|\band\b|\n|;/i).map(s => s.trim()).filter(Boolean);
  const listed = String(assistantText || "").split("\n").filter(l => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)).map(sq);
  return items.length > 0 && items.every(i => sq(i).length >= 3 && listed.some(l => l.includes(sq(i))));
}
// The user's plain reply to the one question an application is waiting on
// ("around 200k, and can you continue" after "Desired salary?"), as
// "Desired salary? around 200k", or "". Only when the reply clearly fits the
// question; anything else goes to the model as before.
export function waitingAnswer(message, prev) {
  const at = prev?.applyingTo?.progress, q = String(at?.waiting?.[0] || ""), sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (at?.step !== "needs_answers" || at.waiting?.length !== 1 || !sq(q) || !sq(prev.text).includes(sq(q))) return "";
  const m = String(message || "").trim();
  if (!m || m.length > 120 || /^\s*\d{1,2}[.):]\s/.test(m)) return "";
  const a = m.replace(/[\s,.;]*\b(?:and |then |so )*(?:(?:can|could|would) you |please |you can )*(?:continue|go on|carry on|keep going|proceed|go ahead)\b[\s\S]*$/i, "").trim();
  if (!a || /\?/.test(a)) return "";
  const fits = /\bsalary|compensation\b/i.test(q) ? /\d/.test(a) && !/\b(?:job|apply|find)\b/i.test(a)
    : /notice period|start date|when (?:can|could) you start/i.test(q) ? /\d|\bimmediate|\bweeks?\b|\bmonths?\b/i.test(a)
    : /\bhear (?:about|of)\b|\bfind (?:out about|this)|\blearn about\b/i.test(q) ? a.split(/\s+/).length <= 5 && !/^(?:skip|later|no|yes|ok|thanks|idk)\b/i.test(a) && !/\b(?:job|apply|submit|find|search|sure|know)\b/i.test(a)
    : /\b(?:zip|postal)/i.test(q) ? /^\D{0,15}\d{5}(?:-\d{4})?[\s.!]*$/.test(a)
    : /^\s*(?:are|do|does|will|would|can|have|is)\b/i.test(q) ? /^(?:yes|no|yep|yeah|nope)\b[\s.!]*$/i.test(a) : false;
  return fits ? `${q.replace(/[\s*:?]+$/, "")}? ${a.replace(/[.!]+$/, "")}` : "";
}
// What the user said, numbered answers expanded with Muse's questions
// ("7. yes" → "Are you legally authorized to work…? yes"), oldest first.
export function saidWithAnswers(chatBefore, text) {
  const msgs = [...chatBefore.slice(-60), { role: "user", text }];
  const out = [];
  msgs.forEach((m, i) => {
    if (m.role !== "user" || !m.text) return;
    const asked = [...msgs.slice(0, i)].reverse().find(x => x.role === "assistant" && x.text)?.text || "";
    out.push(m.text, ...expandAnswers(m.text, asked));
    const plain = waitingAnswer(m.text, [...msgs.slice(0, i)].reverse().find(x => x.role === "assistant" && x.text));
    if (plain) out.push(plain);
    // Boxes picked by name under Muse's list stay answered on later turns
    // (Motive: picked Dec 21, asked for again Dec 22).
    if (picksFromList(m.text, asked)) out.push(`Pick any that apply: ${asked.split("\n").filter(l => /^\s*(?:[-*•]|\d+[.)])\s/.test(l)).join(", ").replace(/[?*]/g, "")}? ${m.text.replace(/\s+/g, " ")}`);
  });
  return out.slice(-40);
}
// "2" (or "#2", "number 2") answering that list → the company on that line.
// The job the last "Next up:" reply proposed, so "another one" after it skips it.
export const proposedIn = text => { const p = String(text || "").match(/Next up: \*\*([^—*]+?) — ([^*(]+?)(?: \(fit \d+\))?\*\*/); return p ? { company: p[1].trim(), role: p[2].trim() } : null; };
export function pickedFromList(message, lastAssistantText) {
  const m = String(message || "").trim().match(/^(?:#|no\.?\s*|number\s+|option\s+)?(\d)\s*[.!]?$/i);
  if (!m) return null;
  const line = String(lastAssistantText || "").split("\n").find(l => new RegExp(`^\\s*${m[1]}\\.\\s+`).test(l));
  if (line) return line.replace(/^\s*\d\.\s+/, "").split(" — ")[0].replace(/\*/g, "").trim();
  // "1" is the job proposed first.
  if (m[1] === "1") { const p = String(lastAssistantText || "").match(/Next up: \*\*([^—*]+?) — /); return p ? p[1].trim() : null; }
  return null;
}
// The code in an email or a user's message: 4–8 digits, or 6–8 letters and digits with at least one digit.
// Toast's email: "Here is the code required to complete your form on the
// Toast careers website. GKB35" — 5 letters and digits, a sentence after "code".
export function codeIn(text) {
  const t = String(text || "");
  const isCode = w => /^\d{4,8}$/.test(w) || (/^[A-Z0-9]{4,8}$/.test(w) && /\d/.test(w) && /[A-Z]/.test(w));
  const after = t.search(/\bcode\b/i);
  const words = (after >= 0 ? t.slice(after) : t).split(/[^A-Za-z0-9]+/);
  return words.find(isCode) || (after >= 0 ? t.split(/[^A-Za-z0-9]+/).find(isCode) : "") || "";
}
