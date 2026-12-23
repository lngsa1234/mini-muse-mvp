/*
 * Which company the user means.
 *
 * Dec 23: "please submit application to samara" (Samsara) matched nothing, so
 * Muse carried on with the last application, and the user sent Tekmetric's.
 * Then "I just submitted to samara not tekmetirc" was read as Tekmetric, and
 * "I'm talking about samara, why are you mentioning Motive" as Motive.
 *
 *  - a misspelled company Muse knows is read as that company;
 *  - "not X", "instead of X", "mentioning X" name the company they DON'T mean;
 *  - a company Muse doesn't know is never replaced by another application.
 */
const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Edits between two words; swapping two neighbours counts as one.
export function edits(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// The companies this chat and the tracker are about.
export const tailoredFor = doc => { const m = String(doc?.title || "").match(/^R[ée]sum[ée]\s*[—–]\s*([^·]+?)\s*·\s*(.+)$/); return m ? { company: m[1].trim(), role: m[2].trim() } : null; };
export function knownCompanies(chat, goals, docs) {
  const out = new Map(), add = c => { const k = n(c); if (k.length >= 3 && !out.has(k)) out.set(k, String(c).trim()); };
  for (const g of goals || []) for (const a of g.applications || []) add(a.company);
  // One Muse wrote a résumé for ("Résumé — Toast · …") may be on no tracker.
  for (const d of docs || []) add(tailoredFor(d)?.company);
  for (const m of chat || []) if (m.role === "assistant") {
    add(m.applyingTo?.company);
    for (const [, label] of String(m.text || "").matchAll(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g)) add(label.match(/^.+\s+(?:at|@)\s+(.+)$/)?.[1]);
  }
  return [...out.values()];
}

// The message with misspelled known companies spelled right. Links and email
// addresses are left alone; short names must be exact.
export function fixNames(text, companies) {
  const known = (companies || []).map(c => [c, n(c)]).filter(([, k]) => k.length >= 5);
  if (!known.length) return String(text || "");
  return String(text || "").split(/(\s+)/).map(part => {
    if (/[@/]|\w\.\w/.test(part)) return part;
    return part.replace(/[A-Za-z][A-Za-z0-9]{4,}/g, w => {
      const k = w.toLowerCase();
      if (known.some(([, c]) => c === k || c.includes(k))) return w;
      const near = known.filter(([, c]) => c[0] === k[0] && edits(k, c) <= (c.length >= 8 ? 2 : 1));
      return near.length === 1 ? near[0][0] : w;
    });
  }).join("");
}

// The companies a message says it is not about.
export const rejected = (text, companies) => (companies || []).filter(c => new RegExp(`\\b(?:not|instead of|rather than|mention(?:ed|ing)?(?: about)?)\\s+(?:to\\s+|for\\s+|the\\s+)?${esc(c)}\\b`, "i").test(String(text || "")));
export function withoutRejected(text, companies) {
  let t = String(text || "");
  for (const c of rejected(t, companies)) t = t.replace(new RegExp(`\\b${esc(c)}\\b`, "gi"), "");
  return t;
}

// "apply to Foo": Foo, when Muse knows no such company. "" for "apply to it",
// "submit to the first one", a link, or a company it knows.
const NOT_A_NAME = /^(?:it|this|that|them|these|those|all|both|any|each|every|one|first|second|third|fourth|fifth|last|top|another|next|other|others|jobs?|positions?|roles?|postings?|openings?|company|companies|employers?|my|your|you|me|us|more|some|few|a|an|the|number|no|be|see|get|do|make|finish|complete|continue|proceed|work|help|start|find|ones?|same|new|right|correct|remote|here|there|site|website|senior|staff|principal|lead|product|software|project|program|\d+)$/i;
export function unknownCompany(text, companies) {
  const t = String(text || "");
  if (/https?:\/\//i.test(t) || (companies || []).some(c => n(t).includes(n(c)))) return "";
  const m = t.match(/\b(?:re-?)?(?:apply|submit|send)(?:\s+(?:the|my|an?|it|again|job|application|please))*\s+(?:to|at|with)\s+(?:the\s+)?([A-Za-z][\w&'-]*)/i);
  return m && !NOT_A_NAME.test(m[1]) ? m[1] : "";
}
