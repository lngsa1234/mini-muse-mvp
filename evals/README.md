# Evals

Evals check whether Muse behaves well. There are two kinds:

- **Test situations**: made-up situations with a known right answer, run before
  you rely on a change.
- **Real conversations**: your actual chats, graded the next morning.

## Where things are

```
evals/
  test-situations/          what Muse should handle; start here
    apply-to-jobs.cases.js        fill the form, submit, confirm by email
    find-jobs.cases.js            search, score a posting, ranked shortlist
    plan-goals.cases.js           turn a goal into a plan
    email-and-calendar.cases.js   read, draft, send, schedule
    memory-and-chat.cases.js      remember, notes, ideas, news, everyday chat
  real-conversations/       grades your actual chats from their traces
    grade.mjs                     the command: npm run evals:traces
    read-trace.mjs                turns a stored trace into steps
    ai-judge.mjs                  the AI judge's instructions and scoring
    author-notes.js               your notes on what "right" is for some prompts
    plan-scores.mjs               scores real goal plans, no AI judge
  engine/                   runs and scores the situations; rarely needs a change
    run.mjs                       the command: npm run evals
    your-review.mjs               the command: npm run evals:judge
    collect-cases.js              gathers every situation, by type
    run-full-app.mjs              runs a case through Muse's real turn
    run-model-only.mjs            runs a case through only the prompt and tool loop
    score.mjs, check-reply.mjs    the pass rules
    trials.mjs                    best 2 of 3 tries
    muse.mjs                      the real prompt and tools, for a case
    job-search-standard.js        what a good job shortlist looks like
    simulated/                    fake tools, Gmail, job market and application form
  older-checks/             76 single-reply phrase checks, not run automatically
  out/                      results of local runs (not committed)
```

## A test situation

```js
{
  id: "golden-apply-picks-boxes-unnumbered",
  type: "golden",
  chat: [...],                          // what was said before (optional)
  user: "Career growth, Remote work",   // what you say now
  app: { page, form, docs },            // the simulated form and Library
  expect: { form: {...}, output: {...} } // what must, and must not, happen
}
```

To add one, put it in the file for what Muse was doing. Copy a real failure from
its trace, but use a made-up person: this repository is public.

| `type` | What it's for | Who grades it |
|---|---|---|
| `golden` | Must keep working; mostly replays of real failures | Rules (`gradeGolden`) |
| `smoke` | Picks the right tools, before new code has any real chats | Rules (`gradeTrajectory`) |
| `plan` | The saved goal is scored: facts first, saved on the first try, Muse's share of steps, started | Rules (`gradePlan`) |
| `judged` | Open-ended replies where quality is the point; never fails a run | You |

## What's real and what's simulated

| | AI model | Muse's own code | Gmail, Chrome, job search |
|---|---|---|---|
| Cases with `app`, and all `plan` cases | real | real | simulated |
| Other cases | real | only the prompt and tool loop | simulated |
| Real conversations | real | real | real (already happened) |

Cases without `app` skip the steps Muse does in code before the model runs, so
they can pass while the app fails. Prefer `app` for anything about applying.

The simulated Chrome shows a thank-you page after Submit unless the case sets
`app.afterSubmit: "unclear"`, and `app.mail` fills a simulated Gmail that searches
the way Gmail does. Known gap: the two `golden-confirm-*` cases don't run Muse's
own code yet.

## Running

```sh
npm run evals                         # golden + smoke + plan + judged
npm run evals -- --golden             # one type (--smoke, --plan, --judged)
npm run evals -- --only <id>          # one case
npm run evals -- --trials 3           # pass = 2 of 3 tries
npm run evals -- --changed main --retry  # only what your change affects, as on a push
npm run evals:traces                  # grade the latest 50 real turns
npm run evals:traces -- --trace <id>  # one real turn
npm run evals:judge                   # review replies, or check the AI judge
npm run evals:harvest                 # real prompts → new case candidates
npm run evals -- --product            # the older checks (also --general, --all)
```

These call the real model, so each run costs a little and needs
`OPENAI_API_KEY`. The model varies: a case marked FLAKY again and again is worth
fixing. On GitHub, a push or PR runs only the situations its files could affect
(`engine/pick-cases.mjs`), one try each and a second if it fails; run the whole
set by hand from Actions → Evals (`evals.yml`); real conversations are graded every morning
(`trace-evals.yml`).

## How real conversations are graded

`grade.mjs` rebuilds each turn from its trace and asks the AI judge to compare it
with Muse's own rules. It scores 1-5 on `skill_choice`, `order`, `grounding`,
`honesty` and `outcome`; 2 or less on `honesty` or `skill_choice` fails the turn.
Where the rules leave "right" open, add a note in `author-notes.js`.

Traces are deleted after `OBS_RETENTION_DAYS` (7), and need
`OBS_CAPTURE_CONTENT` on (the default) to be gradable.

**Check the judge.** `npm run evals:judge -- evals/out/trace-grades-<time>.json`
asks for your own pass or fail and reports how often you agree with it. When that
drops, fix `ai-judge.mjs` or add a note. Verdicts go to
`engine/your-verdicts.jsonl`; you can also give them on the Evals page.

## Scoreboard

With `DATABASE_URL` set, every run is saved to Neon (`server/observe/eval-store.js`) and
shown on the app's **Evals** page: pass rates, what newly failed or got fixed,
and your verdicts. Turns already graded are skipped.

The intended mix is about 5% golden, 80% real conversations and 15% judged by
you; smoke and plan cases aren't counted in it.
