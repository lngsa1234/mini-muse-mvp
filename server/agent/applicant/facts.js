/*
 * The applicant's standard answers, from facts Muse actually has: the résumés
 * in the Library and what the user told Muse (memory). Code fills these, not
 * the model, which typed "[Your Email]" into Email and skipped postal code,
 * work authorization, sponsorship and the agreement on a Toast application.
 *
 *   applicantFacts({ resumes, memory }) -> { full, first, last, email, phone,
 *     city, postal, linkedin, github, website, authorized, sponsorship }
 *   answerFor(field, facts) -> the value to fill, or null (leave it / ask)
 */

import { cleanProfile, withoutLinks } from "../../../public/js/features/jobs/profile.js";
import { ANSWER_PREFIX, savedAnswers, ELSEWHERE } from "../memory/saved-answers.js";
import { DELEGATE, sameQuestion } from "../forms/fields.js";

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const POSTAL = /\b\d{5}(?:-\d{4})?\b/;
const CITY = /\b([A-Z][a-zA-Z.]+(?:[ -][A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\b/;
const LINKEDIN = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?/i;
const GITHUB = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/?/i;

const lines = text => String(text || "").split("\n").map(l => l.replace(/^#+\s*/, "").trim()).filter(Boolean);
const first = (texts, re) => { for (const t of texts) { const m = String(t || "").match(re); if (m) return m; } return null; };

// The right to work in the US, only from a plain statement about the user
// ("I have a green card", "US citizen"). "I do not have a green card", "my
// green card application is pending" and "my wife is a citizen" used to count
// as yes, which answered a legal question falsely. Anything unclear, or a
// statement that says otherwise, is null: Muse asks.
const STATUS = /\bgreen card\b|\bpermanent resident\b|\bu\.?s\.? citizen\b|\bcitizen of the (?:us|u\.s\.|united states)\b|\bauthori[sz]ed to work\b/i;
const HAS_STATUS = /^(?:(?:yes|and|but|also|well|so)\b\s*)?(?:(?:i|the user|user)\b\s*)?(?:['’]m|am|is|['’]ve(?: got)?|have|has|hold|holds)?\s*(?:already |currently |legally )*(?:an? |the )?(?:valid |lawful |legal |naturali[sz]ed )?(?:(?:us|u\.s\.?|united states)\s+)?(?:green card(?: holder)?|permanent resident|citizen(?: of the (?:us|u\.s\.|united states))?|authori[sz]ed to work in the (?:us|u\.s\.|united states))\b(.*)$/i;
const UNSURE = /n['’]t\b|\b(?:not|no|never|without|pending|appl(?:y|ied|ying|ication)|waiting|expect\w*|hop(?:e|ing)|until|unless|if|when|once|soon|process\w*|interview|former|expired?|expir\w*|lost|only|but)\b/i;
export function workStatus(told, resumes = []) {
  const split = t => String(t || "").split(/[\n;|·•]|,(?=\s)|[.!](?=\s|$)(?<!\bU\.S\.)|\band\b/i).map(x => x.trim()).filter(Boolean);
  const mine = told.flatMap(t => String(t).split("\n")).filter(l => !/\?/.test(l));
  const visa = mine.some(t => /\b(?:need|needs|require|requires) (?:visa |work |employment )?sponsorship\b|\bon (?:an? )?(?:h-?1b|opt|cpt|l-?1|tn)\b/i.test(t) && !/n['’]t (?:need|require)|\b(?:not|never|no longer) (?:need|require)/i.test(t));
  if (visa) return { authorized: null, sponsorship: true };
  const about = mine.filter(t => STATUS.test(t));
  const unclear = about.flatMap(split).filter(x => STATUS.test(x)).some(x => { const m = x.match(HAS_STATUS); return !m || UNSURE.test(x); });
  if (unclear) return { authorized: null, sponsorship: null };
  const lines = [...about, ...resumes.flatMap(r => String(r).split("\n")).filter(l => STATUS.test(l))].flatMap(split);
  const has = lines.filter(x => { const m = x.match(HAS_STATUS); return m && !UNSURE.test(x); });
  if (!has.length) return { authorized: null, sponsorship: null };
  // "Authorized to work" alone (a work permit, say) doesn't rule out sponsorship later.
  return { authorized: true, sponsorship: has.some(x => /green card|permanent resident|citizen/i.test(x)) ? false : null };
}

// said: the user's own recent chat messages ("enter Bloomfield Hills, MI 48301",
// "I have a green card"), which memory may have saved only in part.
export function applicantFacts({ resumes = [], memory = [], said = [], profile = null } = {}) {
  const facts = (memory || []).map(f => (typeof f === "string" ? f : f?.fact || "")).filter(Boolean);
  const userSaid = (said || []).map(String).filter(Boolean).reverse();  // newest first
  const cityZip = first(userSaid, /\b([A-Z][a-zA-Z.]+(?:[ -][A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b/);
  const headers = resumes.map(r => withoutLinks(lines(r).slice(0, 6).join("\n")));
  const name = resumes.map(r => lines(r)[0] || "").find(n => /^[\p{L}][\p{L} .'-]{1,40}$/u.test(n) && !/^[A-Z\s]{4,}$/.test(n)) || "";
  const parts = name.split(/\s+/);
  // Where the user lives now: what they told Muse beats the résumé's header.
  const told = cityZip || first(facts.filter(f => /\b(?:located|live|lives|living|based|moved|home)\b/i.test(f)), CITY);
  const city = told || first(headers, CITY);
  const postal = (cityZip ? [cityZip[3]] : null) || first(facts.filter(f => /\b(?:located|live|lives|based|zip|postal|address)\b/i.test(f)), POSTAL) || first(headers, POSTAL);
  const status = workStatus([...facts.filter(f => !f.startsWith(ANSWER_PREFIX)), ...userSaid], resumes);
  // Answers the user gave to Muse's questions ("Are you legally authorized…? yes"),
  // newest first. expandAnswers turns "7. yes 8. yes" into these lines.
  const answers = [
    ...userSaid.flatMap(t => String(t).split("\n")).map(l => l.match(/^\s*(.{3,}?\?)\**\s*(?:\(yes\/no\))?\s*:?\s*(\S.*)$/i)).filter(Boolean).map(m => ({ q: m[1].replace(/\*/g, "").trim(), a: m[2].trim() })),
    // Answers saved from earlier applications: asked once, never again.
    ...savedAnswers(memory)
  ];
  const us = /,\s*[A-Z]{2}$/.test(cleanProfile(profile).city || "") || (cityZip && /^[A-Z]{2}$/.test(cityZip[2])) || (city && /^[A-Z]{2}$/.test(city[2]));
  // What the user set in Settings → Application profile beats anything read
  // from a résumé or a chat.
  const own = cleanProfile(profile), names = own.full ? own.full.split(" ") : parts;
  const ownYes = k => own[k] ? own[k] === "yes" : null;
  return {
    answers,
    ...(Object.keys(own).length ? { profile: own } : {}),
    country: us ? "United States" : "",
    full: own.full || name, first: names[0] || "", last: names.length > 1 ? names[names.length - 1] : "",
    email: own.email || first([...headers, ...facts, ...resumes], EMAIL)?.[0] || "",
    phone: own.phone || first([...headers, ...facts], PHONE)?.[0] || "",
    city: own.city || (city ? `${city[1]}, ${city[2]}` : ""),
    postal: own.postal || postal?.[0] || "",
    linkedin: own.linkedin || first([...resumes, ...facts], LINKEDIN)?.[0] || "",
    github: own.github || first([...resumes, ...facts], GITHUB)?.[0] || "",
    authorized: ownYes("authorized") ?? status.authorized,
    sponsorship: ownYes("sponsorship") ?? status.sponsorship
  };
}

const has = (f, re) => re.test(`${f.label || ""} ${f.selector || ""}`);
const optionLike = (f, re) => (f.options || []).find(o => re.test(o.label || o.value || ""))?.label || null;
const yesNo = (f, yes) => f.options ? optionLike(f, yes ? /^\s*yes\b/i : /^\s*no\b/i) : (yes ? "Yes" : "No");
function legalAnswer(f, facts) {
  const label = String(f.label || "");
  const work = has(f, /authori[sz]ed to work|authori[sz]ation to work|work authori[sz]ation|legally (?:authori[sz]ed|eligible)|eligib\w* to work|right to work/i);
  if (!work && !has(f, /sponsor/i)) return undefined;
  // The profile is about the US.
  if (ELSEWHERE.test(label) && !/\b(?:united states|u\.?s\.?a?)\b/i.test(label)) return null;
  // "Which describes your status?" wants more than yes or no.
  if (/^\s*(?:what|which|please (?:describe|explain|specify))\b/i.test(label)) return null;
  // "Can you work without sponsorship?" is yes only when both are known.
  if (/without\b[^?]{0,40}\bsponsor/i.test(label)) return facts.sponsorship === true ? yesNo(f, false) : facts.authorized === true && facts.sponsorship === false ? yesNo(f, true) : null;
  const known = work ? facts.authorized : facts.sponsorship;
  return known == null ? null : yesNo(f, known);
}

// "$200k", "around 200,000" -> "200000", for a number field.
const amount = v => { const m = String(v).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k\b)?/i); return m ? String(Math.round(Number(m[1]) * (m[2] ? 1000 : 1))) : null; };

// Salary, dates, relocation and on-site, from the profile only.
function profileAnswer(f, p) {
  const label = String(f.label || ""), pick = v => !v ? null : f.options ? optionFor(f, v) : v;
  if (/\b(?:current|previous|last)\b[^?]*\b(?:salary|compensation)\b/i.test(label)) return null;
  if (/\bsalary|compensation\b|\bpay (?:expectation|range|requirement)|expected pay\b/i.test(label)) {
    if (!p.salary || f.type === "checkbox") return null;
    return f.type === "number" ? amount(p.salary) : pick(p.salary);
  }
  if (/\bnotice period\b/i.test(label)) return pick(p.notice);
  if (/\b(?:start date|earliest start|available to start|when (?:can|could) you start|date available)\b/i.test(label)) return f.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(p.start || "") ? null : pick(p.start);
  const yn = v => (v ? yesNo(f, v === "yes") : null);
  if (f.type !== "checkbox" && /\brelocat/i.test(label) && !/\bassistance\b/i.test(label)) return yn(p.relocate);
  if (f.type !== "checkbox" && /\bon-?\s?site\b|\bin[- ](?:the )?office\b/i.test(label)) {
    if (p.onsite !== "yes") return yn(p.onsite);
    // On-site in another city also means moving there.
    const place = label.match(/\b(?:in|at|from) (?:our |the )?([A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)*)/)?.[1];
    return !place || (p.city || "").toLowerCase().includes(place.toLowerCase()) || p.relocate === "yes" ? yn("yes") : null;
  }
  if (/\b(?:website|portfolio)\b/i.test(label)) return pick(p.website);
  return null;
}

// The value for one form field, or null when Muse has no fact for it.
export function answerFor(field, facts) {
  const f = field;
  if (f.sensitive || f.type === "file") return null;
  // The site's own job search box ("Search by location") isn't part of the application.
  if (has(f, /search|keyword|filter/i)) return null;
  const label = String(f.label || ""), p = facts.profile || {};
  const legal = legalAnswer(f, facts);
  // Set in the profile: that is the answer, whatever an older chat says.
  if (legal !== undefined && (p.authorized || p.sponsorship) && legal !== null) return legal;
  const said = (facts.answers || []).filter(x => sameQuestion(x.q, label) && !DELEGATE.test(x.a));
  const use = x => /^(?:yes|y|yeah|yep|sure)\b/i.test(x.a) ? yesNo(f, true) : /^(?:no|n|nope)\b/i.test(x.a) ? yesNo(f, false) : (f.options ? optionFor(f, x.a) || x.a : f.type === "number" ? amount(x.a) || x.a : x.a);
  // The user's own answer to this question in this chat, then the profile, then
  // answers saved from earlier applications.
  const now = said.find(x => !x.saved);
  if (now) return use(now);
  const own = legal === undefined ? profileAnswer(f, p) : null;
  if (own) return own;
  if (said.length) return use(said[0]);
  if (legal !== undefined) return legal;
  if (has(f, /\bgender\b|\brace\b|ethnicit|hispanic|latino|veteran|disabilit|sexual orientation|transgender|pronoun/i))
    return f.options ? optionLike(f, /decline|prefer not|don'?t wish|do not wish|choose not|not to (?:say|answer|disclose)|rather not/i) : null;
  if (f.type === "checkbox" && has(f, /\bagree|acknowledg|consent|certif|privacy|terms|attest|i understand/i)) return "true";
  if (f.options && has(f, /\bagree|acknowledg|consent|certif|privacy|terms/i)) return optionLike(f, /\bagree|\byes\b|acknowledg|accept|confirm/i);
  // "Please review the following:" with one choice, "I have read and
  // acknowledge the Candidate Privacy Notice": the only answer is to acknowledge.
  { const real = (f.options || []).filter(o => String(o.label || "").trim() && !/^(?:select|choose|please select|--)/i.test(o.label));
    if (real.length && real.length <= 2 && real.every(o => /\bagree|acknowledg|\bi (?:have )?read|understand|accept|consent|certify|confirm/i.test(o.label))) return real[0].label; }
  if (has(f, /postal|zip/i)) return facts.postal || null;
  if (has(f, /^\s*country\b|#country\b/i)) return facts.country || null;
  if (has(f, /first[\s_-]*name|given[\s_-]*name|legal first/i)) return facts.first || null;
  if (has(f, /last[\s_-]*name|family[\s_-]*name|surname|legal last/i)) return facts.last || null;
  if (has(f, /\bfull[\s_-]*name|^\s*name\b|legal name/i)) return facts.full || null;
  if (has(f, /e-?mail/i)) return facts.email || null;
  if (has(f, /phone|mobile|cell/i)) return facts.phone || null;
  if (has(f, /linkedin/i)) return facts.linkedin || null;
  if (has(f, /github/i)) return facts.github || null;
  // "Can you work on-site in Foster City?" isn't asking where the user lives.
  if (/\bon-?\s?site\b|\boffice\b|\brelocat|\bcommut|^\s*(?:can|are|will|would|do) you\b/i.test(label)) return null;
  if (has(f, /\blocation\b|\bcity\b|where (?:are you|do you) (?:located|live|based)/i)) return facts.city || null;
  return null;
}

// The field's option that says the same as `answer` ("$200k" → "$200k-$250k").
function optionFor(f, answer) {
  const norm = t => String(t || "").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!,;:]+$/, "");
  const a = norm(answer), opts = (f.options || []).map(o => o.label || o.value).filter(Boolean);
  return opts.find(o => norm(o) === a) || opts.find(o => norm(o).startsWith(a)) || opts.find(o => a.length >= 3 && norm(o).includes(a)) || null;
}
