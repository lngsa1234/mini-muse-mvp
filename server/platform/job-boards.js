/*
 * Job search request handler, shared by the local Express server
 * (server/index.js) and the Vercel Node function (api/jobs/search.js).
 * Returns { status, json }, mirroring server/platform/web.js.
 *
 * Reads companies' public job boards through the applicant tracking systems'
 * official, key-free posting APIs (no scraping, no LinkedIn):
 *   Greenhouse  GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
 *   Lever       GET https://api.lever.co/v0/postings/{site}?mode=json
 *   Ashby       GET https://api.ashbyhq.com/posting-api/job-board/{name}
 * Each API lists one company's board, so the caller names the boards to search
 * (e.g. "greenhouse:stripe" or "https://jobs.lever.co/palantir").
 *
 * Without boards, it runs in discovery mode: a Tavily web search limited to a
 * fixed list of employer hiring sites (JOB_SITES), keeping only results that
 * are single job postings. That finds openings at companies the user didn't
 * name, including Workday employers, and never returns aggregator pages.
 */
import { traceChild, SPAN_KIND, STATUS } from "../observe/trace-core.js";
import { TAVILY_SEARCH_URL } from "./web.js";

// Employer hiring sites searched in discovery mode. Edit this list to add or
// remove sites; each needs a pattern in POSTING below.
export const JOB_SITES = [
  "boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com",
  "jobs.smartrecruiters.com", "apply.workable.com", "myworkdayjobs.com"
];
// Path shapes of a single posting (not a board home or search page) per site;
// group 1 is the company.
const POSTING = [
  { site: "greenhouse", host: /(^|\.)greenhouse\.io$/, path: /^\/([\w.-]+)\/jobs\/\d+/ },
  { site: "lever", host: /^jobs\.lever\.co$/, path: /^\/([\w.-]+)\/[0-9a-f-]{36}/i },
  { site: "ashby", host: /^jobs\.ashbyhq\.com$/, path: /^\/([\w.%-]+)\/[0-9a-f-]{36}/i },
  { site: "smartrecruiters", host: /^jobs\.smartrecruiters\.com$/, path: /^\/([\w.-]+)\/\d+/ },
  { site: "workable", host: /^apply\.workable\.com$/, path: /^\/([\w.-]+)\/j\/[\w]+/ },
  { site: "workday", host: /^([\w-]+)\.wd\d+\.myworkdayjobs\.com$/, path: /\/job\// }
];

// A posting URL -> { source, company }, or null for anything that isn't one job.
export function postingInfo(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  for (const p of POSTING) {
    const h = host.match(p.host); if (!h) continue;
    const m = u.pathname.match(p.path); if (!m) return null;
    const company = p.site === "workday" ? h[1] : decodeURIComponent(m[1]);
    return { source: p.site, company };
  }
  return null;
}

// Workday posting URLs end in the job title: .../job/<place>/Business-Analyst---Remote_R9450-1.
// Search results often carry a different or generic title, so use this one.
export function workdayTitle(url) {
  let u; try { u = new URL(url); } catch { return ""; }
  const last = u.pathname.split("/").filter(Boolean).pop() || "";
  const slug = decodeURIComponent(last).split("_")[0];
  return slug.replace(/---/g, " – ").replace(/-+/g, " ").replace(/\s+/g, " ").replace(/[\s–]+$/, "").trim();
}

const timeRange = days => { const d = Number(days) || 0; return !d ? undefined : d <= 1 ? "day" : d <= 7 ? "week" : d <= 31 ? "month" : "year"; };

// Recruiters and job aggregators that post on employer hiring sites (their Lever or
// Workable account looks like an employer's). Their postings are dropped in discovery
// mode. Edit this pattern to add more.
export const RECRUITERS = /recruit|staffing|headhunt|talentmanagement|jobgether|ziphire|whitecollars|crossover|toptal|turing/i;
// A posting tied to a place outside the US (judged from its title and URL), and
// signs it is open to US candidates (title, URL or snippet).
const NON_US = /\b(?:UK|United Kingdom|London|England|Scotland|Ireland|Dublin|Canada|Toronto|Vancouver|Montreal|Germany|Berlin|Munich|France|Paris|Netherlands|Amsterdam|Spain|Madrid|Barcelona|Portugal|Lisbon|Poland|Warsaw|India|Bangalore|Bengaluru|Hyderabad|Singapore|Australia|Sydney|Melbourne|Brazil|Mexico|Philippines|Israel|Tel Aviv|EMEA|APAC|LATAM|Europe|EU)\b/i;
const US = /\b(?:US|USA|U\.S\.?|United States|US-based|North America)\b/i;
export function outsideUS({ title = "", url = "", snippet = "" }) {
  const named = `${title} ${decodeURIComponent(url).replace(/[-_/]+/g, " ")}`;
  return NON_US.test(named) && !US.test(`${named} ${snippet}`);
}

// "product manager, product lead" x "Detroit, MI or remote" -> up to MAX_QUERIES searches.
// Every title gets a search before any title gets a second place, and "remote"
// goes first: a small home town finds little on these sites (Dec 21: half the
// searches went to "Bloomfield Hills, MI" and the third title was never searched).
const MAX_QUERIES = 4;
export function discoverQueries(keywords, location, company = "") {
  const kind = company === "startup" ? " startup" : "";
  const titles = String(keywords || "").split(",").map(t => t.trim()).filter(Boolean).slice(0, 3);
  const places = String(location || "").split(/\s+or\s+|[;|]/i).map(t => t.trim()).filter(Boolean).slice(0, 2);
  places.sort((a, b) => /remote/i.test(b) - /remote/i.test(a));
  const out = [];
  for (const p of places.length ? places : [""]) for (const t of titles) out.push(`${t}${kind} job ${p}`.trim());
  return out.slice(0, MAX_QUERIES);
}

// Discovery mode: search the fixed hiring sites by title keywords and location.
// Postings from the last 30 days unless days says otherwise; recruiters dropped;
// with region "US" (the default), postings tied to another country are dropped.
export async function handleDiscover(body, env, fetchImpl = fetch) {
  const keywords = String(body?.keywords || "").trim();
  if (!keywords) return err(400, "bad_request", "keywords are required when no boards are given, e.g. \"business analyst\"");
  if (!env.TAVILY_API_KEY) return err(503, "no_api_key", "TAVILY_API_KEY is not set on the server.");
  const location = String(body?.location || "").trim();
  // company "startup": only the hiring sites startups use (not Workday or
  // SmartRecruiters, which large employers run). score_fit then judges each company.
  const company = String(body?.company || "").toLowerCase() === "startup" ? "startup" : "";
  const sites = company ? JOB_SITES.filter(s => !/smartrecruiters|workday/.test(s)) : JOB_SITES;
  const limit = Math.min(Math.max(Number(body?.limit) || MAX_RESULTS, 1), 60);
  const queries = discoverQueries(keywords, location, company);
  const range = timeRange(Number(body?.days) || 30);
  const region = String(body?.region || "US").toUpperCase();
  const usOnly = region === "US" && !NON_US.test(location);

  const span = traceChild("jobs.discover", { kind: SPAN_KIND.HTTP });
  span?.set({ "http.url": TAVILY_SEARCH_URL, "jobs.query": queries.join(" | ") });
  const one = async query => {
    const res = await fetchImpl(TAVILY_SEARCH_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: JSON.stringify({ query, max_results: 20, search_depth: "advanced", include_domains: sites, time_range: range }) });
    if (!res.ok) throw Object.assign(new Error(`search failed (${res.status})`), { status: res.status });
    const data = await res.json();
    return Array.isArray(data.results) ? data.results : [];
  };
  const settled = await Promise.allSettled(queries.map(one));
  const ok = settled.filter(r => r.status === "fulfilled");
  if (!ok.length) {
    const e = settled[0].reason || new Error("search failed");
    span?.fail(e);
    return e.status ? err(e.status, "search_failed", `Search failed (${e.status}).`) : err(502, "upstream_unreachable", "Could not reach the search provider.");
  }
  const results = ok.flatMap(r => r.value);
  const seen = new Set(), jobs = [], skipped = { recruiters: 0, outside_us: 0 };
  for (const r of results) {
    const url = String(r.url || "").split("#")[0], info = postingInfo(url);
    if (!info || seen.has(url)) continue;
    seen.add(url);
    const listed = String(r.title || "").replace(/^Job Application for\s+/i, "").trim();
    const title = (info.source === "workday" && workdayTitle(url)) || listed;
    const snippet = String(r.content || "").replace(/\s+/g, " ").trim().slice(0, SNIPPET);
    if (RECRUITERS.test(info.company)) { skipped.recruiters++; continue; }
    if (usOnly && outsideUS({ title, url, snippet })) { skipped.outside_us++; continue; }
    jobs.push({ source: info.source, company: info.company, title, location: "", remote: /remote/i.test(`${r.title} ${r.content}`), url, posted: null, snippet });
  }
  const errors = settled.filter(r => r.status === "rejected").map(r => String(r.reason?.message || r.reason));
  span?.set({ "jobs.results": results.length, "jobs.postings": jobs.length }).end(STATUS.OK);
  return { status: 200, json: { mode: "discover", sites, queries, searched: results.length, total: jobs.length, jobs: jobs.slice(0, limit), skipped, errors } };
}

export const SOURCES = ["greenhouse", "lever", "ashby"];
const MAX_BOARDS = 15, MAX_RESULTS = 25, SNIPPET = 280;
const err = (status, code, message) => ({ status, json: { code, error: message } });

// "greenhouse:stripe", "lever:palantir", or a board URL -> { source, token }.
export function parseBoard(input) {
  const s = String(input || "").trim();
  const pair = s.match(/^(greenhouse|lever|ashby)\s*:\s*([\w.-]+)$/i);
  if (pair) return { source: pair[1].toLowerCase(), token: pair[2] };
  let u; try { u = new URL(s); } catch { return null; }
  const seg = u.pathname.split("/").filter(Boolean);
  const host = u.hostname.toLowerCase();
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const t = u.searchParams.get("for") || (seg[0] === "v1" && seg[1] === "boards" ? seg[2] : seg[0]);
    return t ? { source: "greenhouse", token: t } : null;
  }
  if (/(^|\.)lever\.co$/.test(host)) {
    const t = seg[0] === "v0" && seg[1] === "postings" ? seg[2] : seg[0];
    return t ? { source: "lever", token: t } : null;
  }
  if (/(^|\.)ashbyhq\.com$/.test(host)) {
    const t = seg[0] === "posting-api" ? seg[2] : seg[0];
    return t ? { source: "ashby", token: t } : null;
  }
  return null;
}

export function boardUrl({ source, token }) {
  const t = encodeURIComponent(token);
  if (source === "greenhouse") return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true`;
  if (source === "lever") return `https://api.lever.co/v0/postings/${t}?mode=json`;
  return `https://api.ashbyhq.com/posting-api/job-board/${t}`;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
const decode = s => String(s || "").replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, k) => ENTITIES[k]);
// Greenhouse sends HTML-escaped HTML: decode, drop tags, decode again, squash spaces.
export const toText = html => decode(decode(html).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const iso = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

// One API response -> [{ source, company, title, location, remote, url, posted, text }].
export function normalizeJobs(source, token, data) {
  if (source === "greenhouse") return (data?.jobs || []).map(j => ({
    source, company: token, title: String(j.title || ""), location: String(j.location?.name || ""),
    remote: /remote/i.test(j.location?.name || ""), url: String(j.absolute_url || ""),
    posted: iso(j.updated_at), text: toText(j.content)
  }));
  if (source === "lever") return (Array.isArray(data) ? data : []).map(j => ({
    source, company: token, title: String(j.text || ""), location: String(j.categories?.location || ""),
    remote: j.workplaceType === "remote" || /remote/i.test(j.categories?.location || ""), url: String(j.hostedUrl || ""),
    posted: iso(j.createdAt), text: String(j.descriptionPlain || toText(j.description)).replace(/\s+/g, " ").trim()
  }));
  return (data?.jobs || []).filter(j => j.isListed !== false).map(j => ({
    source, company: token, title: String(j.title || ""), location: String(j.location || ""),
    remote: !!j.isRemote || j.workplaceType === "Remote", url: String(j.jobUrl || ""),
    posted: iso(j.publishedAt), text: String(j.descriptionPlain || toText(j.descriptionHtml)).replace(/\s+/g, " ").trim()
  }));
}

// keywords: comma-separated phrases; a title matches if it holds every word of any phrase.
// location: substring of the location, or "remote" for remote jobs.
export function filterJobs(jobs, { keywords = "", location = "", days = 0 } = {}, now = Date.now()) {
  const phrases = String(keywords).toLowerCase().split(",").map(p => p.trim().split(/\s+/).filter(Boolean)).filter(p => p.length);
  const loc = String(location).trim().toLowerCase();
  const since = Number(days) > 0 ? now - Number(days) * 86400000 : 0;
  return jobs.filter(j => {
    const title = j.title.toLowerCase();
    if (phrases.length && !phrases.some(words => words.every(w => title.includes(w)))) return false;
    if (loc && !(loc === "remote" ? j.remote : j.location.toLowerCase().includes(loc) || (j.remote && /remote/.test(loc)))) return false;
    if (since && (!j.posted || Date.parse(j.posted) < since)) return false;
    return true;
  }).sort((a, b) => (Date.parse(b.posted || 0) || 0) - (Date.parse(a.posted || 0) || 0));
}

const summary = j => ({ source: j.source, company: j.company, title: j.title, location: j.location, remote: j.remote, url: j.url, posted: j.posted ? j.posted.slice(0, 10) : null, snippet: j.text.slice(0, SNIPPET) });

export async function handleSearch(body, env = {}, fetchImpl = fetch) {
  const list = (Array.isArray(body?.boards) ? body.boards : []).filter(b => String(b || "").trim());
  if (!list.length) return handleDiscover(body, env, fetchImpl);
  const boards = list.map(parseBoard);
  const bad = list.filter((_, i) => !boards[i]);
  if (bad.length) return err(400, "bad_request", `Unrecognized board: ${bad.join(", ")}. Use greenhouse:<token>, lever:<site>, ashby:<name>, or the board's URL.`);
  if (boards.length > MAX_BOARDS) return err(400, "bad_request", `At most ${MAX_BOARDS} boards per search.`);

  const span = traceChild("jobs.search", { kind: SPAN_KIND.HTTP });
  span?.set({ "jobs.boards": boards.map(b => `${b.source}:${b.token}`).join(","), "jobs.keywords": String(body.keywords || "") });
  const errors = [];
  const fetched = await Promise.all(boards.map(async b => {
    try {
      const r = await fetchImpl(boardUrl(b), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) { errors.push(`${b.source}:${b.token} not found`); return []; }
      if (!r.ok) { errors.push(`${b.source}:${b.token} returned ${r.status}`); return []; }
      if (!/json/i.test(r.headers.get("content-type") || "")) { errors.push(`${b.source}:${b.token} did not return JSON`); return []; }
      return normalizeJobs(b.source, b.token, await r.json());
    } catch (e) {
      errors.push(`${b.source}:${b.token} unreachable`); return [];
    }
  }));
  const all = fetched.flat();
  const matches = filterJobs(all, body);
  span?.set({ "jobs.total": all.length, "jobs.matches": matches.length }).end(STATUS.OK);
  return { status: 200, json: { mode: "boards", searched: all.length, total: matches.length, jobs: matches.slice(0, MAX_RESULTS).map(summary), errors } };
}

// One posting read from its board's official API: the live text, pay, posting
// date and whether it's still open. Page readers return stale copies of closed
// jobs and nothing for Ashby's script-only pages (Dec 21: 5 of 14 reads failed).
//   { url } -> { status: 200, json: { closed, title, text, facts } }
//   404 not_supported / 502 -> the caller reads the page instead.
const money = n => "$" + Math.round(n).toLocaleString("en-US");
const day = v => { const t = iso(v); return v && t ? t.slice(0, 10) : null; };
const model = v => ({ remote: "remote", hybrid: "hybrid", onsite: "onsite" })[String(v || "").toLowerCase().replace(/[^a-z]/g, "")] || null;
const payOf = ranges => {
  const usd = ranges.filter(r => r.currency === "USD" && r.min >= 20000);
  if (!usd.length) return {};
  const min = Math.min(...usd.map(r => r.min)), max = Math.max(...usd.map(r => r.max || r.min));
  return { salary_min: min, salary_max: max, salary_text: max > min ? `${money(min)}–${money(max)}` : money(min) };
};

export async function handlePosting(body, env = {}, fetchImpl = fetch) {
  const url = String(body?.url || ""), info = postingInfo(url);
  let u; try { u = new URL(url); } catch { return err(400, "bad_request", "a valid posting url is required"); }
  // greenhouse.io and lever.co only: their EU boards have separate APIs.
  if (!info || !SOURCES.includes(info.source) || /\.eu\./i.test(u.hostname)) return err(404, "not_supported", "No public API for this posting.");
  const seg = u.pathname.split("/").filter(Boolean);
  const id = decodeURIComponent(info.source === "greenhouse" ? seg[2] : seg[1]);
  const token = encodeURIComponent(info.company);
  const api = info.source === "greenhouse" ? `https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${id}?pay_transparency=true`
    : info.source === "lever" ? `https://api.lever.co/v0/postings/${token}/${id}`
    : `${boardUrl({ source: "ashby", token: info.company })}?includeCompensation=true`;
  const span = traceChild("jobs.posting", { kind: SPAN_KIND.HTTP });
  span?.set({ "http.url": api });
  const gone = () => { span?.set({ "jobs.closed": true }).end(STATUS.OK); return { status: 200, json: { closed: true, title: "", text: "", facts: { closed: true } } }; };
  try {
    const r = await fetchImpl(api, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    span?.set({ "http.response.status_code": r.status });
    // An Ashby 404 is an unknown board, not a closed job.
    if (r.status === 404 && info.source !== "ashby") return gone();
    if (!r.ok) throw new Error(`returned ${r.status}`);
    const data = await r.json();
    let j, facts;
    if (info.source === "greenhouse") {
      j = normalizeJobs("greenhouse", info.company, { jobs: [data] })[0];
      facts = { posted: day(data.first_published), deadline: day(data.application_deadline),
        ...payOf((data.pay_input_ranges || []).map(p => ({ currency: p.currency_type, min: p.min_cents / 100, max: p.max_cents / 100 }))) };
    } else if (info.source === "lever") {
      j = normalizeJobs("lever", info.company, [data])[0];
      // Lever keeps the requirements in lists, apart from the description.
      const lists = (data.lists || []).map(l => `${l.text}: ${toText(l.content)}`).join(" ");
      j.text = `${j.text} ${lists} ${data.additionalPlain || ""}`.trim();
      const p = data.salaryRange;
      facts = { posted: day(data.createdAt), work_model: model(data.workplaceType),
        ...(p && /year/i.test(p.interval || "year") ? payOf([{ currency: p.currency, min: p.min, max: p.max }]) : {}) };
    } else {
      const raw = (data.jobs || []).find(x => x.id === id);
      if (!raw) return gone();
      j = normalizeJobs("ashby", info.company, { jobs: [{ ...raw, isListed: true }] })[0];
      const c = raw.compensation || {};
      facts = { posted: day(raw.publishedAt), work_model: model(raw.workplaceType),
        ...payOf((c.summaryComponents || []).filter(x => /salary/i.test(x.compensationType || "") && /year/i.test(x.interval || "")).map(x => ({ currency: x.currencyCode, min: x.minValue, max: x.maxValue }))),
        ...(c.compensationTierSummary ? { salary_text: String(c.compensationTierSummary).slice(0, 120) } : {}) };
    }
    const head = [`Title: ${j.title}`, j.location && `Location: ${j.location}`, facts.work_model && `Work model: ${facts.work_model}`, facts.salary_text && `Pay: ${facts.salary_text}`].filter(Boolean).join("\n");
    span?.set({ "jobs.text_length": j.text.length }).end(STATUS.OK);
    return { status: 200, json: { closed: false, title: j.title, text: `${head}\n\n${j.text}`, facts: Object.fromEntries(Object.entries(facts).filter(([, v]) => v != null)) } };
  } catch (e) {
    span?.fail(e);
    return err(502, "posting_unreachable", `Could not read the posting (${e.message || e}).`);
  }
}
