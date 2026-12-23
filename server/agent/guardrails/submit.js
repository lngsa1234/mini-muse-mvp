/*
 * Sending an application: what the Submit card shows, which company it names,
 * and whether the site really took it.
 */

import { requiredQuestions, isPlaceholder, checkboxGroup } from "../context/applicant.js";
import { jobFromPage } from "../../../public/js/agent/jobpage.js";
import { mentions } from "../intent/target.js";

// What the form will send, for the Submit card: the page and every filled
// field (from the Submit button's own frame), the attached files, and any
// required field that's still empty. Sensitive fields are never shown.
const MAX_ROWS = 14;
// Why a submit didn't go through, from submitAndWatch's report, or "".
// "invalid" is read just before the click, so it's a prediction; the page moving
// on, or the server accepting, is what happened (Motive, Dec 22: the page moved
// on and Motive emailed a confirmation, while Muse said "Not submitted").
export function refusal(out) {
  if (!out || typeof out !== "object") return "";
  if (out.ended === "navigated" || out.turbo?.success === true) return "";
  if (out.invalid?.length) return out.invalid.map(i => `${i.field || "a field"}: ${i.message}`).join("; ");
  if (out.turbo && out.turbo.success === false) return `the server answered ${out.turbo.status || "with an error"}${out.errors?.length ? ` (“${out.errors.join("”, “")}”)` : ""}`;
  if (out.errors?.length) return `the page shows: “${out.errors.join("”, “")}”`;
  if (out.submitEvent === false && out.ended === "timeout") return "the form never submitted (the click didn't start a submission)";
  return "";
}
// Without the "check this box" messages for a "pick any" question that already
// has a box ticked: the browser asks for all ten, the site needs one.
export function realInvalid(invalid, form) {
  const name = t => String(t || "").replace(/[\s*]+$/, "").trim().toLowerCase();
  const boxes = (form?.fields || []).filter(checkboxGroup);
  const answered = new Set(boxes.filter(b => b.checked).map(checkboxGroup));
  const fine = new Set(boxes.filter(b => answered.has(checkboxGroup(b))).map(b => name(b.label)));
  return (invalid || []).filter(i => !fine.has(name(i.field)));
}
// What a site says after taking an application.
export const CONFIRMED = /\b(?:thank you for (?:applying|your (?:application|interest))|application (?:has been |was )?(?:submitted|received|sent)|we(?:'ve| have) received your application|successfully (?:submitted|applied)|you(?:'ve| have) applied)\b/i;
export const filledCount = form => (form?.fields || []).filter(f => !f.sensitive && (f.attached || f.checked || String(f.value || "").trim())).length;
export function submitSummary(form, selector, estimates = []) {
  if (!form?.fields) return [["Form", "Couldn't read the form; check it in the tab"]];
  const frame = String(selector).match(/^frame:\d+ /)?.[0] || "";
  const mine = form.fields.filter(f => !f.sensitive && (frame ? f.selector.startsWith(frame) : !/^frame:\d+ /.test(f.selector)));
  const fields = mine.length ? mine : form.fields.filter(f => !f.sensitive);
  const label = f => (f.label || f.selector).replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 40);
  const shown = f => {
    if (f.type === "file") return f.attached || "";
    if (f.type === "checkbox" || f.type === "radio") return f.checked ? "Yes" : "";
    if (isPlaceholder(f.value)) return "";
    if (f.options) return f.options.find(o => o.value === f.value)?.label || f.value || "";
    return String(f.value || "").trim();
  };
  const rows = [["Page", form.title || form.url || "your Chrome tab"]];
  // Muse's estimates first and marked, so they can't be missed; not once the
  // user changed them.
  const sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const guess = f => estimates.find(e => (e.selectors || []).includes(f.selector) && (f.type === "checkbox" ? f.checked : sq(shown(f)) === sq(e.value)));
  const all = fields.filter(f => shown(f)), marked = all.filter(guess);
  for (const f of marked) rows.push([label(f), `${shown(f).slice(0, 80)} (my estimate, please check)`]);
  const filled = all.filter(f => !marked.includes(f));
  for (const f of filled.slice(0, MAX_ROWS)) rows.push([label(f), f.type === "file" ? `${shown(f)} (attached)` : shown(f).slice(0, 80)]);
  if (filled.length > MAX_ROWS) rows.push(["…", `and ${filled.length - MAX_ROWS} more filled fields`]);
  const missing = requiredQuestions({ fields }).map(label);
  if (missing.length) rows.push(["Still empty (required)", missing.join(", ")]);
  if (!all.length) rows.push(["Filled", "Nothing filled yet"]);
  return rows;
}
// The card's title names the company, read from the page itself: a card that said
// "this application" got Tekmetric's sent for Samsara's (Dec 23).
export function submitHeading(form, on) {
  const company = on?.company && mentions(form, on.company) ? on.company : jobFromPage(form || {}).company;
  return company ? `Submit your application to ${company}?` : "Ready to submit this application?";
}
