# server/

One agent, with an orchestrator written in code. Folders follow what happens to
a message:

    api/ → orchestrator/ → intent/ → a workflow, or the model choosing tools → reply

| Folder | What it does |
|---|---|
| `api/` | Requests in and out: agent turns (SSE), state, access key, Google sign-in |
| `agent/orchestrator/` | Runs one message start to finish: `turn.js`, and `loop.js`, the model loop used when no workflow fits |
| `agent/intent/` | What the user means, and which company or job |
| `agent/workflows/` | Fixed steps, in order, run by code: `apply/`, `find-jobs/`, `plan-goal/` |
| `agent/tools/` | Actions the model can choose, one file per feature |
| `agent/context/` | What the model sees: prompt, memory, applicant facts |
| `agent/model/` | The OpenAI client, and which model serves which request |
| `platform/` | What the agent runs on: Postgres (`data/`), Google, job boards, web, PDFs (`documents/`) |
| `observe/` | Traces and eval results |

## Where does my code go?

- Must the steps happen in a fixed order? A **workflow**. Should the model
  decide whether to do it? A **tool**.
- Deciding what the user meant, or which company: **intent/**, nowhere else.
- Talking to a database, an API or a file format: **platform/**.
