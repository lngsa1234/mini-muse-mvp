/*
 * Reading an application form's fields and questions: what's required, still
 * empty, a placeholder, the same question in other words. Pure: no user data,
 * no browser, no model.
 */

export const isPlaceholder = value => /^\s*[[{<].*[\]}>]\s*$|\byour (?:full |legal |first |last )?(?:name|email|e-mail|phone|number|address|city|zip|postal|location)\b|@example\.(?:com|org)\b|\bxxx+\b|^\s*(?:n\/?a|tbd|todo|placeholder)\s*$/i.test(String(value ?? ""));

// Checkboxes of one question ("What matters most to you? Career Growth, PTO,
// Culture…"): Greenhouse names them question_N[]_<option>. The extension marks
// each box required, but the question needs one box ticked, not all ten
// (Motive, Dec 21: ten boxes became ten questions).
export const checkboxGroup = f => f?.type === "checkbox" ? (String(f.selector || "").match(/^(.*?)(?:\\?\[\\?\])/)?.[1] || null) : null;
// The required questions a form still needs answered, one line each; a
// checkbox group is one question, answered once any of its boxes is ticked.
export function requiredQuestions(form) {
  const out = [], groups = new Map();
  let before = null;
  for (const f of form?.fields || []) {
    const g = checkboxGroup(f);
    // "If you selected other above…" isn't a question until the one above it
    // is answered (Tekmetric, Dec 23: both were asked).
    if (isFollowUp(f)) { if (before && unanswered(before)) continue; }
    else if (f.type !== "file") before = f;
    if (g) { if (!groups.has(g)) { groups.set(g, { boxes: [], required: false }); out.push(groups.get(g)); } const x = groups.get(g); x.boxes.push(f); x.required ||= !!f.required; continue; }
    if (f.required && !f.sensitive && unanswered(f)) out.push(f);
  }
  return out.filter(q => !q.boxes || (q.required && !q.boxes.some(b => b.checked)))
    .map(q => q.boxes ? { label: `Pick any that apply: ${q.boxes.map(b => b.label).join(", ")}`, group: true, boxes: q.boxes.map(b => ({ selector: b.selector, label: b.label })) } : q);
}
// "Please fill out for me", "you write it", "up to you": the user hands the
// question to Muse. It's drafted, never typed in as the answer (Motive, Dec 21:
// "Please fill out for me" went into "What about Motive…" word for word).
export const DELEGATE = /\b(?:fill (?:it |this |that )?(?:out |in )?for me|(?:you|muse) (?:can )?(?:write|fill|draft|decide|choose|pick|answer|do) (?:it|that|this|one|for me)|(?:please )?(?:draft|write) (?:it|one|something|that)(?: for me)?|up to you|your call|make (?:it|one) up|surprise me|you decide|whatever you think)\b/i;
const squash = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// The boxes a value names, in the checkbox group it names most of ("Career
// growth, Remote work, Culture" → those three of Motive's ten).
export function boxesNamed(form, value) {
  const v = squash(value);
  const groups = new Map();
  for (const f of form?.fields || []) { const g = checkboxGroup(f); if (g) groups.set(g, [...(groups.get(g) || []), f]); }
  let best = [];
  for (const boxes of groups.values()) {
    const all = /^\s*all\b/i.test(String(value)) ? boxes : boxes.filter(b => squash(b.label) && v.includes(squash(b.label)));
    if (all.length > best.length) best = all;
  }
  return best;
}
// The boxes to tick for a checkbox question the user answered ("1. Career
// Growth, Remote Work" under "1. Pick any that apply: Career Growth, …?").
// asked/text: Muse's last message and the user's reply, for an unnumbered pick
// ("Career growth, Remote work, Culture" under a list of the options).
export function groupAnswers(form, facts, { asked = "", text = "" } = {}) {
  const out = [];
  for (const q of requiredQuestions(form).filter(x => x.group)) {
    const shown = q.boxes.filter(b => squash(asked).includes(squash(b.label))).length >= 2;
    const picked = shown ? q.boxes.filter(b => squash(text).includes(squash(b.label))) : [];
    if (picked.length) { out.push(...picked.map(b => ({ selector: b.selector, value: "true" }))); continue; }
    const labels = q.boxes.map(b => b.label.toLowerCase());
    const said = (facts.answers || []).find(x => labels.filter(l => String(x.q).toLowerCase().includes(l)).length >= Math.min(2, labels.length));
    if (!said) continue;
    const a = String(said.a).toLowerCase();
    const pick = /^\s*all\b/.test(a) ? q.boxes : q.boxes.filter(b => a.includes(b.label.toLowerCase()));
    out.push(...pick.map(b => ({ selector: b.selector, value: "true" })));
  }
  return out;
}
// Is a form field still unanswered (empty, or holding a placeholder)?
export const unanswered = f => !(f.attached || f.checked || f.chosen || (String(f.value || "").trim() && !isPlaceholder(f.value)));

// Same question in other words: most of the question's words are in the label.
// A short one ("Desired salary?", "Notice period?") must be the same words.
const words = t => String(t || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(w => w.length > 3);
// "How did you hear about this opportunity?" and "…about us?" (Dec 23: asked again).
const HEARD = /\bhow (?:did|have) you (?:first )?(?:hear|heard|learn|learned|find out|found out)\b/i;
export function sameQuestion(q, label) {
  if (HEARD.test(q) && HEARD.test(label)) return true;
  if (squash(q).length >= 3 && squash(q) === squash(label)) return true;
  const a = words(q), b = new Set(words(label));
  if (a.length < 3 || !b.size) return false;
  return a.filter(w => b.has(w)).length / a.length >= 0.7;
}

// "7. yes 8. yes" answering Muse's numbered questions → one line per answer,
// each with its question: "Are you legally authorized to work…? yes".
export function expandAnswers(message, assistantText) {
  const qs = new Map([...String(assistantText || "").matchAll(/^\s*(\d{1,2})[.)]\s*\**\s*([^\n]*?\?)/gm)].map(m => [m[1], m[2].replace(/\*/g, "").trim()]));
  if (!qs.size) return [];
  return [...String(message || "").matchAll(/(?:^|\s)(\d{1,2})[.):]\s*([^\n]+?)(?=\s+\d{1,2}[.):]\s|\s*$|\n)/g)]
    .filter(m => qs.has(m[1])).map(m => `${qs.get(m[1])} ${m[2].trim()}`);
}
export const answersNumbered = (message, assistantText) => expandAnswers(message, assistantText).length > 0 && /^\s*\d{1,2}[.):]\s*\S/.test(String(message || ""));

// Greenhouse's newer forms: a "*" in the label marks a required field, and
// each dropdown comes with a hidden, unlabeled required input right after it
// (Dec 15, Conviva: five nameless "required" fields). Mark the labeled field
// required and drop its hidden twin.
export function tidyFields(form) {
  if (!form || !Array.isArray(form.fields)) return form;
  const twin = (g, prev) => !String(g.label || "").trim() && g.required && g.type === "input" && !g.value && prev && prev.label && prev.type !== "file";
  const fields = form.fields;
  const hasTwins = fields.some((f, i) => twin(f, fields[i - 1]));
  const out = [];
  for (const f of form.fields) {
    const label = String(f.label || "");
    const g = /\*\s*$/.test(label) ? { ...f, label: label.replace(/\s*\*\s*$/, ""), required: true } : f;
    const prev = out[out.length - 1];
    if (twin(g, prev)) { out[out.length - 1] = { ...prev, required: true, chosen: false }; continue; }
    out.push(g);
  }
  // react-select renders the hidden twin only while nothing is picked: a
  // required dropdown without one has a choice even when the extension (before
  // 0.9.1) reads its input as empty.
  if (hasTwins) for (let i = 0; i < out.length; i++) {
    const f = out[i];
    if (f.autocomplete && f.required && !f.value && f.chosen !== false) out[i] = { ...f, chosen: true };
    if (out[i].chosen === false) { const { chosen, ...rest } = out[i]; out[i] = rest; }
  }
  return { ...form, fields: out };
}

// "If you selected “other” above, please share the source", "If yes, please
// explain": required on the form, but only when the answer before it says so.
export const ONLY_IF = /^\s*if\s+(?:(?:you(?:'ve| have)?\s+)?(?:selected|chose|chosen|picked|answered|marked|checked|said)\s+|(?:so|applicable|not applicable)\b|(?=["'“‘]?(?:yes|no|other)\b))["'“‘]?(other|yes|no)?/i;
export const isFollowUp = q => ONLY_IF.test(q?.label || "");

// A box whose suggestions the site looks up as you type: location, school.
export const typeAndPick = f => !!f && /^type, then pick/.test(f.autocomplete || "") && !f.options?.length;
