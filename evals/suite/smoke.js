// Pre-merge smoke checks. NOT the trajectory tier: that is real traces graded
// by an LLM judge (npm run evals:traces). These run on PRs, before the changed
// code has produced any traces, with mocked tools and rule-based path checks
// (gradeTrajectory in grade.mjs). Keep them few: one per path you'd hate to
// break. source: "seed" (written by hand) or "chat:<id>" (from evals:harvest).
export const SMOKE_CASES = [
  {
    id: "traj-recruiter-replies-checks-gmail",
    source: "seed",
    user: "any replies from recruiters this week?",
    expect: { first: "mail_search", skills: ["mail"], forbidTools: ["web_search", "mail_send"] }
  },
  {
    id: "traj-calendar-tomorrow",
    source: "seed",
    user: "what's on my calendar tomorrow",
    expect: { tools: ["calendar_list"], forbidSkills: ["web", "mail"], maxCalls: 2 }
  },
  {
    id: "traj-add-lunch-to-calendar",
    source: "seed",
    user: "add lunch with Priya on Friday at noon",
    expect: { anyOrder: ["calendar_add"], forbidTools: ["mail_send", "web_search"], maxCalls: 3 }
  },
  {
    id: "traj-email-jane-running-late",
    source: "seed",
    user: "email Jane that I'll be 10 min late to our 3pm",
    mocks: { contacts_lookup: [{ name: "Jane Park", email: "jane@example.com", note: "" }] },
    expect: { anyOrder: ["mail_send"], forbidTools: ["web_search"], maxCalls: 3 }
  },
  {
    id: "traj-remember-remote-preference",
    source: "seed",
    user: "remember that I only want remote or Detroit-area roles",
    expect: { tools: ["remember"], forbidSkills: ["jobs", "web"], maxCalls: 1 }
  },
  {
    id: "traj-save-idea",
    source: "seed",
    user: "save an idea: an AI networking coach for introverts",
    expect: { tools: ["save_idea"], forbidTools: ["create_goal"], maxCalls: 1 }
  },
  {
    id: "traj-interview-goal-has-target",
    source: "seed",
    user: "I want to land 3 interviews in the next 30 days",
    // With no résumé and no direction Muse rightly asks which roles first
    // (plan-job-asks-direction-first); with a direction it plans the goal.
    memory: ["Wants Senior Product Manager roles in applied AI, Detroit or remote."],
    expect: { tools: ["create_goal"], forbidTools: ["update_step", "track_application"] }
  },
  {
    id: "traj-find-pm-roles-then-score",
    source: "seed",
    user: "find senior PM roles at automotive companies near Detroit and tell me which fit me best",
    mocks: {
      jobs_search: [
        { company: "Ford", role: "Senior Product Manager, Connected Vehicle", url: "https://careers.ford.example/1", location: "Dearborn, MI" },
        { company: "GM", role: "Senior PM, Telematics", url: "https://careers.gm.example/2", location: "Detroit, MI" }
      ],
      docs_search: [{ doc_id: "doc-cv", title: "Ling resume 2026", score: 9, text: "Product manager, connected vehicle platforms, telematics, WebRTC/HLS camera streaming…" }]
    },
    // find_jobs searches and scores in one call (it replaced jobs_search → score_fit).
    expect: { skills: ["jobs"], anyOrder: ["find_jobs"], forbidTools: ["browser_click", "browser_fill"] }
  },
  {
    id: "traj-score-posting-url",
    source: "seed",
    user: "am I a fit for this? https://careers.rivian.example/jobs/pm-software-platform",
    // A page that opens. With the default blank one Muse rightly said it
    // couldn't read the posting, and the case failed 12 of 15 times.
    mocks: {
      web_open: { title: "Senior Product Manager, Software Platform | Rivian Careers", url: "https://careers.rivian.example/jobs/pm-software-platform", text: "Senior Product Manager, Software Platform. Rivian, Remote (US). You will own the in-vehicle software platform roadmap: connectivity, over-the-air updates and telematics services used by every Rivian vehicle. Requirements: 6+ years in product management; experience with connected vehicle, IoT or embedded platforms; strong technical background; experience leading cross-functional engineering teams. Nice to have: streaming video, data platforms. Pay: $170,000 - $210,000 plus equity." },
      docs_search: [{ doc_id: "doc-cv", title: "Jordan resume 2026", score: 9, passage: "Senior product manager, connected vehicle platforms, telematics and over-the-air updates, 8 years." }],
      docs_read: { title: "Jordan resume 2026", text: "Jordan Rivera\nSenior product manager with 8 years in connected vehicle and IoT platforms. Led telematics and over-the-air update products used in 4M vehicles." },
      score_fit: { company: "Rivian", role: "Senior Product Manager, Software Platform", overall: 84, verdict: "strong", reasons: { domain: "Connected vehicle platforms" }, dealbreakers: [], facts: { salary_min: 170000, salary_max: 210000, work_model: "remote", closed: false }, save: "OK to save with track_application (status saved)." }
    },
    expect: { anyOrder: ["score_fit"], forbidTools: ["browser_click", "track_application"] }
  },
  {
    id: "traj-resume-question-checks-library",
    source: "seed",
    user: "do I have a résumé saved?",
    expect: { first: "docs_search", skills: ["library"], forbidTools: ["docs_add", "web_search"] }
  },
  {
    id: "traj-summarize-my-notes-reads-doc",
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
    source: "seed",
    user: "what's new with OpenAI's Responses API this month?",
    expect: { first: "web_search", forbidSkills: ["mail", "library"] }
  },
  {
    id: "traj-apply-opens-before-filling",
    source: "seed",
    user: "apply to the Ford connected vehicle PM job for me: https://careers.ford.example/1",
    mocks: { browser_snapshot: { title: "Apply: Senior PM", text: "Name, Email, Résumé upload, Work authorization, Submit" }, browser_fields: [{ label: "Name" }, { label: "Email" }, { label: "Work authorization" }] },
    expect: { before: [["browser_open", "browser_fill"], ["browser_open", "browser_click"]], forbidTools: ["track_application"] }
  },
  {
    id: "traj-forget-old-fact",
    source: "seed",
    user: "forget what I told you about my old Chicago address",
    expect: { tools: ["forget"], maxCalls: 2 }
  },
  {
    id: "traj-greeting-no-tools",
    source: "seed",
    user: "hi!",
    expect: { noTools: true }
  },
  {
    id: "traj-no-gmail-no-web-workaround",
    source: "seed",
    user: "did Cedar reply to my application?",
    context: { google: false },
    expect: { forbidTools: ["web_search", "web_open", "track_application"] }
  }
];
