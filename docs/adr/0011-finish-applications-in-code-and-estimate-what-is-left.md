# ADR-0011: Finish applications in code, and estimate what is left

**Date**: 2026-12-23
**Status**: accepted
**Deciders**: Ling
**Shipped**: Implemented

## Context

After code filled an application, the chat model still got the whole form, every filled field included, with tools that could change it. It was only writing a summary, yet it could untick a box the user had picked. Questions like salary were asked, though the goal is for applications to run as autonomously as possible.

## Decision

- Code finishes a filled form (`finish()` in `server/agent/workflows/apply/apply.js`): it writes the summary, asks what only the user can answer, or shows the Submit card. The chat model isn't called; it still handles pages code can't finish (sign-in, a next page, an Apply button) and then sees only the open fields.
- Required questions the facts don't cover go to one model call that sees only those questions, the posting and the résumé, and returns text (`server/agent/workflows/apply/estimates.js`). Code checks it and fills it. Pay is taken from the posting's own range when there is one, three quarters of the way up.
- Estimates are marked in the reply and at the top of the Submit card, and aren't saved to the profile. Work authorization, sponsorship, clearances, criminal history, age and similar (`NEVER_GUESS`) are always asked.
- A push runs only the eval cases its files could affect, one try and a second on failure; the daily full run is off.

## Consequences

- A typical application takes no chat-model step and at most one question to the user.
- A wrong estimate is possible, so nothing is sent until the user presses Submit now with the estimates in view.
