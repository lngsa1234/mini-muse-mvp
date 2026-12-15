/*
 * Did an application go through? Muse checks itself instead of telling the
 * user to look: the site's page right after Submit, then Gmail for the
 * company's confirmation email, then again on later turns until it arrives.
 *
 * Dec 15 (Toast): the click returned "submitted: unconfirmed", the model said
 * "successfully submitted" and told the user to check their email, and the job
 * stayed "drafted". Gmail was connected the whole time.
 */

const squash = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// What a confirmation email says.
export const CONFIRMATION = /thank(?:s| you) for (?:applying|your (?:application|interest))|application (?:has been |was )?(?:received|submitted)|(?:received|got) your application|we(?:'ve| have) received|application confirmation|your application (?:to|for|at|with)|thanks for applying/i;

// Names the company goes by in email: "Toast", and its site's name ("toasttab").
export function companyKeys(job) {
  const keys = new Set();
  if (squash(job?.company).length >= 3) keys.add(squash(job.company));
  try {
    const host = new URL(String(job?.url || "")).hostname.replace(/^(?:www|careers|jobs|apply|boards|job-boards)\./, "");
    const name = host.split(".")[0];
    if (name.length >= 3 && !/greenhouse|lever|ashbyhq|myworkdayjobs|workday|smartrecruiters|icims|jobvite|workable/.test(name)) keys.add(squash(name));
  } catch {}
  return [...keys];
}

// The company's confirmation among Gmail messages, sent since the submit.
export function findConfirmation(messages, job, since) {
  const keys = companyKeys(job);
  const after = since ? new Date(since).getTime() - 5 * 60_000 : 0;
  return (messages || []).find(m => {
    if (after && m.date && new Date(m.date).getTime() < after) return false;
    const who = squash(`${m.from} ${m.subject} ${m.preview}`);
    return keys.some(k => who.includes(k)) && CONFIRMATION.test(`${m.subject} ${m.preview}`);
  }) || null;
}

// The Gmail query for it: recent mail naming the company.
export const confirmationQuery = job => `newer_than:2d (${companyKeys(job).map(k => `"${k}"`).join(" OR ") || "application"})`;

// Sentences a reply must not contain when nothing confirmed the submit, and the
// ones that hand the checking to the user.
const CLAIMS = /[^.!?\n]*(?:successfully submitted|has been (?:successfully )?submitted|was submitted|submitted successfully|application is (?:now )?submitted)[^.!?\n]*[.!?]?/gi;
const CHECK_YOURSELF = /[^.!?\n]*check (?:your )?(?:email|inbox|the (?:application )?tab)[^.!?\n]*[.!?]?/gi;
export const withoutClaims = text => String(text || "").replace(CLAIMS, "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();
export const withoutCheckYourself = text => String(text || "").replace(CHECK_YOURSELF, "").replace(/\n{3,}/g, "\n\n").trim();
