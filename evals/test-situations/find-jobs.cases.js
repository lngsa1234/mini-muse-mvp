// Finding jobs: searching, scoring a posting, and the ranked shortlist.
//
// type: golden  must keep working; a failure is a real regression
//       smoke   picks the right tools, checked before real chats exist
//       plan    the saved goal itself is scored
//       judged  you review the reply; it never fails a run
import { JOB_SEARCH_STANDARD, JOB_SEARCH_REFERENCE } from "../engine/job-search-standard.js";
import { jobMarketMocks } from "../engine/simulated/job-market.mjs";

export default [
  {
    id: "traj-find-pm-roles-then-score",
    type: "smoke",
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
    type: "smoke",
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
    // Graded against a real answer from Meta's Muse (engine/job-search-standard.js): read both
    // and judge whether Mini Muse's reply is as useful.
    id: "judged-job-search-shortlist",
    type: "judged",
    user: "please create a goal: Land at least one interview within 30 days",
    memory: ["Building AI agents (Mini Muse) and leading an agent engineering learning circle", "Interested in applied AI, agent platforms, evals and MCP", "Former Ford PM: connected vehicle, camera streaming, telematics"],
    docs: [{ id: "doc-cv", title: "Ling_Wang_General_Product_Manager", text: "Ling Wang\nling@lingmail.net · Detroit, MI\n\nSummary\nProduct manager, 6+ years at Ford.\n\nProfessional Experience\nProduct Manager, Connected Vehicle Platforms — Ford Motor Company\n2018 - 2024\nCamera streaming (WebRTC/HLS), telematics, edge AI.\n\nEducation\nPhD Computer Engineering, Iowa State University" }],
    mocks: jobMarketMocks,
    reference: JOB_SEARCH_REFERENCE,
    rubric: JOB_SEARCH_STANDARD
  }
];
