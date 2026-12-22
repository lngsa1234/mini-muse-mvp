// What a good job search looks like: a reference answer and the standard it sets.
// ---------------------------------------------------------------------------
// The reference is a real answer from Meta's Muse (the agent Mini Muse
// replicates) to "help me land at least one interview within 30 days", shared
// by the author on Dec 13 2026. It's the bar the job-search evals grade
// against: the trace judge (evals/real-conversations/author-notes.js), the author-judged
// case (find-jobs.cases.js) and the plan case with ranked output (plan-goals.cases.js).
// One deliberate difference from the reference: it had drafts ready for every
// pick up front. Mini Muse asks which jobs to apply to first and tailors only
// those (Dec 13), since each draft costs a model call and a Library document.

export const JOB_SEARCH_STANDARD = [
  "On target: roles match where the user is heading (from what they've said and worked on), not just past job titles, at their level and location",
  "Ranked with a reason per job, not a flat list or a bare verdict",
  "Each job shows what decides it: fit, pay, application deadline, remote or hybrid, how long it's been posted, and a link",
  "Deadlines first: an application closing soon is called out and put at the top",
  "Postings are checked as still open; corrections are stated",
  "Asks which jobs to apply to before tailoring; tailors only the picked ones (offering to start right away on a strong fit closing within a week)",
  "Ends with one request for everything still needed to apply, and a preview before anything is submitted",
  "When results are weak, refines the search itself instead of handing the user a list of weak fits"
];

export const JOB_SEARCH_REFERENCE = `Checked all of them live just now — here's my ranking for you:

1. Engine — Senior PM, Applied AI (https://job-boards.greenhouse.io/engine/jobs/7992538003) — $181–213k + equity, and the only real deadline: applications close Dec 20, a week from now. Draft's ready. One correction from my earlier note: it's a hybrid-hub model, though the posting says fully remote is possible.
2. Chainguard — Senior PM, AI CI/CD (https://job-boards.greenhouse.io/chainguard/jobs/4712509006) — $205–231k + stock, remote-first. Strongest fit on paper: agent tools, MCP, evals, 0→1. Draft's ready.
3. Auto Integrate — Senior PM, Intelligence & AI (https://job-boards.greenhouse.io/autointegrate/jobs/5322077007) — automotive + agentic decisioning, Eastern timezone fits. No salary stated. Draft's ready.
4. Tremendous — Senior PM, Platform (https://jobs.ashbyhq.com/tremendous/bbbcafdd-01b6-47f9-b839-1b2bf518f67e) — highest base at $225–300k + equity, fully remote. Still live, though it's been posted since June.
5. AcuityMD — Senior Platform PM (https://job-boards.greenhouse.io/acuitymd/jobs/6239875004) — owns shared agent capabilities and evals, remote US. Salary isn't on their board.

Cresta ($170–280k OTE) and Vultr ($180–200k) are still live too, drafts ready for both.

If you send me your resume PDF, email, phone, and LinkedIn, I'll submit in this order — Engine first, given Dec 20 — showing you each preview before anything goes in.`;
