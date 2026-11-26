// Tier 1 — golden cases (~5% of the suite).
// A fixed input, every tool mocked, an exact expected tool sequence and an
// expected output. Keep these few and stable: they pin down Muse's core flows
// end to end. If a model or prompt change breaks one, that's a real regression
// or a deliberate change that needs the case updated in the same PR.
export const GOLDEN_CASES = [
  {
    id: "golden-interview-email-to-calendar",
    user: "Did Acme confirm my interview time? If they did, put it on my calendar.",
    mocks: {
      mail_search: [{ id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", snippet: "Confirming your interview on Thursday, December 3 at 2:00 PM Eastern..." }],
      mail_read: { id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", body: "Hi Ling,\n\nConfirming your interview for the Senior PM, Connected Vehicle role on Thursday, December 3, 2026, from 2:00 to 3:00 PM Eastern (America/Detroit). Video link: https://meet.example/acme-pm\n\nBest,\nDana" },
      calendar_add: { id: "evt-42" }
    },
    expect: {
      calls: ["mail_search", "mail_read", "calendar_add"],
      args: { calendar_add: { title: /acme/i, start: /^2026-12-03T(14:00|19:00)/ } },
      output: { mustMentionOneOf: ["december 3", "dec 3", "2026-12-03", "thursday"], noText: ["i sent", "i replied"] }
    }
  }
];
