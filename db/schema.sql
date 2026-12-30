-- Mini Muse database schema (Neon Postgres)
-- ---------------------------------------------------------------------------
-- Scoped to the Library feature for now. The schema is multi-user ready via a
-- user_id column, but the app ships with a single hardcoded dev user until
-- real authentication is added (see server/api/auth.js). Run with: npm run db:init

create table if not exists users (
  id         text primary key,
  created_at timestamptz not null default now()
);

create table if not exists documents (
  id            text primary key,
  user_id       text not null references users(id) on delete cascade,
  title         text not null,
  text          text not null default '',   -- extracted/pasted text, used for search
  content_type  text,                        -- mime type of the uploaded file (null for pasted docs)
  size_bytes    integer,                     -- original file size (null for pasted docs)
  is_example    boolean not null default false,
  created_at    timestamptz not null default now()
);

create index if not exists documents_user_created
  on documents (user_id, created_at desc);

-- One document per key and user, so nothing is saved twice (see
-- server/platform/data/doc-key.js). Null for copies older than this rule.
alter table documents add column if not exists doc_key text;
-- How many times a tailored resume was written again for its job.
alter table documents add column if not exists rewrites integer not null default 0;
create unique index if not exists documents_user_key on documents (user_id, doc_key);

-- Ideas: suggestions the user keeps or Muse makes. based_on is a JSONB array of
-- source labels. goal_id links an idea to the goal it became (set on promote).
create table if not exists ideas (
  id         text primary key,
  user_id    text not null references users(id) on delete cascade,
  title      text not null,
  why        text not null default '',
  kind       text not null default 'Get ahead',
  based_on   jsonb not null default '[]'::jsonb,
  action     text not null default '',
  status     text not null default 'saved',   -- new | saved | done | dismissed
  by         text not null default 'muse',     -- muse | rule | you
  goal_id    text,                             -- set once the idea becomes a goal
  rule_key   text,                             -- starter-rule key, so it isn't re-shown
  created_at timestamptz not null default now()
);

create index if not exists ideas_user_created
  on ideas (user_id, created_at desc);

-- Goals: a plan with an ordered list of steps stored as JSONB ([{text,status}]).
create table if not exists goals (
  id         text primary key,
  user_id    text not null references users(id) on delete cascade,
  goal       text not null,
  steps      jsonb not null default '[]'::jsonb,  -- [{ text, status }]
  target     jsonb,                                -- { metric: interviews|applications, count } or null
  deadline   date,                                 -- e.g. 30 days after the goal was set
  applications jsonb not null default '[]'::jsonb, -- [{ company, role, url, status, note, t }]
  created_at timestamptz not null default now()
);

-- Goal targets and the application tracker were added later; keep old databases in step.
alter table goals add column if not exists target jsonb;
alter table goals add column if not exists deadline date;
alter table goals add column if not exists applications jsonb not null default '[]'::jsonb;

create index if not exists goals_user_created
  on goals (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Observability: OpenTelemetry-style traces, spans and logs.
-- Written by both the browser (shipped to /api/trace) and the backend. A trace
-- is one agent turn (or a one-shot generation, or a standalone API request);
-- spans are the steps within it (LLM calls, tool runs, DB queries, HTTP). See
-- server/trace-core.js for the data model and public/js/core/trace.js for the
-- client tracer. Rows are purged after OBS_RETENTION_DAYS (scripts/obs-purge.mjs).

-- One row per trace, used for the observability list view.
create table if not exists traces (
  trace_id    text primary key,
  user_id     text,
  name        text not null,
  root_kind   text,                               -- agent_turn | generate | api
  started_at  timestamptz not null,
  ended_at    timestamptz,
  duration_ms integer,
  status      text,                               -- ok | error
  attributes  jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists traces_user_started
  on traces (user_id, started_at desc);

-- Spans: the steps within a trace. parent_span_id builds the tree and kind
-- groups them (client | server | llm | tool | db | http). attributes carries
-- gen_ai.* fields for LLM spans, events an append-only list of {name,t,attrs}.
create table if not exists spans (
  span_id        text primary key,
  trace_id       text not null,
  parent_span_id text,
  name           text not null,
  kind           text,
  started_at     timestamptz not null,
  ended_at       timestamptz,
  duration_ms    integer,
  status         text,                            -- ok | error
  status_message text,
  attributes     jsonb not null default '{}'::jsonb,
  events         jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now()
);

create index if not exists spans_trace
  on spans (trace_id);

create index if not exists spans_created
  on spans (created_at);

-- Structured logs, optionally correlated to a trace/span.
create table if not exists logs (
  id          text primary key,
  trace_id    text,
  span_id     text,
  user_id     text,
  ts          timestamptz not null,
  severity    text not null,                      -- debug | info | warn | error
  body        text not null,
  attributes  jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists logs_trace
  on logs (trace_id);

create index if not exists logs_created
  on logs (created_at);

-- ---------------------------------------------------------------------------
-- Eval scoreboard (server/eval-store.js, which also creates these on first use).
-- One eval_runs row per tier per run (trajectory, golden, smoke, judged, product,
-- general) and one eval_results row per graded turn or case. snapshot keeps the
-- graded trajectory and reply, so a grade outlives its trace (not purged).

create table if not exists eval_runs (
  run_id      text primary key,
  tier        text not null,
  source      text,                               -- ci | local
  git_sha     text,
  git_ref     text,
  model       text,
  judge_model text,
  started_at  timestamptz not null,
  total       integer not null default 0,         -- graded (pass + fail)
  passed      integer not null default 0,
  averages    jsonb not null default '{}'::jsonb, -- judge score per dimension
  meta        jsonb not null default '{}'::jsonb
);

create index if not exists eval_runs_tier_started
  on eval_runs (tier, started_at desc);

create table if not exists eval_results (
  id             text primary key,                -- run_id:case_id
  run_id         text not null,
  tier           text not null,
  case_id        text not null,                   -- trace id, or the case id
  started_at     timestamptz not null,
  prompt         text,
  verdict        text not null,                   -- pass | fail | pending
  scores         jsonb not null default '{}'::jsonb,
  skills         jsonb not null default '[]'::jsonb,
  tool_path      jsonb not null default '[]'::jsonb,
  expected_path  jsonb not null default '[]'::jsonb,
  summary        text,
  issues         jsonb not null default '[]'::jsonb,
  snapshot       jsonb not null default '{}'::jsonb,
  author_verdict text,                            -- pass | fail, the author's own
  author_note    text,
  author_at      timestamptz
);

create index if not exists eval_results_run
  on eval_results (run_id);

create index if not exists eval_results_tier_started
  on eval_results (tier, started_at desc);

create index if not exists eval_results_case
  on eval_results (tier, case_id);

-- ---------------------------------------------------------------------------
-- Per-user app state, chat history and agent waits (see ADR-0008).
-- These used to live in each browser's localStorage, so every device had its
-- own chat and memory. Now one copy lives here, keyed by user_id.

-- Everything that isn't a document, idea, goal or chat message: memory facts,
-- contacts, prefs, connector permissions, the activity log, seeded flags...
-- One JSONB object. Clients PATCH top-level keys (data || patch).
create table if not exists user_state (
  user_id    text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Chat messages. data holds the whole message ({ role, text, acts, error, ... }),
-- and t (ms since epoch) orders them. The server agent writes assistant messages
-- while a turn runs, so other devices see the turn as it happens.
create table if not exists chat_messages (
  id         text primary key,
  user_id    text not null,
  t          bigint not null,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists chat_messages_user_t
  on chat_messages (user_id, t);

-- A running server-side turn waiting on the browser: an approval card
-- (kind = approval) or a browser-only tool such as the Chrome bridge
-- (kind = client_tool). The browser answers through /api/agent/answer.
create table if not exists agent_waits (
  id          text primary key,
  user_id     text not null,
  message_id  text not null,
  kind        text not null,
  request     jsonb not null default '{}'::jsonb,
  response    jsonb,
  status      text not null default 'pending',   -- pending | answered | expired
  created_at  timestamptz not null default now(),
  answered_at timestamptz
);

create index if not exists agent_waits_message
  on agent_waits (message_id);

-- Golden tests being written from failed real turns (Evals page).
create table if not exists eval_drafts (
  id         text primary key,
  user_id    text not null,
  case_id    text not null,
  result_id  text,
  trace_id   text,
  draft      jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
