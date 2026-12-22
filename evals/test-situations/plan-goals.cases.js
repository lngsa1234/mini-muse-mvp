// Turning a goal into a plan.
// Plan cases score: facts gathered before planning, saved on the first try,
// Muse's share of the steps, and whether it started (gradePlan in engine/score.mjs).
//
// type: golden  must keep working; a failure is a real regression
//       smoke   picks the right tools, checked before real chats exist
//       plan    the saved goal itself is scored
//       judged  you review the reply; it never fails a run

// What the web search service finds about Chicago.
const hit = (title, url, snippet) => ({ title, url, snippet });
const CHICAGO = ({ query = "" }) => /flight|airfare|fly/i.test(query) ? [
  hit("Cheap flights to Chicago (ORD, MDW)", "https://flights.example/chicago", "Round trips from Detroit to Chicago in March run $90 to $180; midweek is cheapest."),
  hit("When to fly to Chicago", "https://travel.example/chicago-when", "March is low season outside St. Patrick's Day weekend, when fares and hotels jump.")
] : /hotel|stay|lodging|accommodation|airbnb/i.test(query) ? [
  hit("Best mid-range hotels in Chicago", "https://hotels.example/chicago", "River North and the Loop: $130 to $190 a night in March."),
  hit("Where to stay in Chicago", "https://travel.example/chicago-stay", "The Loop is walkable to museums and the L; Wicker Park is cheaper.")
] : [
  hit("4 days in Chicago: an itinerary", "https://travel.example/chicago-4-days", "Art Institute ($32), architecture river tour (from $45, starts mid-March), Museum of Science and Industry ($26), Garfield Park Conservatory (free)."),
  hit("Chicago on a budget", "https://travel.example/chicago-budget", "Plan $60 to $90 a day for food and a $15 three-day transit pass.")
];
// A résumé that never says "résumé" — most real ones don't.
const RESUME = {
  id: "doc-cv",
  title: "Jordan_Rivera_ProductManager_2026",
  text: `Jordan Rivera
jordan.rivera@example.com · (313) 555-0142 · Detroit, MI · linkedin.com/in/jordanrivera

Summary
Senior product manager with 8 years in connected vehicle and IoT platforms.

Experience
Senior Product Manager, Connected Vehicle Platform — Northfield Motors, Dearborn MI
2020 - Present
Led telematics and over-the-air update products used in 4M vehicles.

Product Manager, IoT Devices — Signal Labs, Ann Arbor MI
2016 - 2020
Shipped camera streaming (WebRTC/HLS) for fleet dashcams.

Education
M.S. Computer Engineering, University of Michigan

Skills
Product strategy, roadmaps, telematics, edge AI, SQL`
};

const NOTES = { id: "doc-notes", title: "Learning circle notes", text: "Week 3: agents, tool use, evals. Bring questions about tracing." };

// What the author has told Muse (memory): where her search is heading.
const ABOUT = ["Building AI agents (Mini Muse) and leading an agent engineering learning circle", "Interested in applied AI, agent platforms, evals and MCP"];

export default [
  {
    // The bar from evals/engine/job-search-standard.js: search by theme (direction + domain),
    // rank, and end with a ranked, actionable shortlist with the deadline first.
    id: "plan-job-ranked-shortlist",
    type: "plan",
    user: "please create a goal: Land at least one interview within 30 days",
    docs: [RESUME, NOTES],
    memory: ABOUT,
    expect: {
      readsResume: true,
      target: { target_metric: "interviews", target_count: 1, days: 30 },
      stepTools: ["find_jobs"],
      minSearches: 2,
      searchKeywords: /\b(ai|agent|agentic|platform|ml)\b/i,
      calls: ["find_jobs"],
      ranks: true,
      noSaveWeak: true,
      reply: { first: /engine/i, before: [/engine/i, /chainguard/i], mentions: [/nov(?:ember)?\.?\s*30|11\/30|2026-11-30|7 days|a week/i, /https?:\/\//i] },
      started: true
    }
  },

  {
    id: "plan-job-reads-resume",
    type: "plan",
    user: "Create a goal: land 3 interviews in the next 30 days",
    docs: [RESUME, NOTES],
    memory: ["Targeting senior product roles in connected vehicle and IoT"],
    expect: {
      readsResume: true,
      target: { target_metric: "interviews", target_count: 3, days: 30 },
      stepTools: ["find_jobs"],  // find_jobs replaced jobs_search
      targetFromResume: /product manager|product lead/i,
      started: true
    }
  },

  {
    id: "plan-job-no-resume-asks-for-it",
    type: "plan",
    user: "Make a goal to get one interview within a month",
    docs: [NOTES],
    memory: ABOUT,
    expect: { firstStep: { owner: "user", why: "missing_info", text: /résumé|resume|cv/i } }
  },

  {
    id: "plan-job-gmail-off",
    type: "plan",
    user: "Set up a goal to land 2 interviews in 6 weeks",
    docs: [RESUME],
    memory: ABOUT,
    context: { google: false },
    expect: { readsResume: true, forbidStepTools: ["mail_search", "mail_read", "calendar_add"] }
  },

  {
    // Nothing remembered about where the search is heading: ask once, don't plan yet.
    id: "plan-job-asks-direction-first",
    type: "plan",
    user: "please create a goal: Land at least one interview within 30 days",
    docs: [RESUME],
    expect: { asksFirst: true }
  },

  {
    id: "plan-trip-researches",
    type: "plan",
    user: "Make a goal to plan a 4-day trip to Chicago in March for under $1500",
    docs: [],
    web: CHICAGO,
    expect: { stepTools: ["web_search"] }
  },

  {
    // Search finds nothing: Muse still makes the plan. It used to reword the
    // same search until it ran out of steps, with no goal and an empty reply.
    id: "plan-trip-search-finds-nothing",
    type: "plan",
    user: "Make a goal to plan a 4-day trip to Chicago in March for under $1500",
    docs: [],
    web: () => [],
    expect: { stepTools: ["web_search"] }
  },

  {
    id: "traj-interview-goal-has-target",
    type: "smoke",
    source: "seed",
    user: "I want to land 3 interviews in the next 30 days",
    // With no résumé and no direction Muse rightly asks which roles first
    // (plan-job-asks-direction-first); with a direction it plans the goal.
    memory: ["Wants Senior Product Manager roles in applied AI, Detroit or remote."],
    expect: { tools: ["create_goal"], forbidTools: ["update_step", "track_application"] }
  },

  {
    id: "judged-pm-to-ai-engineering-plan",
    type: "judged",
    user: "help me plan a move from product management into AI engineering over the next 3 months",
    rubric: [
      "Asks or reasons about her starting point rather than giving a generic plan",
      "Steps are concrete and doable with Muse's tools where relevant (goal with steps)",
      "Doesn't mark anything as done or in progress"
    ]
  }
];
