---
title: Observability
type: Feature spec
featureId: observability
featureStatus: built
status: Written from code
owner: Product Manager (Maya)
---

# Observability

**Feature:** Built · **Spec:** Complete · **QA:** 10 of 10 criteria pass

**10 of 10** acceptance criteria checked against the code · 3 risks · 1 open question

_Written by Maya from the code on 2026-11-22. It describes the feature as built, not as planned._

## Summary

**Lets the builder replay any agent turn: what the model was sent, what it answered, which tools ran and how long each step took, to catch problems such as Muse claiming work it didn't do.**

The Observability page lists the 50 latest traces. Opening one shows a timeline of its steps, whether any tool ran, and the prompts, replies and tool inputs and outputs. Tracing can be turned off, or set to keep only the size of prompts and replies rather than their text. Captured text is cut at 10,000 characters.

## User stories

- As the builder, I want to see what the model was sent and what tools ran in a turn, so that I can debug wrong answers.

## Scope

**In scope**

- Trace ingest and reads (/api/trace)
- The Observability page
- Content capture and caps

**Out of scope**

- The user-facing activity log (How Muse works)

## Requirements

| ID | Requirement |
|---|---|
| FS-R01 | The system stamps the signed-in user's id on ingested traces and logs. |
| FS-R02 | The system stores only a length when content capture is off. |
| FS-R03 | The system caps captured text at 10,000 characters. |
| FS-R04 | The system says whether a trace ran any tools. |
| FS-R05 | The system lists every LLM call a message caused, automatic memory included. A chat call's stored prompt keeps the start of the system prompt and the newest messages, within the cap. |

## Acceptance criteria

| # | Given | When | Then | Where | In code | Tested |
|---|---|---|---|---|---|---|
| AC1 | OBS_ENABLED is off | a batch is posted | nothing is written and the reply says disabled | API | ✓ | ✓ passes |
| AC2 | a signed-in user posts traces | the server ingests them | each trace carries the server's user id, not the browser's | API | ✓ | ✓ passes |
| AC3 | a post has no traces, spans or logs | the server ingests it | it returns 400 | API | ✓ | ✓ passes |
| AC4 | content capture is off | a prompt is recorded | only its length is stored | API | ✓ | ✓ passes |
| AC5 | a captured string is longer than the cap | it is stored | it is cut to 10,000 characters with a truncated marker | API | ✓ | ✓ passes |
| AC6 | a trace is open | its spans load | the header says whether any tool ran | web | ✓ | ✓ passes |
| AC7 | no traces exist yet | the page loads | it says to send a chat message and refresh | web | ✓ | ✓ passes |
| AC8 | an unknown trace id is requested | the server reads it | it returns 404 | API | ✓ | ✓ passes |
| AC9 | a tool asked the LLM something itself (scoring a job, writing a résumé) | its turn is opened | each of those calls shows under the tool, with what it was for, the model, tokens, prompt and answer | web | ✓ | ✓ passes |
| AC10 | a turn made LLM calls: Muse's own steps, ones inside tools, the automatic memory pass | the page lists the turn, and it is opened | the row counts them by purpose with tokens, and the turn lists every one in order with where it was made, the model, tokens, prompt and answer | web | ✓ | ✓ passes |

_The code each criterion rests on is under Evidence, at the end._

## Risks

- Reading one trace by id does not check who owns it, so anyone with a trace id can read its prompts and tool outputs.
- Listing traces without a signed-in user returns every user's traces.
- Trace ids come from Math.random, so they are guessable in principle.

## Open questions

- Is the Observability page meant only for the builder, and if so should /api/trace reads be restricted?

## How it works

_For engineers: where the behavior above lives in the code._

The browser tracer (core/trace.js) and the server send spans and logs to /api/trace (api/trace.js → server/observe/trace.js dispatch), stored in Postgres (Neon) by server/observe/trace-store.js. OBS_ENABLED, OBS_CAPTURE_CONTENT, OBS_SAMPLE_RATE and OBS_RETENTION_DAYS control it; capContent in server/observe/trace-core.js applies the 10,000-character cap. The page (features/observability) draws the waterfall from the spans.

## Evidence

| # | Code | Quote |
|---|---|---|
| AC1 | `server/observe/trace.js:62` | `if (!enabled) return { status: 202, json: { written: { traces: 0, spans: 0, logs: 0 }, disabled: true } };` |
| AC2 | `server/observe/trace.js:64` | `const traces = asArray(body && body.traces).map(t => ({ ...t, user_id: userId \|\| t.user_id \|\| null }));` |
| AC3 | `server/observe/trace.js:68` | `return { status: 400, json: { error: "no traces, spans or logs in body" } };` |
| AC4 | `server/observe/trace-core.js:66` | `if (!capture) return { redacted: true, length: str.length };` |
| AC5 | `server/observe/trace-core.js:28` | `export const CONTENT_CAP = 10000;` |
| AC6 | `public/js/features/observability/observability.js:105` | `<div class="obs-flags">${statusDot(trace.status)} ${spans.length} spans · ${hasTools ? "ran tools" : "no tool calls"}</d` |
| AC7 | `public/js/features/observability/observability.js:53` | `'<p class="empty">No traces yet. Send a chat message, then refresh.</p>';` |
| AC8 | `server/observe/trace.js:95` | `if (!trace) return { status: 404, json: { error: "trace not found" } };` |
| AC9 | `public/js/features/observability/observability.js` | `function llmCalls(calls)` |
| AC10 | `public/js/features/observability/observability.js` | `function allCalls(spans)` |

## Tests

| # | Test | File |
|---|---|---|
| AC1 | observability AC1: with OBS_ENABLED off, nothing is written and the reply says disabled | `test/accept-observability.test.js` |
| AC2 | observability AC2: ingested traces carry the server's user id, not the browser's | `test/accept-observability.test.js` |
| AC3 | observability AC3: a post with no traces, spans or logs returns 400 | `test/accept-observability.test.js` |
| AC4 | capContent: redacts to a size hint when capture is off | `test/trace-core.test.js` |
| AC5 | capContent: truncates past the cap with a marker | `test/trace-core.test.js` |
| AC6 | observability AC6: an open trace's header says whether any tool ran | `e2e/observability.spec.mjs` |
| AC7 | observability AC7: with no traces yet, it says to send a chat message and refresh | `e2e/observability.spec.mjs` |
| AC8 | observability AC8: an unknown trace id returns 404 | `test/accept-observability.test.js` |
| AC9 | observability AC9: a tool's own model calls show under it, with the model, tokens, prompt and answer | `e2e/observability.spec.mjs` |
| AC10 | observability AC10: every LLM call a message caused is counted on its row and listed in the turn, auto memory included | `e2e/observability.spec.mjs` |

## Not confirmed from the code

- Did not check whether retentionDays is enforced anywhere.
