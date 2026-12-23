---
title: Goals
type: Feature spec
featureId: goals
featureStatus: built
status: Written from code
owner: Product Manager (Maya)
---

# Goals

**Feature:** Built · **Spec:** Complete · **QA:** 12 of 12 criteria pass

**12 of 12** acceptance criteria checked against the code · 1 risk

_Written by Maya from the code on 2026-11-22. It describes the feature as built, not as planned._

## Summary

**Lets a user set a goal, such as getting an interview within 30 days, that Muse turns into a plan of steps and works through, marking a step done only when it actually did the work.**

The user creates a goal from the Goals page or in chat; every goal has 3 to 6 steps. Muse plans from facts: it calls plan_context first (what its tools can do now, which apps aren't connected, whether the Library holds a résumé, the playbook for this kind of goal), looks up what that tells it to, then writes structured steps that each say who does them (Muse, with which tools, or the user, and why) and what "done" means. Muse marks a step in progress or done only when a tool it ran that turn did the work. For job searches, find_jobs takes 2-3 target themes (titles plus domains, drawn from the résumé and what the user has told Muse), searches employers' hiring pages for each, skips postings that aren't product roles or don't touch a theme, scores the rest against the résumé in parallel (reading pay, deadline and work model), ranks the fits (deadlines within two weeks first, closed postings dropped), broadens once to adjacent titles when fewer than 3 fit, and tracks applications against a target and deadline. Themes too broad to search ("AI", "startup") are replaced with ones from the résumé, startup requests leave out established companies, and Greenhouse, Lever and Ashby postings are read from the board's own API, so pay, posting date and closed jobs are right. Asking for a goal that already exists doesn't create a duplicate. When the user asks for a goal, the runtime gathers the planning facts (and the résumé) before the model plans. Muse asks which jobs to apply to before tailoring résumés. A job counts as applied after an approved Submit click, a confirmation email, or the user saying they applied. Interviews, offers and plan changes need the user's approval.

## User stories

- As a job seeker, I want to state a goal and get a concrete plan so that I know the next steps.
- As a user, I want Muse to mark progress only when it really did the work so that the plan stays honest.
- As a job seeker, I want postings found and scored against my résumé so that I apply where I fit.
- As a job seeker, I want applications tracked against a target and deadline so that I can see whether I'm on pace.

## Scope

**In scope**

- Creating goals through Muse (create_goal)
- Step status changes by Muse (update_step) and by the user (click)
- Job-search tools: jobs_search and score_fit
- Targets, deadlines and the application tracker (track_application)
- Plan revision with approval (revise_plan)

**Out of scope**

- The daily check-in (its own feature)
- Goal suggestions from ideas beyond linking idea_id
- Server persistence details

## Requirements

| ID | Requirement |
|---|---|
| FS-R01 | The system creates a goal only with 3 to 6 steps, from the agent or the API. |
| FS-R02 | The system refuses to mark a step doing or done unless a non-bookkeeping tool ran this turn and is cited as evidence. |
| FS-R03 | The system searches only employers' hiring sites for postings. |
| FS-R04 | The system refuses an application status the turn's actions or the user's own word do not prove. |
| FS-R05 | The system changes a plan only after the user approves the revision, and keeps it at 3 to 6 steps. |

## Acceptance criteria

| # | Given | When | Then | Where | In code | Tested |
|---|---|---|---|---|---|---|
| AC1 | Muse is connected and not busy | the user submits a goal in the Goals form | Muse is asked to plan it with every step left as todo | web | ✓ | ✓ passes |
| AC2 | Muse calls create_goal after plan_context | it passes fewer than 3 or more than 6 steps | the tool refuses and asks for a plan of 3 to 6 steps | web | ✓ | ✓ passes |
| AC3 | only bookkeeping tools ran this turn | Muse calls update_step with status done | the tool refuses because no tool did any work this turn | web | ✓ | ✓ passes |
| AC4 | a web_search ran this turn | Muse marks a step done citing a different tool | the tool refuses and lists the tools that did run | web | ✓ | ✓ passes |
| AC5 | Muse calls jobs_search | it passes neither keywords nor company boards | the tool refuses and asks for a job title or boards | web | ✓ | ✓ passes |
| AC6 | the Library has no résumé | Muse calls score_fit for a posting | the tool refuses and asks the user to add a résumé | web | ✓ | ✓ passes |
| AC7 | a tracked job is drafted | Muse marks it applied with no approved Submit click, no confirmation email and no word from the user this turn that they applied | the tool refuses and asks the user whether they applied | web | ✓ | ✓ passes |
| AC8 | Muse found the employer's email this turn | it marks a job as interview | the user is asked to confirm before it counts | web | ✓ | ✓ passes |
| AC9 | a goal exists | Muse calls revise_plan with changed steps | the user sees a before/after card and nothing changes unless they approve | web | ✓ | ✓ passes |
| AC10 | a goal exists | Muse calls revise_plan with fewer than 3 or more than 6 steps | the tool refuses | web | ✓ | ✓ passes |
| AC11 | the user tells Muse this turn that they applied to a tracked job | Muse marks that job applied | the job is marked applied, citing the user's word | web | ✓ | ✓ passes |
| AC12 | an API client | it POSTs /api/goals with fewer than 3 or more than 6 steps | the response is 400 'a goal needs 3 to 6 steps' | web | ✓ | ✓ passes |
| AC13 | plan_context hasn't run this turn | Muse calls create_goal | the tool refuses once and returns plan_context's facts with every problem, and the next call can succeed | web | ✓ | ✓ passes |
| AC14 | the Library holds a résumé that never says "résumé" | Muse calls plan_context for a job goal | it returns the tools available now (no planning tools), apps not connected, that résumé, existing goals by title only, and the job playbook | web | ✓ | ✓ passes |
| AC15 | the Library holds a résumé and Gmail isn't connected | Muse plans a user step asking for target roles, a Muse step using mail_search and a step naming create_goal | the tool refuses, listing every problem at once | web | ✓ | ✓ passes |
| AC16 | a goal step names its tools | Muse marks it done after a different tool ran | the tool refuses, naming the step's tools | web | ✓ | ✓ passes |
| AC17 | Muse scored several jobs this turn, one closing within two weeks and one closed | Muse calls rank_jobs | fits come first with the closing-soon job on top, closed postings are dropped, each job has a one-line reason, and with fewer than 3 good fits it says to refine the search | web | ✓ | ✓ passes |
| AC18 | a posting is a weak fit | Muse scores it and then tries to save it | score_fit returns its pay, deadline and work model and says not to save it; track_application refuses | web | ✓ | ✓ passes |
| AC19 | the Library holds a résumé | Muse calls find_jobs with two themes | each theme is searched, postings are scored at the same time and ranked, and a good fit it found can be saved | web | ✓ | ✓ passes |
| AC20 | a goal like the one asked for already exists | Muse calls create_goal | plan_context reports it (and an old-format plan), and create_goal refuses unless the user asked for a separate goal | web | ✓ | ✓ passes |
| AC21 | the Library holds a résumé | Muse calls create_goal for a job goal without reading it | the tool refuses once with the résumé and every other problem, and the next call can succeed | web | ✓ | ✓ passes |
| AC22 | nothing in memory says where the user's search is heading | Muse calls plan_context for a job goal | it says to ask one question and stop; when the user answers, plan_context passes the answer on and the memory pass saves it | web | ✓ | ✓ passes |
| AC23 | a job is saved on a goal | Muse calls tailor_resume for it | a full tailored résumé is saved from the original and the job is marked drafted; docs_add refuses a placeholder résumé | web | ✓ | ✓ passes |
| AC24 | the model writes a stub or invents dates | Muse calls tailor_resume | nothing is saved and the tool says why | web | ✓ | ✓ passes |
| AC25 | Muse creates a goal and saves jobs in the same step | the saves have an empty goal_id, or name the company differently from the board (C3 AI / c3iot) | they're saved on the goal created this turn, matched by company, link or exact role | web | ✓ | ✓ passes |
| AC26 | several goals exist | a goal tool gets an empty or unknown goal_id | the error lists the goals to choose from | web | ✓ | ✓ passes |
| AC27 | the user asks for a goal (in chat or from the Goals form) | the turn starts | the runtime runs plan_context (and, for a job goal, reads the résumé) before the model plans, so create_goal isn't refused | web | ✓ | ✓ passes |
| AC28 | Muse asked its direction question | the user answers | the runtime gathers the facts for the goal asked for earlier | web | ✓ | ✓ passes |
| AC29 | the Library holds the user's résumé and newer ones tailored for jobs | Muse scores, plans or tailors | the user's own résumé is used, whatever its title says | web | ✓ | ✓ passes |
| AC30 | the themes name nothing specific ("AI", "startup") | Muse calls find_jobs | themes chosen from the résumé and the request are searched instead, and the reply is told to name them | web | ✓ | ✓ passes |
| AC31 | the user asks for startups | Muse calls find_jobs | companies known to be established are left out | web | ✓ | ✓ passes |
| AC32 | a posting has left the company's board | Muse scores it or tailors a résumé for it | it's reported closed, read from the board's own API, and nothing is written | web | ✓ | ✓ passes |

_The code each criterion rests on is under Evidence, at the end._

## Scenarios

### SC1 Plan a measurable goal

1. **User**: Types "Land 3 interviews in 30 days" in the Goals form
2. **Agent**: Calls create_goal with steps, target_metric interviews, target_count 3 and days 30
3. **System**: Shows the goal with its target, deadline and days left

### SC2 Find and save a good fit

1. **Agent**: Runs jobs_search with the target role and location
2. **Agent**: Scores the most promising posting with score_fit against the Library résumé
3. **Agent**: Saves a strong fit with track_application as saved, and marks the find-openings step doing with evidence jobs_search

### SC3 Claimed progress without proof (failure)

1. **Agent**: Tries update_step done on a step no tool worked on this turn
2. **System**: Refuses with the reason; the step stays todo and Muse tells the user what it needs

## Risks

- The tool description and guidance say 3-6 steps, but create_goal keeps up to 8; the model and the code disagree on the limit.

## How it works

_For engineers: where the behavior above lives in the code._

The Goals form sends Muse a prompt and Muse calls create_goal, defined with the other goal tools in server/agent/tools/goals.js, which also enforces the evidence rules on the server. update_step refuses doing or done unless a non-bookkeeping tool ran this turn and is named as evidence. Job tools: jobs_search and score_fit (server/agent/tools/jobs.js, with server/platform/job-boards.js) for postings on public Greenhouse, Lever and Ashby boards and for scoring the Library résumé, track_application with status proof from the same turn. revise_plan goes through an approval card.

## Evidence

| # | Code | Quote |
|---|---|---|
| AC1 | `public/js/features/goals/goals.js:51` | `say("New goal: " + t + ". Make a plan for it.` |
| AC2 | `server/agent/workflows/plan-goal/plan.js:53` | `A plan needs ${MIN_STEPS} to ${MAX_STEPS} steps` |
| AC3 | `server/agent/tools/goals.js:152` | `no tool did any work this turn` |
| AC4 | `server/agent/tools/goals.js:166` | `set "evidence" to the tool you used this turn for THIS step` |
| AC5 | `server/agent/tools/jobs.js:125` | `give keywords (the job title) to search the hiring sites, or name company boards` |
| AC6 | `server/agent/tools/jobs.js:21` | `No résumé in the Library.` |
| AC7 | `server/agent/tools/goals.js:223` | `there's no proof it was submitted this turn` |
| AC8 | `server/agent/tools/goals.js:229` | `Count this as ${app.status === "offer" ? "an offer" : "an interview"}?` |
| AC9 | `server/agent/tools/goals.js:184` | `yes: "Update plan"` |
| AC10 | `server/agent/workflows/plan-goal/plan.js:53` | `A plan needs ${MIN_STEPS} to ${MAX_STEPS} steps` |
| AC11 | `server/agent/tools/goals.js:221` | `else if (saysApplied(ctx.userText)) proof = "you said you applied";` |
| AC12 | `server/platform/data/goals.js:30` | `a goal needs ${MIN_STEPS} to ${MAX_STEPS} steps` |
| AC13 | `server/agent/tools/goals.js:109` | `You hadn't called plan_context` |
| AC14 | `server/agent/workflows/plan-goal/plan.js:197` | `export function planContext(` |
| AC15 | `server/agent/workflows/plan-goal/plan.js:50` | `export function checkPlan(steps, facts)` |
| AC16 | `server/agent/tools/goals.js:161` | `its tools (${s.tools.join(", ")}) haven't run this turn` |
| AC17 | `server/agent/workflows/find-jobs/rank.js:22` | `export function rankJobs(` |
| AC18 | `public/js/features/jobs/fit.js:106` | `export function saveAdvice(fit)` |
| AC19 | `server/agent/workflows/find-jobs/find-jobs.js:111` | `export async function findJobs(` |
| AC20 | `server/agent/tools/goals.js:96` | `A goal like this already exists` |
| AC21 | `server/agent/tools/goals.js:116` | `You hadn't read the résumé` |
| AC22 | `server/agent/workflows/plan-goal/plan.js:235` | `function directionNote(` |
| AC23 | `server/agent/tools/jobs.js:92` | `name: "tailor_resume"` |
| AC24 | `public/js/features/jobs/tailor.js:36` | `export function checkTailored(` |
| AC25 | `server/agent/tools/goals.js:41` | `async function resolveGoal(` |
| AC26 | `server/agent/tools/goals.js:50` | `"goal_id is missing"` |
| AC27 | `server/agent/orchestrator/turn.js:927` | `Muse already gathered the facts for planning the goal` |
| AC28 | `server/agent/orchestrator/turn.js:319` | `function planningRequest(text)` |
| AC29 | `public/js/features/library/rank.js:40` | `export function masterResume(` |
| AC30 | `server/agent/workflows/find-jobs/themes.js:73` | `export async function planThemes(` |
| AC31 | `server/agent/workflows/find-jobs/themes.js:43` | `export const wantsStartup` |
| AC32 | `server/platform/job-boards.js:262` | `export async function handlePosting(` |

## Tests

| # | Test | File |
|---|---|---|
| AC1 | goals AC1: submitting a goal asks Muse to plan it with every step left as todo | `e2e/goals.spec.mjs` |
| AC2 | goals AC2: create_goal with fewer than 3 or more than 6 steps is refused | `test/accept-goals.test.js` |
| AC3 | update_step's evidence rule is enforced on the server | `test/agent-runtime.test.js` |
| AC4 | goals AC4: marking a step done citing a tool that didn't run is refused, naming the tools that did | `test/accept-goals.test.js` |
| AC5 | goals AC5: jobs_search with neither keywords nor boards is refused | `test/accept-goals.test.js` |
| AC6 | goals AC6: score_fit without a résumé in the Library asks the user to add one | `test/accept-goals.test.js` |
| AC7 | goals AC7: marking a job applied with no proof and no word from the user is refused | `test/accept-goals.test.js` |
| AC8 | goals AC8: counting an interview from an employer's email asks the user to confirm | `test/accept-goals.test.js` |
| AC9 | goals AC9: revise_plan shows a before/after card and changes nothing unless approved | `test/accept-goals.test.js` |
| AC10 | goals AC10: revise_plan with fewer than 3 or more than 6 steps is refused | `test/accept-goals.test.js` |
| AC11 | goals AC11: when the user says they applied, Muse can mark the job applied | `test/accept-goals.test.js` |
| AC12 | goals AC12: the goals API refuses a goal with fewer than 3 or more than 6 steps | `test/accept-goals.test.js` |
| AC13 | goals AC13: create_goal without plan_context is refused once, with plan_context's facts, and the next call succeeds | `test/accept-goals.test.js` |
| AC14 | goals AC14: plan_context gathers what to plan from: tools available now, apps not connected, the résumé, existing goals | `test/accept-goals.test.js` |
| AC15 | goals AC15: a plan whose steps don't say who does them, or ask the user what the résumé says, is refused with every problem at once | `test/accept-goals.test.js` |
| AC16 | goals AC16: a structured step is only marked done by one of its own tools | `test/accept-goals.test.js` |
| AC17 | goals AC17: rank_jobs orders the jobs scored this turn — fits first, a deadline within two weeks first, closed dropped — with a reason each | `test/accept-goals.test.js` |
| AC18 | goals AC18: score_fit reports the posting's pay, deadline and work model and whether to save; saving a weak or closed job is refused | `test/accept-goals.test.js` |
| AC19 | goals AC19: find_jobs searches every theme, scores in parallel, ranks, and counts as proof for saving a good fit | `test/accept-goals.test.js` |
| AC20 | goals AC20: asking for a goal that already exists doesn't create a duplicate | `test/accept-goals.test.js` |
| AC21 | goals AC21: a job plan made without reading the résumé is refused once, with the résumé and every other problem, then saved | `test/accept-goals.test.js` |
| AC22 | goals AC22: with nothing remembered about direction, Muse is told to ask once; the answer is used that turn and remembered | `test/accept-goals.test.js` |
| AC23 | goals AC23: tailor_resume writes a full résumé from the original and marks the saved job drafted; a placeholder résumé is refused | `test/accept-goals.test.js` |
| AC24 | goals AC24: tailor_resume refuses to save a résumé that's a stub or invents dates | `test/accept-goals.test.js` |
| AC25 | goals AC25: saving jobs in the same step as create_goal (goal_id empty) saves them on the new goal | `test/accept-goals.test.js` |
| AC26 | goals AC26: an unknown goal_id with several goals lists the goals to choose from | `test/accept-goals.test.js` |
| AC27 | goals AC27: asking for a goal, the runtime gathers plan_context and the résumé before the model plans, so create_goal isn't refused | `test/accept-goals.test.js` |
| AC28 | goals AC28: answering Muse's direction question gathers the facts for the goal asked for earlier | `test/accept-goals.test.js` |
| AC29 | goals AC29: jobs are scored with the user's own résumé, not a newer tailored one | `test/accept-goals.test.js` |
| AC30 | goals AC30: themes too broad to search are replaced from the résumé and the request | `test/accept-goals.test.js` |
| AC31 | goals AC31: asking for startups leaves established companies out | `test/accept-goals.test.js` |
| AC32 | goals AC32: a posting gone from its board is closed, and nothing is tailored for it | `test/accept-goals.test.js` |

## Not confirmed from the code

- Carried over from the previous spec at docs/specs/goals.md (API layer); its server-side behaviour is not re-cited here.
