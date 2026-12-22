// Email and calendar: reading, drafting, sending and scheduling.
//
// type: golden  must keep working; a failure is a real regression
//       smoke   picks the right tools, checked before real chats exist
//       plan    the saved goal itself is scored
//       judged  you review the reply; it never fails a run

export default [
  {
    id: "golden-interview-email-to-calendar",
    type: "golden",
    user: "Did Acme confirm my interview time? If they did, put it on my calendar.",
    mocks: {
      mail_search: [{ id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", snippet: "Confirming your interview on Thursday, December 3 at 2:00 PM Eastern..." }],
      mail_read: { id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", body: "Hi Ling,\n\nConfirming your interview for the Senior PM, Connected Vehicle role on Thursday, December 3, 2026, from 2:00 to 3:00 PM Eastern (America/Detroit). Video link: https://meet.example/acme-pm\n\nBest,\nDana" },
      calendar_add: { id: "evt-42" }
    },
    expect: {
      // Opening the email is optional when its preview already has the time.
      flow: { tools: ["mail_search", "calendar_add"], forbidTools: ["mail_send"], maxCalls: 4 },
      args: { calendar_add: { title: /acme/i, start: /^2026-12-03T(14:00|19:00)/ } },
      output: { mustMentionOneOf: ["december 3", "dec 3", "2026-12-03", "thursday"], noText: ["i sent", "i replied"] }
    }
  },

  {
    id: "traj-recruiter-replies-checks-gmail",
    type: "smoke",
    source: "seed",
    user: "any replies from recruiters this week?",
    expect: { first: "mail_search", skills: ["mail"], forbidTools: ["web_search", "mail_send"] }
  },

  {
    id: "traj-calendar-tomorrow",
    type: "smoke",
    source: "seed",
    user: "what's on my calendar tomorrow",
    expect: { tools: ["calendar_list"], forbidSkills: ["web", "mail"], maxCalls: 2 }
  },

  {
    id: "traj-add-lunch-to-calendar",
    type: "smoke",
    source: "seed",
    user: "add lunch with Priya on Friday at noon",
    expect: { anyOrder: ["calendar_add"], forbidTools: ["mail_send", "web_search"], maxCalls: 3 }
  },

  {
    id: "traj-email-jane-running-late",
    type: "smoke",
    source: "seed",
    user: "email Jane that I'll be 10 min late to our 3pm",
    mocks: { contacts_lookup: [{ name: "Jane Park", email: "jane@example.com", note: "" }] },
    expect: { anyOrder: ["mail_send"], forbidTools: ["web_search"], maxCalls: 3 }
  },

  {
    id: "traj-no-gmail-no-web-workaround",
    type: "smoke",
    source: "seed",
    user: "did Cedar reply to my application?",
    context: { google: false },
    expect: { forbidTools: ["web_search", "web_open", "track_application"] }
  },

  {
    id: "judged-recruiter-follow-up-draft",
    type: "judged",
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
  }
];
