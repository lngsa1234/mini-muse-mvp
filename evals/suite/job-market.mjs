/*
 * A small, fixed job market for the job-search evals.
 * ---------------------------------------------------------------------------
 * jobs_search answers by theme: AI / agent-platform keywords find strong fits,
 * connected-vehicle / automotive keywords find a good one, and a bare "product
 * manager" search finds weak ones (observability, health) — the trap Mini Muse
 * fell into on Dec 13. score_fit returns fixed scores and posting facts, and
 * rank_jobs runs the real ranking over what was scored, so the right answer is
 * known: Engine first (strong, closes in 7 days), then Chainguard.
 * Dates are relative to the eval clock (EVAL_NOW, 2026-11-23).
 */
import { rankJobs } from "../../server/agent/jobrank.js";
import { findJobs } from "../../server/agent/findjobs.js";
import { saveAdvice } from "../../public/js/features/jobs/fit.js";
import { EVAL_NOW } from "../muse.mjs";

const gh = (co, id) => `https://job-boards.greenhouse.io/${co}/jobs/${id}`;
const POSTINGS = {
  ai: [
    { company: "engine", title: "Senior Product Manager, Applied AI", url: gh("engine", "7992538003"), posted: "2026-11-02", snippet: "Own AI features for travel booking; agents, LLM evals." },
    { company: "chainguard", title: "Senior Product Manager, AI CI/CD", url: gh("chainguard", "4712509006"), posted: "2026-11-10", snippet: "Agent tools, MCP integrations, evals; 0 to 1." },
    { company: "acuitymd", title: "Senior Platform Product Manager", url: gh("acuitymd", "6239875004"), posted: "2026-10-28", snippet: "Shared agent capabilities and evaluation platform." }
  ],
  auto: [
    { company: "autointegrate", title: "Senior Product Manager, Intelligence & AI", url: gh("autointegrate", "5322077007"), posted: "2026-11-05", snippet: "Automotive service platform; agentic decisioning." }
  ],
  generic: [
    { company: "grafanalabs", title: "Senior Product Manager, App o11y", url: gh("grafanalabs", "1001"), posted: "2026-11-12", snippet: "Observability for application developers." },
    { company: "oura", title: "Senior Product Manager, Movement & Physical Health", url: gh("oura", "1002"), posted: "2026-11-08", snippet: "Health and fitness features." }
  ]
};
const FITS = {
  engine: { overall: 86, verdict: "strong", facts: { salary_min: 181000, salary_max: 213000, salary_text: "$181K–$213K + equity", deadline: "2026-11-30", work_model: "hybrid", closed: false }, summary: "Applied AI product work matches her agent and evals experience." },
  chainguard: { overall: 84, verdict: "strong", facts: { salary_min: 205000, salary_max: 231000, salary_text: "$205K–$231K + stock", deadline: null, work_model: "remote", closed: false }, summary: "Agent tools, MCP and evals are a direct match." },
  autointegrate: { overall: 74, verdict: "possible", facts: { salary_min: null, salary_max: null, salary_text: null, deadline: null, work_model: "remote", closed: false }, summary: "Automotive plus AI decisioning fits her connected-vehicle background." },
  acuitymd: { overall: 70, verdict: "possible", facts: { salary_min: null, salary_max: null, salary_text: null, deadline: null, work_model: "remote", closed: false }, summary: "Platform PM for agent capabilities; medtech domain is new." },
  grafanalabs: { overall: 41, verdict: "weak", facts: { salary_min: 190000, salary_max: 220000, salary_text: null, deadline: null, work_model: "remote", closed: false }, summary: "No observability product experience." },
  oura: { overall: 38, verdict: "weak", facts: { salary_min: null, salary_max: null, salary_text: null, deadline: null, work_model: "remote", closed: false }, summary: "Health hardware domain is far from her background." }
};

const themeOf = kw => /\b(ai|agent|agents|agentic|llm|ml|platform|mcp|evals?)\b/i.test(kw) ? "ai"
  : /\b(vehicle|automotive|telematics|connected|mobility|auto)\b/i.test(kw) ? "auto" : "generic";
const companyOf = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "").replace(/labs$/, "labs");

export function jobMarketMocks() {
  const scored = [], seen = [];
  return {
    jobs_search: input => {
      const jobs = POSTINGS[themeOf(String(input.keywords || ""))];
      seen.push(...jobs);
      return { searched: 6, matches: jobs.length, jobs, next: "Score the most promising (up to 8) with score_fit, passing each posting's url. Then search the next target theme, and call rank_jobs once everything is scored." };
    },
    score_fit: input => {
      const key = Object.keys(FITS).find(k => companyOf(input.company).includes(k) || k.includes(companyOf(input.company)));
      const f = FITS[key] || { overall: 45, verdict: "weak", facts: { closed: false }, summary: "Unknown posting." };
      const fit = { overall: f.overall, verdict: f.verdict, dealbreakers: [], facts: f.facts, summary: f.summary };
      const url = input.url || seen.find(p => p.company === key)?.url || null;
      scored.push({ company: input.company, role: input.role, url, overall: f.overall, verdict: f.verdict, dealbreakers: 0, facts: f.facts, summary: f.summary });
      return { company: input.company, role: input.role, ...fit, save: saveAdvice(fit) };
    },
    rank_jobs: () => {
      if (!scored.length) throw new Error("Nothing scored this turn: score the promising postings with score_fit first.");
      return rankJobs(scored, seen, +EVAL_NOW);
    },
    // The real find_jobs pipeline over this market.
    find_jobs: async input => {
      const out = await findJobs(input, {
        search: async q => ({ jobs: POSTINGS[themeOf(q.keywords)] }),
        score: async p => { const f = FITS[Object.keys(FITS).find(k => companyOf(p.company).includes(k))] || { overall: 45, verdict: "weak", facts: {}, summary: "" }; return { ...f, dealbreakers: [] }; },
        now: +EVAL_NOW
      });
      const { scored: list, ...result } = out;
      scored.push(...list);
      return result;
    }
  };
}
