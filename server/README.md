# server/

One agent, with an orchestrator written in code. A message goes:

    api/ → orchestrator/ → intent/ → a workflow, or the model choosing tools → reply

| Folder | What it does |
|---|---|
| `api/` | Requests in and out: agent turns (SSE), state, access key, Google sign-in |
| `agent/orchestrator/` | Runs one message start to finish. `turn.js` coordinates, `loop.js` is the model loop, `waits.js` is approval cards, browser replies and Stop |
| `agent/context/` | The context builder. `prompt.js` puts together what the model reads for one message: rules, chat history, goals, ideas, and what's in memory |
| `agent/tools/` | Actions the model can choose, one file per feature |
| `agent/workflows/` | Fixed steps, in order, run by code: `apply/`, `find-jobs/`, `plan-goal/` |
| `agent/guardrails/` | What may not happen: `submit.js` (the Submit card), `permissions.js`, `evidence.js` (proof before a status changes), `claims.js`, `never-guess.js` |
| `agent/intent/` | What the user means, decided once per message |
| `agent/applicant/` | Who is applying: `resume.js` picks the résumé, `facts.js` works out name, email, work authorization… from résumé, memory and profile |
| `agent/memory/` | What Muse keeps between chats: `automemory.js` saves lasting facts after a message, `saved-answers.js` keeps answers to application questions. Stored by `platform/data/userdata.js` |
| `agent/forms/` | Reading a form's fields: what's required, empty, or the same question in other words |
| `agent/model/` | The OpenAI client, and which model serves which request |
| `platform/` | What the agent runs on: Postgres (`data/`), Google, job boards, web, PDFs (`documents/`) |
| `observe/` | Traces and eval results |

## Three rules

1. **Imports go down this table, never up** (`observe/` may be used anywhere).
   `test/server-layers.test.js` checks it. Workflows run tools through the
   `tool(name)` they are handed, not by importing them.
2. **Each decision has one home.** `intent/route.js` turns a message into one
   result, `{ request, target, route }`, and everything after uses it:

       "submit application to Samsara"  → apply, Samsara, workflows/apply
       "submit application to Foobar"   → apply, null, ask

   `target.js` says which job, `request.js` what they want, `replies.js` reads
   short answers ("2", "7. yes"), `company-names.js` handles spelling. The
   result is on every trace as `agent.intent`.
3. **Code or model is a choice.** Steps that must happen in order are a
   workflow. Something the model should decide is a tool.

## workflows/apply/

`apply.js` runs the steps: `prepare.js` (posting open? résumé tailored?) →
`open.js` (get to the form) → `fill.js` → `submit.js` → `gmail.js`
(confirmation). `tracker.js` saves each step on the job. `form.js`,
`estimates.js` and `confirm.js` are pure helpers.
