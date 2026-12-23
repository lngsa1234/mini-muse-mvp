// Dec 21 replay: "can you recommend jobs from AI startup company" found nothing
// (trace cdee3f7f…). The résumé was one tailored for Toast, the only theme was
// "AI" + "startup", big companies filled the list, and 5 posting reads failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { masterResume, isTailored } from "../public/js/features/library/rank.js";
import { findResume } from "../server/agent/tools/jobs.js";
import { pickResume, resumeTexts } from "../server/agent/orchestrator/turn.js";
import { isBroad, sharpen, tooFew, wantsStartup, themesPrompt } from "../server/agent/workflows/find-jobs/themes.js";
import { findJobs, prefilter, themeKeywords } from "../server/agent/workflows/find-jobs/find-jobs.js";
import { fitPrompt, normFacts } from "../public/js/features/jobs/fit.js";
import { handlePosting, handleSearch } from "../server/platform/job-boards.js";
import { setup, call, toolReply } from "../testkit/agent.js";

const CV = "Avery Quinn\navery@quinnmail.net\n\nSUMMARY\nMASTER résumé text\n\nPROFESSIONAL EXPERIENCE\nAcme 2019 - 2025\nBolt 2015 - 2019\n\nEDUCATION\nPhD\n\nSKILLS\nWebRTC";
const base = { id: "base", title: "Avery_Quinn_General_Product Manager_120426", text: CV, t: 1 };
const toast = { id: "toast", title: "Résumé — Toast · Senior Principal Product Manager - Vision AI Experiences", text: CV.replace("MASTER", "TOAST"), t: 9 };
const broad = [{ titles: ["Product Manager", "AI Engineer"], domains: ["AI", "startup"] }];
const good = { themes: [{ titles: ["Senior Product Manager"], domains: ["agent platform", "LLM evaluation"] }, { titles: ["Senior Product Manager"], domains: ["real-time video"] }] };
const fit5 = (facts = {}) => ({ scores: { role: 5, seniority: 5, skills: 5, domain: 5, logistics: 5 }, reasons: {}, keywords: [], dealbreakers: [], summary: "", facts });

test("the user's own résumé is used, never one tailored for another job", () => {
  const docs = [toast, base, { id: "n", title: "Trip notes", text: "Budget" }, { id: "cl", title: "Cover letter resume Acme", text: CV, t: 20 }];
  assert.equal(isTailored(toast), true);
  assert.equal(masterResume(docs).id, "base");
  assert.equal(findResume(docs).id, "base");
  assert.equal(pickResume([toast, base], { company: "Linear" }).id, "base", "an application to another company");
  assert.equal(pickResume([toast, base], { company: "Toast" }).id, "toast");
  assert.match(resumeTexts([toast, base])[0], /MASTER/);
  assert.equal(masterResume([toast]).id, "toast", "a tailored one is better than none");
  assert.equal(masterResume([]), null);
});

test("broad themes are spotted, and broad words dropped beside specific ones", () => {
  for (const d of ["AI", "startup", "tech startups", "product management", "machine learning"]) assert.equal(isBroad(d), true, d);
  for (const d of ["applied AI", "agent platform", "connected vehicle", "LLM evaluation", "developer tools"]) assert.equal(isBroad(d), false, d);
  assert.equal(sharpen(broad).vague, true);
  assert.deepEqual(sharpen([{ titles: ["Senior PM"], domains: ["AI", "connected systems"] }]), { themes: [{ titles: ["Senior PM"], domains: ["connected systems"] }], vague: false });
  assert.equal(sharpen([]).vague, false, "findJobs reports missing themes itself");
});

test("asking for startups is understood", () => {
  assert.equal(wantsStartup("can you recommend jobs from AI startup company"), true);
  assert.equal(wantsStartup("start-up roles please"), true);
  assert.equal(wantsStartup("find me jobs, but not at a startup"), false);
  assert.equal(wantsStartup("start up the search"), false);
  assert.equal(wantsStartup("find me jobs"), false);
});

test("Dec 21 replay: broad themes are replaced from the résumé, big companies dropped, startups ranked", async () => {
  const searches = [], prompts = [];
  const jobs = [["linkedin", "established"], ["arize", "startup"], ["livekit", "startup"], ["linear", null]];
  const t = setup({ repoSeed: { docs: [toast, base] },
    services: {
      jobsSearch: async q => { searches.push(q); return { status: 200, json: { jobs: jobs.map(([c]) => ({ company: c, title: "Senior Product Manager, Agent Platform", url: `https://jobs/${c}`, snippet: "" })), errors: [] } }; },
      jobPosting: async ({ url }) => ({ status: 200, json: { closed: false, text: `${url} ` + "posting ".repeat(60), facts: { posted: "2026-12-10", salary_min: 200000, salary_max: 250000 } } }),
      webOpen: async () => { throw new Error("the official posting was available"); }
    },
    script: [{ tools: [call("find_jobs", { themes: broad, location: "Austin, TX or remote" })] }, { text: "ok" }] });
  t.llm.json = async p => {
    prompts.push(p);
    if (/Choose what to search for/.test(p)) return good;
    return fit5({ company_stage: jobs.find(([c]) => p.includes(`https://jobs/${c}`))?.[1] });
  };
  await t.turn({ text: "can you recommend jobs from AI startup company" }, { now: () => new Date("2026-12-21T17:14:00Z") });
  const out = JSON.parse(toolReply(t.llm, 1));
  assert.equal(searches.length, 2, "one search per planned theme");
  assert.ok(searches.every(q => q.company === "startup" && !/\bstartup\b/.test(q.keywords)));
  assert.match(searches[0].keywords, /agent platform.*LLM evaluation/);
  const cvs = prompts.filter(p => /<resume>/.test(p));
  assert.equal(cvs.length, 5, "one theme plan, four scores");
  assert.ok(cvs.every(p => /MASTER/.test(p) && !/TOAST/.test(p)), "every call used the user's own résumé");
  assert.deepEqual(out.ranked.map(j => j.company).sort(), ["arize", "linear", "livekit"], "an unknown stage is kept");
  assert.equal(out.searched.skipped_not_startup, 1);
  assert.equal(out.ranked[0].salary, "$200k–$250k");
  assert.equal(out.ranked[0].age_days, 11);
  assert.match(out.themes_note, /too few, too broad/);
});

test("specific themes are searched as given, and a failed plan falls back to the model's themes", async () => {
  const run = async (themes, json, text = "find me jobs") => {
    const kw = [];
    const t = setup({ repoSeed: { docs: [base] }, services: { jobsSearch: async q => { kw.push(q.keywords); return { status: 200, json: { jobs: [] } }; } }, script: [{ tools: [call("find_jobs", { themes, location: "remote" })] }, { text: "ok" }] });
    let planned = 0; t.llm.json = async p => { if (/Choose what to search for/.test(p)) planned++; return json(); };
    await t.turn({ text });
    return { kw, planned, out: JSON.parse(toolReply(t.llm, 1)) };
  };
  const own = await run([{ titles: ["Senior Product Manager"], domains: ["connected vehicle"] }], () => good, "find me connected vehicle jobs");
  assert.equal(own.planned, 0);
  assert.equal(own.kw[0], "Senior Product Manager connected vehicle");
  const few = await run([{ titles: ["Senior Product Manager"], domains: ["connected vehicle"] }], () => good);
  assert.equal(few.planned, 1, "the user didn't ask for only that");
  assert.deepEqual(few.kw.slice(0, 3), ["Senior Product Manager connected vehicle", "Senior Product Manager agent platform, Senior Product Manager LLM evaluation", "Senior Product Manager real-time video"]);
  assert.equal(tooFew(good.themes, "find me jobs"), false);
  for (const bad of [() => ({}), () => ({ themes: broad }), () => { throw new Error("bad json"); }]) {
    const f = await run(broad, bad);
    assert.equal(f.planned, 1);
    assert.match(f.kw[0], /Product Manager AI/);
    assert.ok(!f.out.themes_note);
  }
});

test("a posting that's closed or can't be read is replaced by the next one", async () => {
  const posts = Array.from({ length: 12 }, (_, i) => ({ company: "c" + i, title: "Senior Product Manager, Agents", url: "u" + i }));
  const tried = [];
  const out = await findJobs({ themes: [{ titles: ["Senior Product Manager"], domains: ["agents"] }], location: "remote" }, {
    search: async () => ({ jobs: posts }),
    score: async p => { tried.push(p.url); if (p.url === "u0") throw new Error("404"); return { overall: 80, verdict: "strong", dealbreakers: [], facts: { closed: p.url === "u1" }, summary: "" }; },
    now: Date.parse("2026-12-21T12:00:00Z")
  });
  assert.equal(tried.length, 10, "8, then 2 to replace the unreadable and the closed one");
  assert.equal(out.good, 8);
  assert.deepEqual(out.closed, ["c1 · Senior Product Manager, Agents"]);
});

test("slots are shared between themes, at most two per company, and a named non-product role isn't dropped", () => {
  const T = [{ titles: ["Senior Product Manager"], domains: ["agents"] }, { titles: ["AI Engineer"], domains: ["video"] }];
  const p = (company, title, url, theme) => ({ company, title, url, theme });
  const { keep, next, dropped } = prefilter([
    ...[1, 2, 3].map(i => p("nvidia", "Senior Product Manager, Agents", "n" + i, 0)), p("a", "Senior Product Manager, Agents", "a", 0),
    p("b", "Senior AI Engineer, Video", "b", 1), p("c", "Accountant, Video", "c", 1)], T, 3);
  assert.deepEqual(keep.map(x => x.url), ["n1", "b", "n2"]);
  assert.deepEqual(next.map(x => x.url), ["a"]);
  assert.equal(dropped, 1);
  assert.equal(themeKeywords({ titles: ["Senior PM", "Lead PM"], domains: ["a", "b", "c"] }), "Senior PM a, Senior PM b, Senior PM c", "every domain is searched");
});

test("no good fits: the next themes stay in the same profession", async () => {
  const out = await findJobs({ themes: good.themes, location: "remote" }, { search: async () => ({ jobs: [] }), score: async () => ({}), now: 0 });
  assert.match(out.next, /same kind of role/);
  assert.match(out.next, /never propose another profession/);
});

test("scoring judges required items, not the company's own tools, and reports the company's stage", () => {
  const p = fitPrompt({ company: "samsara", role: "PM", resume: "r", posting: "p" });
  assert.match(p, /own product or internal tools/);
  assert.match(p, /missing never lowers a rating/);
  assert.equal(normFacts({ company_stage: "startup" }).company_stage, "startup");
  assert.ok(!("company_stage" in normFacts({ company_stage: "unicorn" })));
  assert.match(themesPrompt({ request: "x", resume: "r", memory: [{ fact: "Moving toward agent products" }, { fact: "Application answer — Salary?: 200k" }] }), /agent products/);
  assert.doesNotMatch(themesPrompt({ memory: [{ fact: "Application answer — Salary?: 200k" }] }), /200k/);
});

const reply = (json, status = 200) => async url => { reply.url = url; return { ok: status < 400, status, json: async () => json }; };
const ID = "17f95148-fa1c-4c34-82c8-333589bef789";

test("postings are read from the board's API: Greenhouse pay, date and text; a 404 is closed", async () => {
  const url = "https://job-boards.greenhouse.io/samsara/jobs/8439071";
  const r = await handlePosting({ url }, {}, reply({ title: "Applied PM", location: { name: "Remote - DC" }, first_published: "2026-12-17T14:18:01-05:00", application_deadline: null, updated_at: "2026-12-18T00:00:00Z",
    pay_input_ranges: [{ min_cents: 10025700, max_cents: 16850000, currency_type: "USD" }], content: "&lt;p&gt;Build agents&lt;/p&gt;" }));
  assert.equal(reply.url, "https://boards-api.greenhouse.io/v1/boards/samsara/jobs/8439071?pay_transparency=true");
  assert.deepEqual(r.json.facts, { posted: "2026-12-17", salary_min: 100257, salary_max: 168500, salary_text: "$100,257–$168,500" });
  assert.match(r.json.text, /Title: Applied PM\nLocation: Remote - DC\nPay: \$100,257–\$168,500\n\nBuild agents/);
  assert.equal((await handlePosting({ url }, {}, reply({ error: "Job not found" }, 404))).json.closed, true);
  assert.equal((await handlePosting({ url }, {}, reply({}, 500))).status, 502, "an outage isn't a closed job");
});

test("postings are read from the board's API: Ashby and Lever", async () => {
  const url = `https://jobs.ashbyhq.com/Deepgram/${ID}/application`;
  const board = { jobs: [{ id: ID, title: "Staff PM", isRemote: true, workplaceType: "Remote", publishedAt: "2026-11-01T00:00:00Z", descriptionPlain: "Own it", compensation: { compensationTierSummary: "$200K – $250K • Offers Equity", summaryComponents: [{ compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 200000, maxValue: 250000 }] } }] };
  const r = await handlePosting({ url }, {}, reply(board));
  assert.deepEqual(r.json.facts, { posted: "2026-11-01", work_model: "remote", salary_min: 200000, salary_max: 250000, salary_text: "$200K – $250K • Offers Equity" });
  assert.equal((await handlePosting({ url }, {}, reply({ jobs: [] }))).json.closed, true, "gone from the board");
  assert.equal((await handlePosting({ url }, {}, reply({}, 404))).status, 502, "an unknown board says nothing about the job");
  const l = await handlePosting({ url: `https://jobs.lever.co/acme/${ID}` }, {}, reply({ text: "PM", workplaceType: "hybrid", createdAt: 1764547200000, descriptionPlain: "Lead", lists: [{ text: "Needs", content: "<li>5 years</li>" }], salaryRange: { currency: "USD", interval: "per-year-salary", min: 150000, max: 200000 } }));
  assert.match(l.json.text, /Lead Needs: 5 years/);
  assert.equal(l.json.facts.work_model, "hybrid");
  assert.equal(l.json.facts.salary_max, 200000);
  assert.equal((await handlePosting({ url: "https://nvidia.wd5.myworkdayjobs.com/x/job/y_1" }, {}, reply({}))).status, 404);
});

test("a closed posting is scored without a model call, and isn't tailored for", async () => {
  let calls = 0;
  const t = setup({ repoSeed: { docs: [base] }, services: { jobPosting: async () => ({ status: 200, json: { closed: true, text: "", facts: { closed: true } } }) },
    script: [{ tools: [call("score_fit", { company: "Replicant", role: "Staff PM", url: "https://jobs.ashbyhq.com/r/1" })] }, { tools: [call("tailor_resume", { company: "Replicant", role: "Staff PM", url: "https://jobs.ashbyhq.com/r/1" })] }, { text: "ok" }] });
  t.llm.json = async () => { calls++; return {}; };
  await t.turn({ text: "score this" });
  const out = JSON.parse(toolReply(t.llm, 1));
  assert.equal(out.facts.closed, true);
  assert.match(out.save, /closed/);
  assert.match(toolReply(t.llm, 2), /This posting is closed/);
  assert.equal(t.repo.data.docs.length, 1);
});

test("startup searches use only the hiring sites startups use", async () => {
  let sent;
  const f = async (_, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ results: [] }) }; };
  await handleSearch({ keywords: "Senior PM agents", location: "remote", company: "startup" }, { TAVILY_API_KEY: "k" }, f);
  assert.equal(sent.query, "Senior PM agents startup job remote");
  assert.ok(sent.include_domains.includes("jobs.ashbyhq.com") && !sent.include_domains.some(d => /workday|smartrecruiters/.test(d)));
});
