# Evals

Live evals run Muse's real system prompt, tools and agent loop against the real
model. Only tool execution is mocked. They cost a little per run, so they run on
PRs that touch the agent (see `.github/workflows/evals.yml`) and by hand.

## The suite: three tiers

| Tier | Share | What it is | Graded by | Fails CI? |
|---|---|---|---|---|
| **Golden** (`suite/golden.js`) | ~5% | Fixed input, every tool mocked, exact tool sequence + expected output | `gradeGolden`: exact calls, argument match, reply checks | Yes |
| **Trajectory** (`suite/trajectory.js`) | ~80% | Real user prompts | `gradeTrajectory`: right **skills** and **tools**, in the right order | Yes |
| **Author-judged** (`suite/judged.js`) | ~15% | Open-ended turns where quality is the point | You, against each case's rubric | No, it reports how many are waiting |

`test/evals-suite.test.js` fails if the mix drifts more than 5 points from
5 / 80 / 15, so adding golden cases means adding trajectory cases too.

**Skills** are Muse's features (`goals`, `library`, `jobs`, `web`, `browser`,
`memory`, `ideas`), with connector tools counted as their connector (`mail`,
`calendar`, `contacts`). A skill path is the sequence of skills used, with
repeats collapsed: `jobs_search → score_fit → track_application` is `jobs → goals`.

### Trajectory expectations

```js
expect: {
  skills: ["jobs", "goals"],                 // used in this order (gaps allowed)
  tools: ["jobs_search", "score_fit"],       // called in this order (gaps allowed)
  anyOrder: ["mail_send"],                   // called at some point
  first: "mail_search",                      // the first tool
  before: [["browser_open", "browser_click"]], // if click happens, open happened earlier
  forbidTools: ["web_search"], forbidSkills: ["mail"],
  maxCalls: 3, noTools: true
}
```

Expect only what matters. Over-specified paths fail on harmless variations.

### Mocks

Unmocked tools return the defaults in `suite/mocks.js`. A case's `mocks`
overrides them: a value, an array (one per call, last repeats), a function
`(input, n) => value`, or `{ error: "…" }`. Golden cases are strict: calling a
tool the case doesn't mock fails the case.

## Running

```sh
npm run evals                          # the suite (golden + trajectory + judged)
npm run evals -- --trajectory --trials 3   # pass = at least 2 of 3 runs
npm run evals -- --only traj-calendar-tomorrow
npm run evals -- --product             # the older single-reply checks (cases.js)
npm run evals -- --all                 # suite + product + general checks
npm run evals:judge                    # review the latest judged replies
npm run evals:harvest                  # pull real prompts from chat history
```

## Workflow

1. **Harvest real prompts.** `npm run evals:harvest` reads your chat history
   (needs `DATABASE_URL`) and writes `evals/out/candidates.json`, with the tools
   Muse actually used for each prompt. Fix each `expect` to the trajectory it
   *should* take, strip anything private, and move it into `trajectory.js` with
   `source: "chat:<id>"`. Replace the `seed` cases as real ones come in.
2. **Judge.** After a run with `--judged` (locally, or the `judged-replies`
   artifact from CI), run `npm run evals:judge [file]`. Verdicts are appended to
   `suite/verdicts.jsonl`; commit it so the history stays with the repo.
3. **Promote.** When a judged case keeps passing in the same way, turn what you
   check for into a trajectory expectation. When a real failure shows up, add
   it as a trajectory case.

## Not covered here

The runtime's deterministic pre-steps (résumé check, application
`browser_open`, intents) and the approval cards run outside the model loop;
the acceptance tests in `test/accept-*.test.js` cover them with a scripted model.

## The older checks

`cases.js` and `general-cases.js` are single-reply phrase checks, mostly with
`toolChoice: "none"`. They still run with `--product`, `--general` or `--all`
and are not counted in the suite mix.
