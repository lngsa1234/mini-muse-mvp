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

### Golden and smoke (mocked tools)

Golden cases mock every tool on purpose: a fixed input with a fixed expected
output. `suite/smoke.js` holds a few pre-merge path checks with mocked tools,
because a PR's code has no traces yet. They are rule-graded (`gradeTrajectory`)
and are not counted in the mix.

## Running

```sh
npm run evals:traces                       # grade the latest 50 real turns
npm run evals:traces -- --since 2026-11-20 --limit 200
npm run evals:traces -- --trace <traceId>
npm run evals                              # golden + smoke + judged
npm run evals -- --smoke --trials 3        # pass = at least 2 of 3 runs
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
