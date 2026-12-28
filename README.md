# Mini Muse

A self-hostable version of **Mini Muse**, a "personal AI agent" demo (a classroom
replica of the Muse concept). It has a chat agent loop, an Ideas page, a Goals
page with plans the agent works through, a Library of documents it searches
and cites, pluggable Connectors (Gmail, Google Calendar, Contacts), and a
Settings page with memory, an activity audit, and reset.

The front end started as a single-file prototype (kept in
`docs/reference/original-prototype.html`) and is now split into small ES
modules, one folder per area, so the learning circle can build it together.
A small Node/Express backend proxies the OpenAI API so your API key
stays on the server. There's no build step.

**Building this with the circle?** Start with [CONTRIBUTING.md](CONTRIBUTING.md)
(who owns what, branching, PRs, how to add a tool, connector or page) and the
[architecture overview](docs/architecture/README.md) (containers, components,
workflows and decisions).

## How it works

```
Browser (public/js: pages; agent/run.js shows a turn as it runs)
   │  POST /api/agent/turn  ──►  Server-Sent Events back (text, tool chips, approval cards)
   ▼
Server agent (server/agent/: orchestrator, intent, workflows, tools)
   │  • builds the prompt from the user's saved memory, ideas, goals, settings
   │  • runs the tool loop; approvals and evidence rules are enforced here
   │  • maps tier ("quick"/"default") → model, injects OPENAI_API_KEY
   ▼
https://api.openai.com/v1/chat/completions
```

- **The agent loop runs on the server** (`server/agent/`, ADR-0009). It saves
  the chat as it goes, so a turn keeps going if the tab closes and every device
  sees the result. Approval cards wait on the server and can be answered from
  any device. Chrome Browser Bridge tools are the exception: the server asks the
  tab that started the turn to run them.
- **Tools** live in `server/agent/tools/`, one module per feature with its
  prompt guidance. Pages in `public/js/features/` register their UI.
- **Everything is stored in Neon (Postgres)**, scoped by `user_id`: documents,
  ideas, goals and traces, plus chat, memory, preferences, contacts, connector
  permissions and the activity log (ADR-0008). Nothing is kept only in the
  browser, so a laptop and a desktop show the same chat and memory. Uploaded
  files have their text extracted for search; the original file is not
  retained. The app ships with one hardcoded dev user (see `server/api/auth.js`)
  until auth is added.
- **Gmail and Google Calendar connectors** use a Google OAuth grant. Tokens
  are encrypted server-side into an HttpOnly cookie and never enter browser
  storage or the model prompt. Both connectors require the Google environment
  variables below; connecting either requests one shared Google grant.

## Setup

Requires Node.js 18+ (uses the built-in `fetch`).

You'll need a free [Neon](https://neon.tech) Postgres database (for the Library).

```bash
npm install
cp .env.example .env
# edit .env: set OPENAI_API_KEY, DATABASE_URL (Neon)
npm run db:init    # create tables + seed the example document (run once)
npm run dev        # or: npm start
npm test           # server unit tests
```

Then open http://localhost:3000.

### Integration guides

Detailed setup instructions live in [docs/setup](docs/setup/README.md):

- [Google Cloud Gmail and Calendar OAuth](docs/setup/google-gmail-calendar.md)
- [Chrome Browser Bridge extension](docs/setup/chrome-browser-bridge.md)

### Google Gmail and Calendar setup

In Google Cloud Console, enable the Gmail API and Google Calendar API, create
an OAuth 2.0 **Web application** client, and add
`http://localhost:3000/api/google/callback` as an authorized redirect URI.
Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and a
base64 32-byte `GOOGLE_TOKEN_ENCRYPTION_KEY` in `.env`. For a deployment, use
its HTTPS origin for both `APP_URL` and the redirect URI and register that URI
with Google. The app can then connect Gmail and the primary Google Calendar
from Connectors. Web search has a separate Settings switch and needs
`TAVILY_API_KEY` when enabled.

## Developer evaluations

Mini Muse includes a small regression suite for agent behavior, seeded with
the résumé/goal-progress failure case. Run the no-cost checks with:

    npm test

Run the live model checks with:

    npm run evals

That runs the test situations in evals/test-situations/, one file per thing Muse does
(applying to jobs, finding jobs, planning goals…). [evals/README.md](evals/README.md) explains the folder.
The evals send Muse's real system prompt and tools (evals/engine/muse.mjs), so a prompt or
tool change is exactly what they test. In CI they run every morning, on PRs and pushes to main
that change the agent, and by hand from the Actions tab
(.github/workflows/evals.yml); add an OPENAI_API_KEY repository secret to turn them on.

The live runner uses OPENAI_API_KEY, makes a few paid API requests, and exits
non-zero if a golden, smoke or plan case fails. Whenever Muse gets something wrong, add a case to the
matching file in evals/test-situations/.

### Models

The UI "Response style" toggle picks a tier:

| UI label  | Tier      | Env var         | Default                       |
|-----------|-----------|-----------------|-------------------------------|
| Fast      | `quick`   | `OPENAI_MODEL_QUICK`   | `gpt-4o-mini`     |
| Thorough  | `default` | `OPENAI_MODEL_DEFAULT` | `gpt-4o`          |

Set these in `.env` to any OpenAI models your account can access.

## Deploy to Vercel

The same app runs on Vercel without changes to the front-end. Vercel serves
the static `public/` folder, runs the LLM proxy as an Edge Function, and runs
the document API (`/api/docs`) as Node functions (`server/index.js` stays for
local dev only).

1. Push this repo to GitHub and import it in Vercel (framework preset:
   **Other** — there's no build step).
2. Add a **Neon** Postgres database (Vercel's Neon integration sets
   `DATABASE_URL` for you).
3. In **Project → Settings → Environment Variables**, add at least:

   | Variable            | Required | Example                     |
   |---------------------|----------|-----------------------------|
   | `OPENAI_API_KEY`    | yes      | `sk-...`                    |
   | `DATABASE_URL`      | yes      | `postgresql://...neon.tech/...` |
   | `OPENAI_MODEL_QUICK` | no      | `gpt-4o-mini`               |
   | `OPENAI_MODEL_DEFAULT` | no    | `gpt-4o`                    |

4. Initialise the database once (locally, with the deployed `DATABASE_URL` in
   your `.env`): `npm run db:init`.
5. Deploy. The app is served at `/`, chat is proxied through `/api/llm`,
   documents through `/api/docs`, and `/api/healthz` reports whether a key is
   set.

The LLM proxy (`api/llm.js`) uses the Edge runtime so streaming responses
aren't cut off by the short default timeout on Node serverless functions. The
document routes (`api/docs/*`) use the Node runtime (for PDF/DOCX parsing).
`PORT` is only used by the local Express server; Vercel ignores it.

## Project layout

```
public/
  index.html          page markup (each view marked with its owner)
  css/                styles, one file per area
  js/
    main.js           entry point: loads features, boots the app
    core/             registry, state, storage, api (docs client), navigation, activity log
    agent/            run.js (talks to /api/agent/turn), transport (one-shot JSON), shared intent/policy
    workflow/         approvals, background check-in
    features/         chat, ideas, goals, library, memory, connectors, settings, hood
server/               see server/README.md
  index.js            Express: static hosting + the API (local dev)
  api/                requests: agent turns (SSE), state, access key, Google sign-in
  agent/
    orchestrator/     runs one message start to finish: turn.js, loop.js (the model loop), waits.js
    context/          the context builder: what the model reads for one message (prompt.js)
    intent/           what the user means, and which company
    workflows/        fixed steps run by code: apply, find-jobs, plan-goal
    tools/            actions the model can choose, one file per feature
    guardrails/       approvals, never-guess, proof before "applied"
    applicant/        who is applying: which résumé, and facts from it
    memory/           what Muse keeps between chats
    forms/            reading a form's fields and questions
    model/            the OpenAI client and tier → model routing
  platform/           what the agent runs on: Postgres (data/), Google, job boards, web, PDFs
  observe/            traces and eval results
api/
  llm.js              Vercel Edge Function: LLM proxy, used when deployed
  healthz.js          Vercel Edge Function: key-configured check
  docs/               Vercel Node functions: list/create (index.js) + delete ([id].js)
  agent.js            Vercel Node function: /api/agent/* (turn stream, answer, cancel, tools)
                      and /api/state/* (state, chat, activity log) — one function, since
                      the Hobby plan allows at most 12 serverless functions
db/
  schema.sql          Postgres tables (documents, ideas, goals, traces, user_state, chat_messages, agent_waits)
scripts/
  db-init.mjs         npm run db:init — creates tables + seeds the example doc
test/                 npm test
docs/                 architecture/ (overview, C4 diagrams, workflows), adr/, reference/original-prototype.html
vercel.json           serves public/ as the static output
```

How the parts fit together: [docs/architecture](docs/architecture/README.md). The feature contract: [CONTRIBUTING.md](CONTRIBUTING.md#the-feature-contract).

## Notes

- The API key is never sent to the browser; all OpenAI calls go through the
  backend. The server pins the model from the `tier` and ignores any client-sent
  model, so the proxy can't be used to call arbitrary models.
- `GET /healthz` reports whether a key is configured.
