// Jobs: jobs_search (public Greenhouse / Lever / Ashby boards, server/platform/job-boards.js)
// and score_fit (rubric score + résumé keyword check, public/js/features/jobs/fit.js).
import { GOAL_FIRST, holdUntilGoal } from "../workflows/plan-goal/plan.js";
import { S } from "./schema.js";
import { rankDocs, masterResume } from "../../../public/js/features/library/rank.js";
import { fitPrompt, buildFit, saveAdvice } from "../../../public/js/features/jobs/fit.js";
import { rankJobs } from "../workflows/find-jobs/rank.js";
import { findJobs } from "../workflows/find-jobs/find-jobs.js";
import { isOn } from "./connectors.js";
import { SENT_QUERY, sentBefore, LOG_ID } from "../workflows/apply/job-log.js";
import { saveShortlist, alreadyDecided } from "../workflows/find-jobs/shortlist.js";
import { tailorPrompt, checkTailored, lostFacts } from "../../../public/js/features/jobs/tailor.js";
import { sharpen, planThemes, tooFew, missesHeading, wantsStartup } from "../workflows/find-jobs/themes.js";

// Every job scored this turn: score_fit calls and the jobs find_jobs scored.
// rank_jobs and track_application (the save rule) read this.
export const scoredThisTurn = acts => acts.flatMap(a =>
  a.tool === "score_fit" && a.verdict ? [a] : a.tool === "find_jobs" && Array.isArray(a.scored) ? a.scored.map(s => ({ tool: "score_fit", ...s })) : []);

// Score one posting against the Library résumé (score_fit and find_jobs).
async function scoreJob(ctx, { company, role, url, posting_text, preferences }) {
  const resume = findResume(await ctx.docs());
  if (!resume) throw new Error("No résumé in the Library. Ask the user to add their résumé on the Library page first.");
  const { text: posting, facts: official } = await readPosting(ctx, url, posting_text);
  if (official.closed) return { resume, fit: { ...buildFit({ summary: "This posting is closed." }, resume.text), facts: { ...buildFit({}, "").facts, closed: true } } };
  const out = await ctx.llm.json(fitPrompt({ company, role, preferences, resume: resume.text, posting }), { tier: "default", signal: ctx.signal, purpose: "Score fit", about: `${company} · ${role}`, using: resume.title });
  // What the board itself says (pay, posting date, deadline, remote) beats what the model read.
  const fit = buildFit(out, resume.text, posting);
  return { resume, fit: { ...fit, facts: { ...fit.facts, ...official } } };
}

// A posting's text and official facts: the board's own API when it has one
// (Greenhouse, Lever, Ashby), else the page. Text the caller passes wins.
async function readPosting(ctx, url, given) {
  const text = String(given || "").trim();
  if (text.length >= 200) return { text, facts: {} };
  if (!/^https?:\/\//i.test(String(url || ""))) throw new Error("Pass the posting url or its full text.");
  const r = ctx.services.jobPosting ? await ctx.services.jobPosting({ url: String(url) }).catch(() => null) : null;
  if (r?.status === 200 && (r.json.closed || String(r.json.text || "").length >= 200)) return { text: r.json.text, facts: r.json.facts || {} };
  const page = (await call(ctx.services.webOpen({ url: String(url) }))).text || "";
  if (page.length < 200) throw new Error("Couldn't read enough of the posting. Pass its text in posting_text.");
  return { text: page, facts: {} };
}

const call = async p => { const r = await p; if (r.status >= 400) throw new Error(r.json?.message || r.json?.error || `request failed (${r.status})`); return r.json; };

// The user's own résumé from the Library (never one tailored for another job), else the best search match.
export function findResume(docs) {
  const own = masterResume(docs);
  if (own) return own;
  const hit = rankDocs(docs, "résumé resume experience education skills", 1)[0];
  return hit ? docs.find(d => d.id === hit.doc_id) || null : null;
}

export default {
  id: "jobs",
  guidance: "Jobs: to find openings for the user, call find_jobs once with 2-3 themes and a location (their city or remote, e.g. \"Detroit, MI or remote\"). A theme is 1-2 job titles at the user's level plus 1-3 domain words, taken from the résumé AND what you know about the user — where they're strong and where they're heading (e.g. { titles: [\"Senior Product Manager\"], domains: [\"applied AI\", \"agent platform\"] } and { titles: [\"Senior Product Manager\"], domains: [\"connected vehicle\", \"automotive AI\"] }). Never search a bare title: it finds jobs in any field. A domain says what the product is (\"LLM evaluation\", \"real-time video\"); \"AI\", \"startup\" or \"tech\" alone fit every job. When the user asks for startups, pass company: \"startup\" instead of putting it in a theme. find_jobs searches, filters, scores in parallel, ranks and broadens once by itself; present its ranking as it is — a ranked shortlist with links and one line per job (fit, pay, deadline, remote, how long it's been posted), the closing-soon ones first — and ask which ones to apply to (find_jobs saves the good fits on the job goal's tracker itself). Write tailored résumés with tailor_resume only for the jobs the user picks (never docs_add with a placeholder); the one exception is a strong fit closing within 7 days, where you offer to start right away. Ask once for anything else you need to apply. If it finds no good fits, say what you searched and why the results were weak, and suggest different themes; don't list weak jobs. When the user asks whether they fit one posting (\"am I a fit for this?\" with a link), use score_fit with its url: it reads the posting and the Library résumé itself; web_open first only to learn the company and title, and never judge the fit yourself. Use jobs_search only for specific companies' boards the user names, and rank_jobs after scoring those. Muse cannot search general job sites (LinkedIn, Indeed, Glassdoor and the like): their terms forbid automated searching; you may mention one for the user to browse themselves. Recommend applying only for strong or possible fits without dealbreakers. Tailored résumés come from tailor_resume, which keeps to what the original résumé truthfully supports.",
  tools: [
    { name: "find_jobs", description: "The job search, in one call: give 1-3 themes, each { titles: 1-2 job titles at the user's level, domains: 1-3 domain words from their résumé and what you know about them (where they're strong and where they're heading) }, and a location like \"Detroit, MI or remote\". It searches employers' hiring sites for every theme, skips postings that aren't product roles or don't touch a theme, scores the rest against the Library résumé in parallel, ranks them (fits first, applications closing within two weeks first, then score, then pay; closed postings dropped), and broadens to adjacent titles once if fewer than 3 are good fits. Returns the ranked shortlist with a one-line reason each. Use it for any job search; use jobs_search and score_fit only for specific companies' boards or a single posting.",
      inputSchema: { type: "object", properties: {
        themes: { type: "array", items: { type: "object", properties: { titles: { type: "array", items: S }, domains: { type: "array", items: S } }, required: ["titles", "domains"] } },
        location: S, days: { type: "integer" }, company: { type: "string", enum: ["any", "startup"] } }, required: ["themes", "location"] },
      run: async ({ themes, location, days, company }, ctx, h) => {
        if (holdUntilGoal(h.turnActions?.() || [], ctx.heldFindJobs)) { ctx.heldFindJobs = true; throw new Error(GOAL_FIRST); }
        // Themes too broad to search ("AI", "startup") are replaced before searching;
        // a single theme the user didn't name, or themes that skip where the user is
        // heading, get the user's other directions beside them.
        const sharp = sharpen(themes);
        let planned = false;
        const few = !sharp.vague && (tooFew(sharp.themes, ctx.userText) || missesHeading(sharp.themes, ctx.userText, ctx.data?.memory));
        if (sharp.vague || few) {
          const resume = findResume(await ctx.docs());
          if (resume) ({ themes: sharp.themes, planned } = await planThemes({ request: ctx.userText, themes: sharp.themes, resume: resume.text, memory: ctx.data?.memory || [] },
            prompt => ctx.llm.json(prompt, { tier: "default", signal: ctx.signal, purpose: "Choose search themes", using: resume.title }), { keep: few }));
        }
        const startup = company === "startup" || wantsStartup(ctx.userText);
        // What Gmail shows was already sent, tracked or not (applied by hand, or
        // the goal it was on is gone).
        const tracked = alreadyDecided(await ctx.goals()), sent = new Map(), elsewhere = new Map();
        const mails = isOn(ctx, "mail") ? await ctx.services.google("mail/search", { query: SENT_QUERY, max: 50 }).then(r => r?.messages || []).catch(() => []) : [];
        const decided = p => {
          if (tracked(p)) return true;
          const hit = sentBefore(p, mails);
          if (hit?.same) sent.set(p.url || p.title, { p, mail: hit.mail });
          else if (hit) elsewhere.set(p.url || p.title, hit.mail);
          return !!hit?.same;
        };
        const out = await findJobs({ themes: sharp.themes, location, days: days || 30, company: startup ? "startup" : "" }, {
          search: async q => call(ctx.services.jobsSearch({ boards: [], keywords: q.keywords, location: q.location, days: q.days, region: "US", limit: 60, ...(q.company ? { company: q.company } : {}) })),
          score: async p => (await scoreJob(ctx, { company: p.company, role: p.role, url: p.url })).fit,
          decided,
          now: +ctx.now()
        });
        const { scored, ...result } = out;
        for (const { p, mail } of sent.values()) await ctx.repo.updateGoal(LOG_ID, { application: { company: p.company, role: p.title, url: p.url, status: "applied", confirmation: `email: ${mail.subject}` } }).catch(() => {});
        if (sent.size) { ctx.changed("plans"); result.already_applied = [...sent.values()].map(({ p, mail }) => `${p.title} at ${p.company} (Gmail: “${mail.subject}”): left out`); }
        const again = (out.ranked || []).filter(j => elsewhere.has(j.url || j.role));
        if (again.length) result.applied_there_before = again.map(j => `${j.role} at ${j.company}: Gmail has “${elsewhere.get(j.url || j.role).subject}”. Tell the user it may be this role.`);
        if (planned) result.themes_note = "The themes you passed were too few, too broad, or left out where the user is heading, so Muse chose these from the résumé and the request. Name them in your reply, so the user can change them.";
        // Saving the good fits is code's job: left to the model it never happened
        // (Dec 14: Via, ParallelPartners, Bounteous ranked; only Toast tracked).
        if (out.good) {
          const { saved, goal_id } = await saveShortlist(ctx, h, out.ranked);
          result.saved = saved;
          result.next = String(result.next || "").replace(/,? and save them with track_application \(status saved\)/, "") +
            (saved.length ? ` Muse already saved ${saved.length} of them on the tracker (status saved) — don't call track_application for them.` : goal_id ? " They're already on the tracker." : "");
        }
        h.act(`${out.searched.postings} postings for ${out.themes.length} theme${out.themes.length === 1 ? "" : "s"}, scored ${out.searched.scored}${out.broadened ? " (broadened)" : ""}: ${out.good} good fit${out.good === 1 ? "" : "s"}${out.ranked[0] && out.good ? `, top ${out.ranked[0].company}` : ""}`, { scored, themes: out.themes });
        return result;
      } },
    { name: "tailor_resume", description: "Write a tailored version of the user's Library résumé for one job the user chose to apply to and save it to the Library as a new document (the original is untouched). Uses only facts in the original résumé, leads with what the posting asks for, and reports what it emphasized and which requirements the résumé doesn't support. Pass company, role and the posting url (or posting_text); pass goal_id to mark a tracked job drafted. Use this instead of docs_add for tailored résumés.",
      inputSchema: { type: "object", properties: { company: S, role: S, url: S, posting_text: S, goal_id: S }, required: ["company", "role"] },
      run: async ({ company, role, url, posting_text, goal_id }, ctx, h) => {
        const resume = findResume(await ctx.docs());
        if (!resume) throw new Error("No résumé in the Library. Ask the user to add their résumé on the Library page first.");
        const { text: posting, facts: official } = await readPosting(ctx, url, posting_text);
        if (official.closed) throw new Error("This posting is closed, so there's nothing to tailor for. Tell the user, and suggest another job from the tracker.");
        // A whole résumé: the usual 1,024 tokens could cut a long one off.
        const ask = { maxTokens: 4096, tier: "default", signal: ctx.signal, purpose: "Write tailored résumé", about: `${company} · ${role}`, using: resume.title };
        let out = await ctx.llm.json(tailorPrompt({ company, role, resume: resume.text, posting }), ask);
        let problems = checkTailored(out?.resume, resume.text);
        const lost = problems.length ? [] : lostFacts(out?.resume, resume.text);
        if (problems.length || lost.length) {
          const first = lost.length ? out : null;
          // One more try, told what was wrong.
          out = await ctx.llm.json(tailorPrompt({ company, role, resume: resume.text, posting }) + `\n\nYour last attempt was rejected: ${[...problems, ...lost].join("; ")}. Write the complete résumé.`, { ...ask, purpose: "Rewrite tailored résumé" });
          problems = checkTailored(out?.resume, resume.text);
          // Never worse than the first: keep whichever lost less.
          if (first && (problems.length || lostFacts(out?.resume, resume.text).length > lost.length)) { out = first; problems = []; }
          if (problems.length) throw new Error(`Couldn't write a usable tailored résumé (${problems.join("; ")}). Tell the user, and don't save a placeholder.`);
        }
        const title = `Résumé — ${company} · ${role}`;
        const doc = await ctx.repo.createDoc(title, String(out.resume).trim());
        ctx.changed("docs");
        let tracked = null;
        {
          try {
            const sq = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, ""), link = u => String(u || "").replace(/[?#].*$/, "");
            const all = (await ctx.goals()).filter(x => !goal_id || x.id === String(goal_id)).flatMap(g => (g.applications || []).map(app => ({ g, app })));
            const { g, app } = all.find(x => url && link(x.app.url) === link(url)) || all.find(x => sq(x.app.company) === sq(company) && (!!goal_id || sq(x.app.role) === sq(role))) || {};
            if (app && app.status === "saved") { await ctx.repo.updateGoal(g.id, { application: { ...app, status: "drafted", note: `tailored résumé: ${title}` } }); ctx.changed("plans"); tracked = "drafted"; }
          } catch (_) { /* tracking is a bonus; the document is saved */ }
        }
        h.act(`${title} (${String(out.resume).length} characters)${tracked ? " · marked drafted" : ""}`, { company: String(company), role: String(role), doc_id: doc.id });
        return { doc_id: doc.id, title, changes: (out.changes || []).slice(0, 6), gaps: (out.gaps || []).slice(0, 6), ...(tracked ? { tracked } : {}), next: "Tell the user it's in the Library for review, with the main changes and any gaps; don't paste the whole résumé." };
      } },
    { name: "jobs_search", parallel: true, description: "Find open roles on employers' own hiring sites. Two modes. Without boards (discovery): searches a fixed list of hiring sites (Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Workday) and returns only single job postings at any company, from the last 30 days unless days says otherwise. Pass up to 3 comma-separated titles as keywords and up to 2 places joined by \"or\" as location (e.g. \"Detroit, MI or remote\"); it searches each pair. Recruiter and aggregator postings are dropped, and so are postings tied to another country unless region is \"any\" (default \"US\"). With boards: lists the openings on specific companies' boards, up to 15 entries like \"greenhouse:stripe\", \"lever:palantir\", \"ashby:openai\", or the board URL; keywords are comma-separated title phrases (a title matches if it has every word of any phrase). location: a place, or \"remote\". days: only recent postings. Returns up to 25 matches with url and a short snippet.",
      inputSchema: { type: "object", properties: { boards: { type: "array", items: S }, keywords: S, location: S, days: { type: "integer" }, region: S } },
      run: async ({ boards, keywords, location, days, region }, ctx, h) => {
        const list = (Array.isArray(boards) ? boards : boards ? [boards] : []).map(String).filter(Boolean);
        if (!list.length && !String(keywords || "").trim()) throw new Error("give keywords (the job title) to search the hiring sites, or name company boards");
        const out = await call(ctx.services.jobsSearch({ boards: list, keywords: keywords || "", location: location || "", days: days || 0, region: region || "US" }));
        const dropped = out.skipped ? Object.entries(out.skipped).filter(([, n]) => n).map(([k, n]) => `${n} ${k.replace("_", " ")}`) : [];
        const where = out.mode === "discover" ? "on employers' hiring sites" : `in ${list.length} board${list.length === 1 ? "" : "s"}`;
        h.act(`${out.total} posting${out.total === 1 ? "" : "s"} ${where}${keywords ? ` for “${keywords}”` : ""}${location ? `, ${location}` : ""}${dropped.length ? ` (skipped ${dropped.join(", ")})` : ""}`,
          { keywords: String(keywords || ""), postings: (out.jobs || []).map(j => ({ company: j.company, title: j.title, url: j.url, posted: j.posted })) });
        if (!out.jobs.length) return { searched: out.searched, matches: 0, note: "No matching postings. Try broader keywords, a wider location, or name company boards.", errors: out.errors };
        return { searched: out.searched, matches: out.total, jobs: out.jobs, skipped: out.skipped, errors: out.errors, next: "Score the most promising (up to 8) with score_fit, passing each posting's url. Then search the next target theme, and call rank_jobs once everything is scored." };
      } },
    { name: "score_fit", parallel: true, description: "Score how well the user's Library résumé fits one job posting, on a fixed rubric (role, seniority, skills, domain, logistics). Pass the posting url (read with web_open) or posting_text, plus company and role, and any preferences the user stated (location, level, remote). Returns overall 0-100, a verdict (strong / possible / weak), per-criterion reasons, dealbreakers, and which posting keywords the résumé covers or misses.",
      inputSchema: { type: "object", properties: { company: S, role: S, url: S, posting_text: S, preferences: S }, required: ["company", "role"] },
      run: async ({ company, role, url, posting_text, preferences }, ctx, h) => {
        const { resume, fit } = await scoreJob(ctx, { company, role, url, posting_text, preferences });
        h.act(`${company} · ${role}: ${fit.overall}/100, ${fit.verdict}${fit.dealbreakers.length ? `, ${fit.dealbreakers.length} dealbreaker${fit.dealbreakers.length === 1 ? "" : "s"}` : ""}${fit.facts.closed ? ", closed" : ""}`,
          { company: String(company), role: String(role), verdict: fit.verdict, dealbreakers: fit.dealbreakers.length, overall: fit.overall, url: url ? String(url) : null, facts: fit.facts, summary: fit.summary });
        return { company, role, resume: resume.title, ...fit, save: saveAdvice(fit) };
      } },
    { name: "rank_jobs", description: "Rank every job scored with score_fit this turn into a shortlist: closed postings dropped, real fits first, applications closing within two weeks ahead of the rest, then fit score, then pay. Each job gets a one-line reason (score, pay, deadline, remote, posting age). Call it after scoring, before presenting jobs to the user or saving them; it says whether there are enough good fits or the search should be refined first.",
      inputSchema: { type: "object", properties: {} },
      run: async (_, ctx, h) => {
        const acts = h.turnActions();
        const scored = scoredThisTurn(acts);
        if (!scored.length) throw new Error("Nothing scored this turn: score the promising postings with score_fit first.");
        const postings = acts.filter(a => a.tool === "jobs_search").flatMap(a => a.postings || []);
        const out = rankJobs(scored, postings, +ctx.now());
        h.act(`Ranked ${out.ranked.length} job${out.ranked.length === 1 ? "" : "s"}: ${out.good} good fit${out.good === 1 ? "" : "s"}${out.ranked[0]?.urgent ? `, ${out.ranked[0].company} closes soon` : ""}`);
        return out;
      } }
  ]
};
