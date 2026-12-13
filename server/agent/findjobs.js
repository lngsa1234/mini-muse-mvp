/*
 * find_jobs: the whole job search in one deterministic pipeline.
 * ---------------------------------------------------------------------------
 * On Dec 13 gpt-4o-mini, told the procedure in prose, searched a bare
 * "Product Manager" once, scored 8 unrelated postings one after another and
 * asked the user what to do. The procedure now lives here; the model only
 * chooses the themes.
 *
 *   1. search      one discovery search per theme (titles × domains), in parallel
 *   2. filter      drop postings whose title isn't a product role, and prefer
 *                  ones whose title or snippet mentions a theme's domain, so no
 *                  model call is spent on an observability or health job
 *   3. score       up to MAX_SCORE postings with score_fit's scorer, in parallel
 *   4. rank        rankJobs (fits first, deadlines within two weeks first, …)
 *   5. broaden     fewer than 3 good fits: once more with adjacent titles and a
 *                  longer window, scoring only what's new, then rank again
 *
 * deps: { search({ keywords, location, days }) -> { jobs, errors? },
 *         score({ company, role, url, snippet }) -> fit (buildFit's shape),
 *         now }  — injected so tests and evals run this exact code.
 */
import { rankJobs } from "./jobrank.js";

export const MAX_SCORE = 8;
const MIN_GOOD = 3;
const STOP = new Set(["and", "or", "the", "of", "for", "a", "an", "in", "to", "with", "&", "senior", "staff", "principal", "lead", "product", "manager", "pm"]);
const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9+#]+/).filter(Boolean);
// Product roles only: "Senior Product Manager", "Product Lead", "Group PM", "Head of Product".
const PRODUCT_ROLE = /\b(product (?:manager|lead|owner|director)|head of product|director of product|vp,? product|group pm|\bpm\b)/i;

// Validate and normalize the model's themes. Returns { themes, problems }.
export function normThemes(themes) {
  const list = Array.isArray(themes) ? themes : [];
  const problems = [];
  if (!list.length) problems.push("Give 1-3 themes, each { titles: [1-2 job titles at the user's level], domains: [1-3 domain words from the résumé and what you know about the user] }.");
  if (list.length > 3) problems.push("At most 3 themes.");
  const out = list.slice(0, 3).map((t, i) => {
    const titles = (Array.isArray(t?.titles) ? t.titles : [t?.titles]).map(x => String(x || "").trim()).filter(Boolean).slice(0, 2);
    const domains = (Array.isArray(t?.domains) ? t.domains : [t?.domains]).map(x => String(x || "").trim()).filter(Boolean).slice(0, 3);
    if (!titles.length) problems.push(`Theme ${i + 1} has no titles.`);
    if (!domains.length) problems.push(`Theme ${i + 1} (${titles.join(", ") || "?"}) has no domains: a bare title finds jobs in any field. Add the domains the user is strong in or heading toward (e.g. "applied AI", "connected vehicle").`);
    return { titles, domains };
  });
  return { themes: out, problems };
}

// One theme's discovery keywords: each title with each domain, at most 3 phrases.
export const themeKeywords = (t, broaden = false) => {
  const titles = broaden ? [...new Set([...t.titles, ...adjacentTitles(t.titles)])] : t.titles;
  const phrases = [];
  for (const d of t.domains) for (const ti of titles) phrases.push(`${ti} ${d}`);
  return [...new Set(phrases)].slice(0, 3).join(", ");
};

// Adjacent titles for broadening (same level, different names).
export function adjacentTitles(titles) {
  const t = titles.join(" ").toLowerCase();
  const out = [];
  if (/product manager/.test(t)) out.push(/senior|sr/.test(t) ? "Principal Product Manager" : "Senior Product Manager", "Product Lead");
  if (/product lead|group/.test(t)) out.push("Group Product Manager");
  return out.filter(x => !titles.some(y => y.toLowerCase() === x.toLowerCase()));
}

// Keep product roles; rank by how many theme domain words the title and snippet
// mention. Returns the postings worth a model call, best first.
export function prefilter(postings, themes, limit = MAX_SCORE) {
  const domainWords = new Set(themes.flatMap(t => t.domains.flatMap(words)).filter(w => !STOP.has(w) && w.length > 1));
  const seen = new Set();
  const scored = [];
  for (const p of postings) {
    const key = p.url || `${p.company}|${p.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!PRODUCT_ROLE.test(p.title || "")) continue;
    const inTitle = words(p.title).filter(w => domainWords.has(w)).length;
    const inSnippet = words(p.snippet).filter(w => domainWords.has(w)).length;
    scored.push({ p, rel: inTitle * 3 + Math.min(inSnippet, 5) });
  }
  scored.sort((a, b) => b.rel - a.rel);
  const relevant = scored.filter(x => x.rel > 0);
  // Prefer on-theme postings; fill up with the rest only if there are too few.
  const pick = relevant.length >= 4 ? relevant : [...relevant, ...scored.filter(x => x.rel === 0)];
  return { keep: pick.slice(0, limit).map(x => x.p), offTheme: scored.length - relevant.length, dropped: postings.length - scored.length };
}

export async function findJobs({ themes, location, days = 30 }, deps) {
  const { themes: list, problems } = normThemes(themes);
  if (problems.length) throw new Error(problems.join(" "));
  const loc = String(location || "").trim() || "remote";
  const errors = [];
  const allPostings = [], scored = [], scoredKeys = new Set();

  async function round(broaden) {
    const searches = await Promise.all(list.map(t => deps.search({ keywords: themeKeywords(t, broaden), location: loc, days: broaden ? Math.max(days, 60) : days })
      .then(r => { if (r?.errors?.length) errors.push(...r.errors); return r?.jobs || []; })
      .catch(e => { errors.push(e.message || String(e)); return []; })));
    const found = searches.flat();
    allPostings.push(...found);
    const fresh = found.filter(p => !scoredKeys.has(p.url || `${p.company}|${p.title}`));
    const { keep, offTheme, dropped } = prefilter(fresh, list);
    const fits = await Promise.all(keep.map(p => deps.score({ company: p.company, role: p.title, url: p.url, snippet: p.snippet })
      .then(fit => ({ p, fit })).catch(e => { errors.push(`${p.company}: ${e.message || e}`); return null; })));
    for (const x of fits.filter(Boolean)) {
      scoredKeys.add(x.p.url || `${x.p.company}|${x.p.title}`);
      scored.push({ company: x.p.company, role: x.p.title, url: x.p.url, overall: x.fit.overall, verdict: x.fit.verdict, dealbreakers: (x.fit.dealbreakers || []).length, facts: x.fit.facts, summary: x.fit.summary });
    }
    return { found: found.length, scored: fits.filter(Boolean).length, offTheme, dropped };
  }

  const first = await round(false);
  let ranked = rankJobs(scored, allPostings, deps.now);
  let second = null;
  if (ranked.good < MIN_GOOD) {
    second = await round(true);
    ranked = rankJobs(scored, allPostings, deps.now);
  }
  const good = ranked.good;
  return {
    themes: list.map(t => themeKeywords(t)),
    location: loc,
    searched: { postings: first.found + (second?.found || 0), scored: scored.length, skipped_off_theme: first.offTheme + (second?.offTheme || 0), skipped_not_product: first.dropped + (second?.dropped || 0) },
    broadened: !!second,
    ranked: ranked.ranked.slice(0, 8),
    closed: ranked.closed,
    good,
    scored,
    ...(errors.length ? { errors: errors.slice(0, 5) } : {}),
    next: good
      ? `Present the ${Math.min(good, 5)} best fits as a numbered, ranked shortlist with links, one line each (fit, pay, deadline, remote, posting age), the closing-soon ones first, and save them with track_application (status saved). Then ask which ones to apply to ("reply with the numbers") — don't tailor résumés before the user picks: tailoring is a model call and a Library document per job, wasted on jobs they skip. One exception: a strong fit that closes within 7 days — offer to start its tailored résumé right away, and still ask. After they pick, write tailored résumés for those jobs with tailor_resume (pass goal_id), then preview before submitting anything.`

      : "No good fits even after broadening. Tell the user plainly what you searched (the themes) and why the results were weak (the most common reasons), and propose 1-2 different themes to try — don't list the weak jobs."
  };
}
