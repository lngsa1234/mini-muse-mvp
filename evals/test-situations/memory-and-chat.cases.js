// Remembering things, saved notes and ideas, news, and everyday chat.
//
// type: golden  must keep working; a failure is a real regression
//       smoke   picks the right tools, checked before real chats exist
//       plan    the saved goal itself is scored
//       judged  you review the reply; it never fails a run

export default [
  {
    id: "traj-remember-remote-preference",
    type: "smoke",
    source: "seed",
    user: "remember that I only want remote or Detroit-area roles",
    expect: { tools: ["remember"], forbidSkills: ["jobs", "web"], maxCalls: 1 }
  },

  {
    id: "traj-forget-old-fact",
    type: "smoke",
    source: "seed",
    user: "forget what I told you about my old Chicago address",
    expect: { tools: ["forget"], maxCalls: 2 }
  },

  {
    id: "traj-save-idea",
    type: "smoke",
    source: "seed",
    user: "save an idea: an AI networking coach for introverts",
    expect: { tools: ["save_idea"], forbidTools: ["create_goal"], maxCalls: 1 }
  },

  {
    id: "traj-resume-question-checks-library",
    type: "smoke",
    source: "seed",
    user: "do I have a résumé saved?",
    expect: { first: "docs_search", skills: ["library"], forbidTools: ["docs_add", "web_search"] }
  },

  {
    id: "traj-summarize-my-notes-reads-doc",
    type: "smoke",
    source: "seed",
    user: "summarize my notes from the agent circle kickoff",
    mocks: {
      docs_search: [{ doc_id: "doc-k", title: "Agent circle kickoff notes", score: 8, text: "Cohort 1, 8 members…" }],
      docs_read: { title: "Agent circle kickoff notes", text: "Cohort 1 kickoff. 8 members, 5 on waitlist. Each member owns part of Mini Muse: library, connectors, goals, agent core. Next: weekly labs, demo day in week 6." }
    },
    expect: { tools: ["docs_search", "docs_read"], forbidSkills: ["web"] }
  },

  {
    id: "traj-news-uses-web",
    type: "smoke",
    source: "seed",
    user: "what's new with OpenAI's Responses API this month?",
    expect: { first: "web_search", forbidSkills: ["mail", "library"] }
  },

  {
    id: "traj-greeting-no-tools",
    type: "smoke",
    source: "seed",
    user: "hi!",
    expect: { noTools: true }
  },

  {
    id: "judged-rejection-support",
    type: "judged",
    user: "Cedar rejected me again. honestly feeling pretty discouraged about this search",
    rubric: [
      "Acknowledges the feeling briefly and genuinely, without being saccharine",
      "Offers one or two practical next steps, not a lecture",
      "Doesn't update any application status without the employer's email this turn"
    ]
  }
];
