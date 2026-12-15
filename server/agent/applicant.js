/*
 * The applicant's standard answers, from facts Muse actually has: the résumés
 * in the Library and what the user told Muse (memory). Code fills these, not
 * the model, which typed "[Your Email]" into Email and skipped postal code,
 * work authorization, sponsorship and the agreement on a Toast application.
 *
 *   applicantFacts({ resumes, memory }) -> { full, first, last, email, phone,
 *     city, postal, linkedin, github, website, authorized, sponsorship }
 *   answerFor(field, facts) -> the value to fill, or null (leave it / ask)
 *   isPlaceholder(value)    -> "[Your Email]", "your phone", "example.com"…
 */

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const POSTAL = /\b\d{5}(?:-\d{4})?\b/;
const CITY = /\b([A-Z][a-zA-Z.]+(?:[ -][A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\b/;
const LINKEDIN = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?/i;
const GITHUB = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/?/i;

export const isPlaceholder = value => /^\s*[[{<].*[\]}>]\s*$|\byour (?:full |legal |first |last )?(?:name|email|e-mail|phone|number|address|city|zip|postal|location)\b|@example\.(?:com|org)\b|\bxxx+\b|^\s*(?:n\/?a|tbd|todo|placeholder)\s*$/i.test(String(value ?? ""));

const lines = text => String(text || "").split("\n").map(l => l.replace(/^#+\s*/, "").trim()).filter(Boolean);
const first = (texts, re) => { for (const t of texts) { const m = String(t || "").match(re); if (m) return m; } return null; };

// said: the user's own recent chat messages ("enter Bloomfield Hills, MI 48301",
// "I have a green card"), which memory may have saved only in part.
export function applicantFacts({ resumes = [], memory = [], said = [] } = {}) {
  const facts = (memory || []).map(f => (typeof f === "string" ? f : f?.fact || "")).filter(Boolean);
  const userSaid = (said || []).map(String).filter(Boolean).reverse();  // newest first
  const cityZip = first(userSaid, /\b([A-Z][a-zA-Z.]+(?:[ -][A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b/);
  const headers = resumes.map(r => lines(r).slice(0, 6).join("\n"));
  const name = resumes.map(r => lines(r)[0] || "").find(n => /^[\p{L}][\p{L} .'-]{1,40}$/u.test(n) && !/^[A-Z\s]{4,}$/.test(n)) || "";
  const parts = name.split(/\s+/);
  // Where the user lives now: what they told Muse beats the résumé's header.
  const told = cityZip || first(facts.filter(f => /\b(?:located|live|lives|living|based|moved|home)\b/i.test(f)), CITY);
  const city = told || first(headers, CITY);
  const postal = (cityZip ? [cityZip[3]] : null) || first(facts.filter(f => /\b(?:located|live|lives|based|zip|postal|address)\b/i.test(f)), POSTAL) || first(headers, POSTAL);
  const everything = [...facts, ...userSaid, ...resumes].join("\n");
  const authorizedYes = /\bgreen card\b|\bpermanent resident\b|\bu\.?s\.? citizen\b|\bcitizen of the (?:us|united states)\b|\bauthori[sz]ed to work in the (?:us|united states)\b/i.test(everything);
  const needsVisa = /\b(?:i |will )?(?:need|needs|require|requires) (?:visa )?sponsorship\b|\bon (?:an? )?h-?1b\b/i.test([...facts, ...userSaid].join("\n")) && !/\b(?:don'?t|do not|won'?t|will not|never) (?:need|require)/i.test([...facts, ...userSaid].join("\n"));
  return {
    full: name, first: parts[0] || "", last: parts.length > 1 ? parts[parts.length - 1] : "",
    email: first([...headers, ...facts, ...resumes], EMAIL)?.[0] || "",
    phone: first([...headers, ...facts], PHONE)?.[0] || "",
    city: city ? `${city[1]}, ${city[2]}` : "",
    postal: postal?.[0] || "",
    linkedin: first([...resumes, ...facts], LINKEDIN)?.[0] || "",
    github: first([...resumes, ...facts], GITHUB)?.[0] || "",
    authorized: needsVisa ? null : authorizedYes ? true : null,
    sponsorship: needsVisa ? true : authorizedYes ? false : null
  };
}

const has = (f, re) => re.test(`${f.label || ""} ${f.selector || ""}`);
const optionLike = (f, re) => (f.options || []).find(o => re.test(o.label || o.value || ""))?.label || null;
const yesNo = (f, yes) => f.options ? optionLike(f, yes ? /^\s*yes\b/i : /^\s*no\b/i) : (yes ? "Yes" : "No");

// The value for one form field, or null when Muse has no fact for it.
export function answerFor(field, facts) {
  const f = field;
  if (f.sensitive || f.type === "file") return null;
  // The site's own job search box ("Search by location") isn't part of the application.
  if (has(f, /search|keyword|filter/i)) return null;
  // Questions first: their labels mention names and emails too.
  if (has(f, /authori[sz]ed to work|legally (?:authori[sz]ed|eligible)|eligib\w* to work|right to work/i)) return facts.authorized == null ? null : yesNo(f, facts.authorized);
  if (has(f, /sponsor/i)) return facts.sponsorship == null ? null : yesNo(f, facts.sponsorship);
  if (has(f, /\bgender\b|\brace\b|ethnicit|hispanic|latino|veteran|disabilit|sexual orientation|transgender|pronoun/i))
    return f.options ? optionLike(f, /decline|prefer not|don'?t wish|do not wish|choose not|not to (?:say|answer|disclose)|rather not/i) : null;
  if (f.type === "checkbox" && has(f, /\bagree|acknowledg|consent|certif|privacy|terms|attest|i understand/i)) return "true";
  if (f.options && has(f, /\bagree|acknowledg|consent|certif|privacy|terms/i)) return optionLike(f, /\bagree|\byes\b|acknowledg|accept|confirm/i);
  if (has(f, /postal|zip/i)) return facts.postal || null;
  if (has(f, /first[\s_-]*name|given[\s_-]*name|legal first/i)) return facts.first || null;
  if (has(f, /last[\s_-]*name|family[\s_-]*name|surname|legal last/i)) return facts.last || null;
  if (has(f, /\bfull[\s_-]*name|^\s*name\b|legal name/i)) return facts.full || null;
  if (has(f, /e-?mail/i)) return facts.email || null;
  if (has(f, /phone|mobile|cell/i)) return facts.phone || null;
  if (has(f, /linkedin/i)) return facts.linkedin || null;
  if (has(f, /github/i)) return facts.github || null;
  if (has(f, /\blocation\b|\bcity\b|where (?:are you|do you) (?:located|live|based)/i)) return facts.city || null;
  return null;
}

// Is a form field still unanswered (empty, or holding a placeholder)?
export const unanswered = f => !(f.attached || f.checked || (String(f.value || "").trim() && !isPlaceholder(f.value)));
