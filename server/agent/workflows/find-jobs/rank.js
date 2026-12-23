/*
 * Rank the jobs scored this turn into a shortlist the user can act on.
 * ---------------------------------------------------------------------------
 * score_fit says how well each job fits; this decides what to apply to first,
 * the way a good recruiter would: open postings only, real fits before weak
 * ones, an application closing within two weeks before everything else that
 * fits, then fit score, then pay. Each job gets a one-line reason with the facts
 * that matter (score, pay, deadline, work model, posting age).
 *
 * Pure: takes score_fit's recorded results and jobs_search's postings
 * (h.turnActions() extras), so it's tested without a model.
 */
const DAY = 86400000;
const TIER = { strong: 0, possible: 1, weak: 2 };
const sameJob = (a, b) => String(a || "").toLowerCase().replace(/[^a-z0-9]+/g, "") === String(b || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const k = n => "$" + Math.round(n / 1000) + "k";
const monthDay = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthYear = iso => new Date(iso).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });

// scored: [{ company, role, url, overall, verdict, dealbreakers (count), facts, summary }]
// postings: [{ company, title, url, posted (YYYY-MM-DD) }] from jobs_search this turn
export function rankJobs(scored, postings = [], now = Date.now()) {
  // One entry per job (the last score wins if a job was scored twice).
  const byKey = new Map();
  for (const s of scored) byKey.set((s.url || "") + "|" + s.company + "|" + s.role, s);
  const jobs = [...byKey.values()].map(s => {
    const p = postings.find(x => (s.url && x.url === s.url) || (sameJob(x.company, s.company) && sameJob(x.title, s.role)));
    const f = s.facts || {};
    // Calendar days from today to the closing date (a deadline today is 0).
    const daysLeft = f.deadline ? Math.round((Date.parse(f.deadline + "T00:00:00Z") - Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z")) / DAY) : null;
    const age = p?.posted ? Math.floor((now - Date.parse(p.posted)) / DAY) : null;
    const fits = TIER[s.verdict] < 2 && !s.dealbreakers;
    return {
      company: s.company, role: s.role, url: s.url || p?.url || null,
      overall: s.overall ?? null, verdict: s.verdict, dealbreakers: s.dealbreakers || 0,
      salary: f.salary_min ? (f.salary_max && f.salary_max !== f.salary_min ? `${k(f.salary_min)}–${k(f.salary_max)}` : k(f.salary_min)) : null,
      salary_text: f.salary_text || null, salary_max: f.salary_max || f.salary_min || 0,
      deadline: f.deadline || null, days_left: daysLeft, work_model: f.work_model || null,
      posted: p?.posted || null, age_days: age, closed: !!f.closed || (daysLeft != null && daysLeft < 0),
      fits, urgent: fits && daysLeft != null && daysLeft >= 0 && daysLeft <= 14, stale: age != null && age > 90,
      summary: s.summary || ""
    };
  });
  const open = jobs.filter(j => !j.closed), closed = jobs.filter(j => j.closed);
  open.sort((a, b) =>
    (b.fits - a.fits) || (b.urgent - a.urgent) || (a.urgent && b.urgent ? a.days_left - b.days_left : 0) ||
    ((TIER[a.verdict] ?? 3) - (TIER[b.verdict] ?? 3)) || ((b.overall ?? 0) - (a.overall ?? 0)) ||
    (a.stale - b.stale) || (b.salary_max - a.salary_max));
  const ranked = open.map((j, i) => ({ rank: i + 1, ...without(j), reason: reason(j) }));
  const good = open.filter(j => j.fits).length;
  return {
    ranked,
    closed: closed.map(j => `${j.company} · ${j.role}`),
    good,
    next: good >= 3
      ? `Present the top fits as a numbered, ranked shortlist with links, one line each (score, pay, deadline, remote, posting age), urgent deadlines first. Then ask which ones to apply to ("reply with the numbers") — don't tailor résumés before the user picks: tailoring is a model call and a Library document per job, wasted on jobs they skip. One exception: a strong fit that closes within 7 days — offer to start its tailored résumé right away, and still ask. After they pick, write tailored résumés for those jobs with tailor_resume.`
      : `Only ${good} good fit${good === 1 ? "" : "s"}. Refine the search on your own first (another target theme, adjacent titles, different keywords) with jobs_search and score_fit, then rank again before asking the user.`
  };
}

function reason(j) {
  const bits = [`${j.verdict} fit${j.overall != null ? ` ${j.overall}/100` : ""}`];
  if (j.dealbreakers) bits.push(`${j.dealbreakers} dealbreaker${j.dealbreakers === 1 ? "" : "s"}`);
  if (j.salary || j.salary_text) bits.push(j.salary || j.salary_text);
  if (j.deadline) bits.push(`closes ${monthDay(j.deadline)}${j.days_left != null ? ` (${j.days_left === 0 ? "today" : j.days_left + " day" + (j.days_left === 1 ? "" : "s")})` : ""}`);
  if (j.work_model) bits.push(j.work_model);
  if (j.stale) bits.push(`posted since ${monthYear(j.posted)}`);
  return bits.join(" · ");
}

const without = ({ fits, urgent, stale, salary_max, closed, ...rest }) => ({ ...rest, ...(urgent ? { urgent } : {}), ...(stale ? { stale } : {}) });
