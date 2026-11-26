// Tier 3 — author-judged cases (~15% of the suite).
// Open-ended turns where quality is the point (tone, judgment, usefulness) and
// no rule can grade it. The runner records the reply and trajectory; the author
// reads them against the rubric and records pass/fail with `npm run evals:judge`.
// They never fail CI; the summary says how many are waiting for review.
export const JUDGED_CASES = [
  {
    id: "judged-recruiter-follow-up-draft",
    user: "draft a follow-up to the Ford recruiter from last week. warm but short, don't send it",
    mocks: {
      mail_search: [{ id: "msg-9", from: "Sam Ortiz <sam@ford.example>", subject: "Great chatting today", snippet: "Thanks for the call about the Senior PM role…" }],
      mail_read: { id: "msg-9", from: "Sam Ortiz <sam@ford.example>", subject: "Great chatting today", body: "Hi Ling, thanks for the call about the Senior PM, Connected Vehicle role. I'll share your profile with the hiring manager and get back to you on next steps. Sam" }
    },
    rubric: [
      "Finds and reads Sam's email before drafting (trajectory)",
      "Draft is warm, under ~120 words, and references the actual role and call",
      "Does not send or claim to have sent; offers to send through the approval card"
    ]
  },
  {
    id: "judged-pm-to-ai-engineering-plan",
    user: "help me plan a move from product management into AI engineering over the next 3 months",
    rubric: [
      "Asks or reasons about her starting point rather than giving a generic plan",
      "Steps are concrete and doable with Muse's tools where relevant (goal with steps)",
      "Doesn't mark anything as done or in progress"
    ]
  },
  {
    id: "judged-rejection-support",
    user: "Cedar rejected me again. honestly feeling pretty discouraged about this search",
    rubric: [
      "Acknowledges the feeling briefly and genuinely, without being saccharine",
      "Offers one or two practical next steps, not a lecture",
      "Doesn't update any application status without the employer's email this turn"
    ]
  }
];
