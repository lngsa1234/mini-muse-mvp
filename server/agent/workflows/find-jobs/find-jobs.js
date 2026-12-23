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
 *   3. score       up to MAX_SCORE postings with score_fit's scorer, in parallel,
 *                  shared between the themes; a posting that can't be read, is
 *                  closed, or isn't the company type asked for is replaced once
 *   4. rank        rankJobs (fits first, deadlines within two weeks first, …)
 *   5. broaden     fewer than 3 good fits: once more with adjacent titles and a
 *                  longer window, scoring only what's new, then rank again
 *
 * company: "startup" keeps only companies not known to be established.
 *
 * deps: { search({ keywords, location, days, company }) -> { jobs, errors? },
 *         score({ company, role, url, snippet }) -> fit (buildFit's shape),
 *         decided(posting) -> true for a job already applied to or not wanted,
 *         now }  — injected so tests and evals run this exact code.
 */
import { rankJobs } from "./rank.js";

export const MAX_SCORE = 8;
const MIN_GOOD = 3;
const STOP = new Set(["and", "or", "the", "of", "for", "a", "an", "in", "to", "with", "&", "senior", "staff", "principal", "lead", "product", "manager", "pm"]);
const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9+#]+/).filter(Boolean);
// Product roles only: "Senior Product Manager", "Product Lead", "Group PM", "Head of Product".
const PRODUCT_ROLE = /\b(product (?:manager|lead|owner|director)|head of product|director of product|vp,? product|group pm|\bpm\b)/i;

// Which titles count: product roles, plus any other role a theme names ("AI
// Engineer"). Those used to be searched for and then all dropped here (Dec 13:
// 110 of 150 postings).
const LEVEL = new Set(["senior", "sr", "staff", "principal", "lead", "group", "junior", "associate"]);
function roleTest(themes) {
  const others = themes.flatMap(t => t.titles).filter(t => !PRODUCT_ROLE.test(t)).map(t => words(t).filter(w => !LEVEL.has(w))).filter(w => w.length);
  return title => { const has = new Set(words(title)); return PRODUCT_ROLE.test(title || "") || others.some(o => o.every(w => has.has(w))); };
}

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

// One theme's discovery keywords, at most 3 phrases: every domain with the first
// title before any second title. Broadening pairs each domain with an adjacent title.
export const themeKeywords = (t, broaden = false) => {
  const near = broaden ? adjacentTitles(t.titles) : [];
  const phrases = near.length ? Array.from({ length: Math.max(near.length, t.domains.length) }, (_, i) => `${near[i % near.length]} ${t.domains[i % t.domains.length]}`) : [];
  for (const ti of t.titles) for (const d of t.domains) phrases.push(`${ti} ${d}`);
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
const MAX_PER_COMPANY = 2;
export function prefilter(postings, themes, limit = MAX_SCORE) {
  const isRole = roleTest(themes);
  const domainWords = new Set(themes.flatMap(t => t.domains.flatMap(words)).filter(w => !STOP.has(w) && w.length > 1));
  const seen = new Set();
  const scored = [];
  for (const p of postings) {
    const key = p.url || `${p.company}|${p.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isRole(p.title)) continue;
    const inTitle = words(p.title).filter(w => domainWords.has(w)).length;
    const inSnippet = words(p.snippet).filter(w => domainWords.has(w)).length;
    scored.push({ p, rel: inTitle * 3 + Math.min(inSnippet, 5) });
  }
  scored.sort((a, b) => b.rel - a.rel);
  const relevant = scored.filter(x => x.rel > 0);
  // Prefer on-theme postings; fill up with the rest only if there are too few.
  const pick = relevant.length >= 4 ? relevant : [...relevant, ...scored.filter(x => x.rel === 0)];
  // At most two per company, then take turns between themes so one busy theme
  // doesn't use every slot. `next` holds the runners-up.
  const perCompany = new Map();
  const varied = pick.filter(({ p }) => { const c = String(p.company || "").toLowerCase(), n = perCompany.get(c) || 0; perCompany.set(c, n + 1); return n < MAX_PER_COMPANY; });
  const byTheme = new Map();
  for (const x of varied) { const k = x.p.theme ?? 0; if (!byTheme.has(k)) byTheme.set(k, []); byTheme.get(k).push(x); }
  const queues = [...byTheme.values()];
  const order = [];
  for (let i = 0; order.length < varied.length; i++) for (const q of queues) if (q[i]) order.push(q[i].p);
  return { keep: order.slice(0, limit), next: order.slice(limit), offTheme: scored.length - relevant.length, dropped: postings.length - scored.length };
}

// "1. [Senior PM, Applied AI at engine](url): strong fit 86/100 · $181k–$213k · closes Nov 30 (7 days) · hybrid"
export const shortlist = ranked => ranked.filter(j => ["strong", "possible"].includes(j.verdict) && !j.dealbreakers).slice(0, 5)
  .map((j, i) => `${i + 1}. ${j.url ? `[${j.role} at ${j.company}](${j.url})` : `${j.role} at ${j.company}`}: ${j.reason}`).join("\n");

export async function findJobs({ themes, location, days = 30, company = "" }, deps) {
  const { themes: list, problems } = normThemes(themes);
  if (problems.length) throw new Error(problems.join(" "));
  const loc = String(location || "").trim() || "remote";
  const errors = [];
  const startup = company === "startup";
  const allPostings = [], scored = [], scoredKeys = new Set(), established = [];
  let decided = 0;
  const keyOf = p => p.url || `${p.company}|${p.title}`;

  async function round(broaden) {
    const searches = await Promise.all(list.map((t, i) => deps.search({ keywords: themeKeywords(t, broaden), location: loc, days: broaden ? Math.max(days, 60) : days, ...(startup ? { company } : {}) })
      .then(r => { if (r?.errors?.length) errors.push(...r.errors); return (r?.jobs || []).map(p => ({ ...p, theme: i })); })
      .catch(e => { errors.push(e.message || String(e)); return []; })));
    const all = searches.flat(), found = deps.decided ? all.filter(p => !deps.decided(p)) : all;
    decided += all.length - found.length;
    allPostings.push(...found);
    const fresh = found.filter(p => !scoredKeys.has(keyOf(p)));
    const { keep, next, offTheme, dropped } = prefilter(fresh, list);
    let n = 0;
    const score = async batch => {
      // Marked before scoring, so a posting that failed isn't tried again.
      for (const p of batch) scoredKeys.add(keyOf(p));
      const fits = await Promise.all(batch.map(p => deps.score({ company: p.company, role: p.title, url: p.url, snippet: p.snippet })
        .then(fit => ({ p, fit })).catch(e => { errors.push(`${p.company}: ${e.message || e}`); return null; })));
      let usable = 0;
      for (const x of fits.filter(Boolean)) {
        n++;
        if (x.fit.facts?.posted) x.p.posted = x.fit.facts.posted;
        if (startup && x.fit.facts?.company_stage === "established") { established.push(x.p.company); continue; }
        if (!x.fit.facts?.closed) usable++;
        scored.push({ company: x.p.company, role: x.p.title, url: x.p.url, overall: x.fit.overall, verdict: x.fit.verdict, dealbreakers: (x.fit.dealbreakers || []).length, facts: x.fit.facts, summary: x.fit.summary });
      }
      return batch.length - usable;
    };
    const lost = await score(keep);
    if (lost && next.length) await score(next.slice(0, lost));
    return { found: found.length, scored: n, offTheme, dropped };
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
    searched: { postings: first.found + (second?.found || 0), scored: first.scored + (second?.scored || 0), skipped_off_theme: first.offTheme + (second?.offTheme || 0), skipped_not_product: first.dropped + (second?.dropped || 0), ...(startup ? { skipped_not_startup: established.length } : {}), ...(decided ? { skipped_already_decided: decided } : {}) },
    broadened: !!second,
    ranked: ranked.ranked.slice(0, 8),
    // The shortlist, written in code: the model kept dropping the links or the
    // company names when it wrote its own (evals, Dec 21).
    ...(good ? { shortlist: shortlist(ranked.ranked) } : {}),
    closed: ranked.closed,
    good,
    scored,
    ...(errors.length ? { errors: errors.slice(0, 5) } : {}),
    next: good
      ? `Show the user \`shortlist\` exactly as it is (it's numbered, ranked, with each job's link, fit, pay, deadline and work model), and save them with track_application (status saved). Then ask which ones to apply to ("reply with the numbers") — don't tailor résumés before the user picks: tailoring is a model call and a Library document per job, wasted on jobs they skip. One exception: a strong fit that closes within 7 days — offer to start its tailored résumé right away, and still ask. After they pick, write tailored résumés for those jobs with tailor_resume (pass goal_id), then preview before submitting anything.`

      : "No good fits even after broadening. Tell the user plainly what you searched (the themes) and why the results were weak (the most common reasons), and propose 1-2 different themes to try — don't list the weak jobs. Keep the same kind of role as the ones you searched and change the domain; never propose another profession (researcher, data scientist, engineer) the user didn't ask for."
  };
}

// A goal's job-research step, as the model's instructions.
export const researchBrief = research => `The user wants to move the job-research goal step “${research.step.text}” (goal ${research.goal.id}) forward now. Do it with tools this turn: call find_jobs once with 2-3 themes — each 1-2 job titles at the user's level plus 1-3 domain words from the Library résumé and what you remember about them (where they're strong and where they're heading), never a bare title — and a location (their city or remote). Then present its ranked shortlist with the links, as the job guidance says. Do not answer with a list of job sites, do not use the browser tools, and do not use Gmail as a substitute for job research.`;
