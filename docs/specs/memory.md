---
title: Memory
type: Feature spec
featureId: memory
featureStatus: built
status: Written from code
owner: Product Manager (Maya)
---

# Memory

**Feature:** Built · **Spec:** Complete · **QA:** 6 of 6 criteria pass

**6 of 6** acceptance criteria checked against the code · 1 risk

_Written by Maya from the code on 2026-11-22. It describes the feature as built, not as planned._

## Summary

**Lets Muse remember lasting facts and preferences about the user, and forget them on request; the user sees and deletes them in Settings.**

Muse saves lasting facts and preferences when the user shares them (the same fact is never saved twice). After each message, a memory pass also saves up to three lasting facts the user stated about themselves (never guesses or sensitive details), each shown as a chip and marked "auto" in the list; Settings → Memory → Remember automatically turns this off and forgets facts containing a word the user asks it to forget; when more than one fact matches, the user confirms the list first. Settings → Memory lists the facts, each with a delete button; deleting one is recorded in the activity log. Facts are stored on the server, so every device sees the same memory.

## User stories

- As a user, I want Muse to remember my preferences so that I don't repeat myself.
- As a user, I want to see and delete what Muse remembers about me.

## Scope

**In scope**

- The remember and forget tools
- The Memory list in Settings

**Out of scope**

- How memory is used in the prompt

## Requirements

| ID | Requirement |
|---|---|
| FS-R01 | The system saves a fact only once, ignoring case. |
| FS-R02 | The system forgets the facts containing the keyword, asking the user first when more than one matches. |
| FS-R03 | The system lets the user delete any fact from Settings. |

## Acceptance criteria

| # | Given | When | Then | Where | In code | Tested |
|---|---|---|---|---|---|---|
| AC1 | Muse already remembers a fact | it calls remember with the same fact in different case | nothing new is saved and it is told it is already remembered | web | ✓ | ✓ passes |
| AC2 | Muse calls remember | the fact is empty | the tool refuses | web | ✓ | ✓ passes |
| AC3 | several facts mention a keyword | Muse calls forget with that keyword | the user is shown the matching facts and asked to confirm; only when they approve are the facts removed and listed back | web | ✓ | ✓ passes |
| AC4 | no fact matches | Muse calls forget | nothing is removed and it says no memory matched | web | ✓ | ✓ passes |
| AC5 | Settings → Memory lists facts | the user clicks × on one | it is removed and the deletion is audited as by the user | web | ✓ | ✓ passes |
| AC6 | Muse remembers nothing yet | the Memory list renders | it suggests telling Muse a preference in Chat | web | ✓ | ✓ passes |
| AC7 | the user tells Muse something lasting about themselves | the turn ends | the fact is saved automatically with a chip, and nothing is saved when Remember automatically is off | web | ✓ | ✓ passes |

_The code each criterion rests on is under Evidence, at the end._

## Risks

- forget deletes every fact containing the keyword, so a short keyword can remove more than intended.

## How it works

_For engineers: where the behavior above lives in the code._

The remember and forget tools are in server/agent/tools/memory.js and run in the server agent; facts are saved with the rest of the user's state in Postgres (server/platform/data/userdata.js, user_state). features/memory/memory.js renders Settings → Memory and saves deletions back, writing an audit entry.

## Evidence

| # | Code | Quote |
|---|---|---|
| AC1 | `server/agent/tools/memory.js:17` | `return "Already remembered.";` |
| AC2 | `server/agent/tools/memory.js:15` | `if (!fact) throw new Error("fact is empty");` |
| AC3 | `server/agent/tools/memory.js:29` | `if (gone.length > 1) {` |
| AC4 | `server/agent/tools/memory.js:27` | `if (!gone.length) return "No memory matched '" + keyword + "'.";` |
| AC5 | `public/js/features/memory/memory.js:17` | `audit("forget", { fact: f?.fact }, "Deleted by you", "you");` |
| AC6 | `public/js/features/memory/memory.js:14` | `Muse doesn't know anything about you yet. Tell it about yourself in Chat` |
| AC7 | `server/agent/context/automemory.js:80` | `export async function rememberFromTurn(` |

## Tests

| # | Test | File |
|---|---|---|
| AC1 | memory AC1: remembering a fact already saved, in different case, saves nothing new | `test/accept-memory.test.js` |
| AC2 | memory AC2: remember refuses an empty fact | `test/accept-memory.test.js` |
| AC3 | memory AC3: forgetting a keyword that matches several facts asks first, then removes and lists them | `test/accept-memory.test.js` |
| AC4 | memory AC4: forget with no matching fact removes nothing and says so | `test/accept-memory.test.js` |
| AC5 | memory AC5: deleting a fact in Settings removes it and audits it as by you | `e2e/memory.spec.mjs` |
| AC6 | memory AC6: with nothing remembered, the list suggests telling Muse a preference in Chat | `e2e/memory.spec.mjs` |
| AC7 | memory AC7: after a turn, lasting facts the user stated are saved automatically with a chip; the setting turns it off | `test/accept-memory.test.js` |
