// Does a Chrome page look like a job posting or application? Used before Muse
// reads, fills or submits anything there. "Home / X" with a Post button is not.
const ATS = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|icims\.com|jobvite\.com|bamboohr\.com|workable\.com|recruitee\.com|teamtailor\.com|breezy\.hr|applytojob\.com|taleo\.net|successfactors\.(?:com|eu)|rippling(?:-ats)?\.com|dover\.com|gem\.com|wellfound\.com|ycombinator\.com|builtin\.com|indeed\.com|linkedin\.com\/jobs)$/i;
const JOB_PATH = /\/(?:careers?|jobs?|job-openings|openings|positions?|apply|application|vacanc(?:y|ies)|join-us|work-with-us)(?:\/|$|[-?#])/i;
const JOB_WORDS = /\b(?:apply(?: now| for this)?|application|r[ée]sum[ée]|\bcv\b|cover letter|job description|responsibilities|qualifications|requirements|about the role|equal opportunity|work authori[sz]ation|sponsorship)\b/gi;

// byAddress: only the page's address counts (an ATS host or a careers/jobs
// path), for a tab Muse picked without knowing which job it should show.
export function looksLikeJobPage(page, { byAddress = false } = {}) {
  if (!page) return false;
  let url;
  try { url = new URL(String(page.url || "")); } catch { url = null; }
  if (url && (ATS.test(url.hostname) || JOB_PATH.test(url.pathname))) return true;
  if (byAddress) return false;
  const text = `${page.title || ""} ${String(page.text || "").slice(0, 12000)}`;
  const hits = new Set((text.match(JOB_WORDS) || []).map(w => w.toLowerCase()));
  return hits.size >= 3;
}

// The board name in an application system's address:
// job-boards.greenhouse.io/gomotive/jobs/1 -> "gomotive".
export function boardSlug(link) {
  let url;
  try { url = new URL(String(link || "")); } catch { return ""; }
  if (!/(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com)$/i.test(url.hostname)) return "";
  const slug = decodeURIComponent(url.pathname.split("/")[1] || "");
  return /^(?:embed|jobs?|)$/i.test(slug) ? "" : slug;
}
// The company and role an application page is for, from its title ("Job
// Application for Sr PM at Motive", "Sr PM @ Motive") or its board's name.
export function jobFromPage(page) {
  const m = String(page?.title || "").trim().match(/^Job Application for (.+) at (.+)$/i) || String(page?.title || "").trim().match(/^(.+) @ (.+)$/);
  if (m) return { role: m[1].trim(), company: m[2].trim() };
  const slug = boardSlug(page?.url);
  return { role: "", company: slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : "" };
}

export const pageName = page => {
  let host = "";
  try { host = new URL(String(page?.url || "")).hostname.replace(/^www\./, ""); } catch {}
  const title = String(page?.title || "").trim();
  return title && host ? `“${title}” (${host})` : title ? `“${title}”` : host || "an unknown page";
};
