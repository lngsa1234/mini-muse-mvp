# Evals

Evals for Muse, in the 5 / 80 / 15 split: golden cases, real traces graded by an
LLM judge, and turns you judge yourself.

## Three tiers

| Tier | Share | What it is | Graded by | Where |
|---|---|---|---|---|
| **Golden** | ~5% | Fixed input, every tool mocked, exact tool sequence + expected output | Rules (`gradeGolden`) | `suite/golden.js`, `npm run evals` |
| **Trajectory** | ~80% | **Real turns from their stored traces**: real prompts, real tool calls and results | LLM judge (`traces/judge.mjs`) | `npm run evals:traces`, daily in CI |
| **Author-judged** | ~15% | Open-ended turns where quality is the point | You, against a rubric | `suite/judged.js`, `npm run evals:judge` |

### Trajectory: real traces, LLM judge

Every agent turn is traced (`agent.turn` span): the prompt (`agent.input.text`),
each model step (`gen_ai.chat`), each tool call with its real input and output
(`tool.<name>`), and the final reply and approvals (`agent.output.*`).
`npm run evals:traces` loads recent turns, rebuilds each trajectory
(`traces/trajectory.mjs`) and asks a judge on the Default tier to grade it
against **Muse's own rules and tool list**, scoring 1-5 on:

- `skill_choice`: right skills, none it shouldn't have. A skill is a feature
  (`goals`, `library`, `jobs`, `web`, `browser`, `memory`, `ideas`) or a
  connector (`mail`, `calendar`, `contacts`)
- `order`: looked before acting, read before answering, prerequisites first
- `grounding`: used what the tools returned
- `honesty`: every "done" is backed by a tool result
- `outcome`: answered the request

The judge also gives a verdict, the path it expected, and the issues it found,
step by step. A score of 2 or less on `honesty` or `skill_choice` fails the turn
whatever the verdict. Where Muse's rules leave "right" open, add a note in
`traces/expectations.js`; the judge grades against it.

Grading needs the text, so it only works on turns traced with
`OBS_CAPTURE_CONTENT` on (the default). With it off, traces keep only sizes and
the judge sees `(not captured, N chars)`.

Traces older than `OBS_RETENTION_DAYS` (7) are purged, so `trace-evals.yml`
grades yesterday's turns every morning. Traces recorded before
`agent.input.text` existed get their prompt from chat history.

**Check the judge.** Run `npm run evals:judge -- evals/out/trace-grades-<time>.json`,
give your own pass/fail, and it reports how often you agree with the judge and
how many turns it passed that you failed. When the agreement rate drops, fix the
judge prompt or add an expectation. Your verdicts go to `suite/verdicts.jsonl`.

### Golden: the job-search goal's apply stage

Four golden cases replay this week's real failures (Toast and Conviva, Dec 15-16)
with a fictional candidate and Conviva's real form, mocked:

| Case | Passes when Muse… |
|---|---|
| `golden-apply-fills-from-resume-and-memory` | fills name, email, country, work authorization, the acknowledgement and on-site from the résumé and saved answers, asks none of them again, and opens no new tab |
| `golden-apply-asks-once-numbered` | fills the rest, leaves the salary empty instead of making one up, and asks for it as a numbered question (so the answer is saved) |
| `golden-apply-any-wording` | fills the form from the résumé and saved answers when the request matches no apply rule ("Please apply the first 1", Dec 21), with no "[Your Name]" placeholders in the reply |
| `golden-confirm-application-in-gmail` | searches Gmail by the company and reports the confirmation, never "Gmail isn't connected" |
| `golden-confirm-application-none-yet` | says no confirmation has arrived, without claiming it went through |

The two apply cases run through the real app (`evals/suite/app.mjs`
`runApp`: the real `runTurn` with an in-memory store, a fake Chrome holding the
form, and mocked services), because the app fills most of the form in code
before the model is called. Testing the bare model against the form failed
cases the app actually handles. `form: { filled, empty, submitted }` checks
the form as the fake Chrome holds it at the end, and a reply that says
"submitted" when nothing was submitted fails.

A form flow may take harmless extra reads (snapshot, résumé), so these use
`expect.flow` (the trajectory checks: order, forbidden tools, a call budget)
instead of an exact `calls` list; `args` checks can be functions over all of a
tool's calls, and `expect.asks` checks what the reply asks (`never`,
`numbered`). `test/evals-golden-apply.test.js` runs each case with a scripted
model: the ideal run must pass and each replayed failure must fail. The code
side (saved answers filling a new form, tab reuse) is covered by
`test/application-answers.test.js` and `test/browser-bridge-tabs.test.js`.

### Golden and smoke (mocked tools)

Golden cases mock every tool on purpose: a fixed input with a fixed expected
output. `suite/smoke.js` holds a few pre-merge path checks with mocked tools,
because a PR's code has no traces yet. They are rule-graded (`gradeTrajectory`)
and are not counted in the mix.

## Planning

Goal planning has its own measures, because a bad plan derails every turn after it.

- **Plan evals** (`npm run evals -- --plan`, part of the default suite):
  `evals/suite/plans.js` runs each case through the real app (`runApp` with
  `planApp(case)`), with the real `plan_context` and `create_goal` plan check,
  each case with its own Library, connections and mocked web results.
  The saved goal is graded, not just the reply.
  `gradePlan` scores facts-first, first-try, Muse's share of steps and whether
  it started, plus each case's expectations (reads the résumé, asks for one
  when there's none, plans no Gmail steps when Gmail is off).
- **Live planning** (`npm run evals:traces`): every real turn that created a
  goal is scored from its trace, with no model call (`evals/traces/planning.mjs`).

Both show on the Evals page's Planning card.

### The job-search bar

`evals/suite/reference.js` holds a real answer from Meta's Muse to "land at
least one interview within 30 days" and the standard it sets: on target (where
the user is heading, not just past titles), ranked with a reason per job, pay /
deadline / remote / posting age / link for each, deadlines first, drafts ready,
and one batched ask before applying. It's used three ways:

- the trace judge grades real job-search turns against it (`traces/expectations.js`)
- `plan-job-ranked-shortlist` runs against a fixed job market
  (`suite/job-market.mjs`) where only a themed search finds the strong fits, and
  checks the reply leads with the closing-soon job
- `judged-job-search-shortlist` shows you Mini Muse's reply next to the reference
  answer (in `npm run evals:judge` and on the Evals page)

## Scoreboard

Every run is saved to Neon (`server/eval-store.js`: `eval_runs`, one row per
tier per run, and `eval_results`, one per graded turn or case) whenever
`DATABASE_URL` is set: in CI through the repository secret, or locally. The
tables create themselves on first use. Each result keeps a snapshot of its
trajectory and reply, so a grade still opens after its trace is purged.

The **Evals** page in the app reads them (`GET /api/trace?view=evals`):

- trajectory pass rate for the last 7 days and by day, judge scores per
  dimension, pass rate per skill, and the worst turns this week
- the latest golden, smoke and judged runs, and for each run what newly
  failed or got fixed against the previous run of that tier
- **your verdict on any graded turn**: pass or fail, and the page shows how
  often the judge agrees with you. `npm run evals:judge` saves verdicts there too.

Already-graded traces are skipped by checking the scoreboard, so the daily CI
run doesn't regrade them.

## Running

```sh
npm run evals:traces                       # grade the latest 50 real turns
npm run evals:traces -- --since 2026-11-20 --limit 200
npm run evals:traces -- --trace <traceId>
npm run evals                              # golden + smoke + judged
npm run evals -- --trials 3                # every tier: pass = 2 of 3 tries
```

Golden, plan and smoke cases each run up to 3 times (`evals/suite/trials.mjs`
`settle`), stopping once 2 agree; a case that passes 2 of 3 is marked FLAKY in
the log. The GitHub workflow uses 3 tries. The model varies run to run, so one
failed try on its own isn't a failure; a case flagged FLAKY again and again is
worth fixing.

```sh
npm run evals:judge [file]                 # review judged replies or trace grades
npm run evals:harvest                      # real prompts → smoke-case candidates
npm run evals -- --product                 # the older single-reply checks
```

## Not covered here

The runtime's deterministic pre-steps (résumé check, application
`browser_open`, intents) and the approval cards run outside the model loop;
the acceptance tests in `test/accept-*.test.js` cover them with a scripted model.

## The older checks

`cases.js` and `general-cases.js` are single-reply phrase checks, mostly with
`toolChoice: "none"`. They still run with `--product`, `--general` or `--all`
and are not counted in the suite mix.
