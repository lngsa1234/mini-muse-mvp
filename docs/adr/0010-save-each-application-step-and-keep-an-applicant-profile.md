# ADR-0010: Save each application step, and keep an applicant profile

**Date**: 2026-12-23
**Status**: accepted
**Deciders**: Ling
**Shipped**: Implemented

## Context

Applying to a job lived inside the 800-line turn function and kept no record of where an application was: each message worked it out again from chat wording and the open tab. Contact details and legal answers were re-read from the résumé, memory and chat for every form, and any mention of "green card", even "I do not have a green card", filled in "authorized: Yes, sponsorship: No".

## Decision

- The apply flow is its own module, `server/agent/workflows/apply/apply.js`, a fixed sequence run by code: picked → checked → tailored → form_open → needs_answers / ready → submitted → confirmed, or blocked with a reason. The step is saved on the tracked application (`apply`) and on Muse's message (`applyingTo.progress`). No second model orchestrates it.
- The posting is checked and the résumé tailored before Chrome is touched when the posting can be read, and always before a résumé is attached. If tailoring fails, Muse asks before using the original.
- The applicant profile (`user_state.applicant`, Settings → Application profile) is the first source for form answers. Work authorization and sponsorship come only from the profile, the user's answer, or a plain statement about themselves; anything else is asked. Only yes/no is stored, not immigration status.
- A job can be marked not interested (`skipped`); find_jobs leaves out jobs already sent or skipped.

## Consequences

- The next message carries on from the saved step, and the Goals page shows what an application is waiting for.
- Applying takes one more model call, and stops to ask in cases where it used to attach the original résumé silently.
- Which messages start the flow in code ("2", "apply to 2") is unchanged, on purpose.
