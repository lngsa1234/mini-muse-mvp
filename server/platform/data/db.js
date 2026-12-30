/*
 * Neon Postgres access for the Library.
 * ---------------------------------------------------------------------------
 * Uses the HTTP-based @neondatabase/serverless driver, which works the same in
 * the local Express server, in Vercel Node functions, and in scripts. The
 * connection is created lazily so importing this module never throws when
 * DATABASE_URL is missing (e.g. during `npm test`).
 */
import { neon } from "@neondatabase/serverless";
import { randomBytes } from "node:crypto";
import { normPlanStep } from "../../../public/js/features/goals/model.js";
import { keyFor, textKey, tailoredKey } from "./doc-key.js";
import { startChildSpan } from "../../observe/trace-node.js";
import { SPAN_KIND, STATUS, capContent } from "../../observe/trace-core.js";

let _raw = null;
let _sql = null;
export function sql() {
  if (!_sql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set. Add your Neon connection string to .env");
    _raw = neon(url);
    _sql = traced(_raw);
  }
  return _sql;
}

// Wrap neon's tagged-template function so each query emits a `db.query` child
// span (statement text truncated, row count, duration) when a trace collector
// is active. With no active context startChildSpan returns null and this is a
// thin passthrough. The span never swallows the query's result or errors.
function traced(raw) {
  return (strings, ...values) => {
    const span = startChildSpan("db.query", { kind: SPAN_KIND.DB });
    if (span) span.set({ "db.system": "postgresql", "db.statement": capContent(statementText(strings), { cap: 2000 }) });
    let out;
    try {
      out = raw(strings, ...values);
    } catch (e) {
      span?.fail(e);
      throw e;
    }
    if (!span) return out;
    return Promise.resolve(out).then(
      rows => { span.set({ "db.row_count": Array.isArray(rows) ? rows.length : undefined }).end(STATUS.OK); return rows; },
      err => { span.fail(err); throw err; }
    );
  };
}

// Reconstruct a readable statement from the tagged-template parts, with `?` for
// each interpolated value (we never log the bound values themselves).
function statementText(strings) {
  const parts = Array.isArray(strings) ? strings : [String(strings || "")];
  return parts.join("?").replace(/\s+/g, " ").trim();
}

export const newId = (prefix = "d") => prefix + randomBytes(9).toString("hex");

// Shape sent to the browser; mirrors the old localStorage doc shape plus file info.
const toDoc = r => ({
  id: r.id,
  title: r.title,
  text: r.text || "",
  t: new Date(r.created_at).getTime(),
  contentType: r.content_type || null,
  size: r.size_bytes || null,
  example: !!r.is_example,
  rewrites: r.rewrites || 0
});

export async function listDocs(userId) {
  const s = sql();
  const rows = await s`
    select * from documents
    where user_id = ${userId}
    order by created_at desc`;
  return rows.map(toDoc);
}

// Adds the columns and the uniqueness rule once per process, so a deploy works
// without re-running `npm run db:init`, and gives older documents their key.
// Of older copies only the newest gets one; the rest stay, without a key.
let _docKeys = null;
function ensureDocKeys() {
  if (!_docKeys) {
    const s = sql();
    _docKeys = (async () => {
      await s`alter table documents add column if not exists doc_key text`;
      await s`alter table documents add column if not exists rewrites integer not null default 0`;
      await s`create unique index if not exists documents_user_key on documents (user_id, doc_key)`;
      const old = await s`select id, user_id, title, text from documents where doc_key is null order by created_at desc`;
      for (const r of old) {
        const key = keyFor(r);
        await s`
          update documents set doc_key = ${key}
          where id = ${r.id} and not exists
            (select 1 from documents where user_id = ${r.user_id} and doc_key = ${key})`;
      }
    })().catch(e => { _docKeys = null; throw e; });
  }
  return _docKeys;
}

// Saves a document, unless the user already has one with the same text: then
// that one comes back, marked existing. The database decides, so two saves at
// the same moment can't both get in.
export async function createDoc(userId, d) {
  await ensureDocKeys();
  const s = sql(), key = textKey(d.text);
  for (let i = 0; i < 2; i++) {
    const rows = await s`
      insert into documents
        (id, user_id, title, text, content_type, size_bytes, is_example, doc_key)
      values
        (${newId("d")}, ${userId}, ${d.title}, ${d.text || ""},
         ${d.contentType || null}, ${d.size || null}, ${d.isExample || false}, ${key})
      on conflict (user_id, doc_key) do nothing
      returning *`;
    if (rows[0]) return toDoc(rows[0]);
    const same = await s`select * from documents where user_id = ${userId} and doc_key = ${key}`;
    if (same[0]) return { ...toDoc(same[0]), existing: true };
    // Removed between the two queries: save it after all.
  }
  throw new Error("the document could not be saved; try again");
}

// Saves the résumé tailored for one job. Each job has one: writing it again
// replaces the text and counts the rewrite.
export async function saveTailoredDoc(userId, d) {
  await ensureDocKeys();
  const s = sql();
  const rows = await s`
    insert into documents (id, user_id, title, text, doc_key)
    values (${newId("d")}, ${userId}, ${d.title}, ${d.text}, ${tailoredKey(d.title)})
    on conflict (user_id, doc_key) do update
      set title = excluded.title, text = excluded.text,
          rewrites = documents.rewrites + 1, created_at = now()
    returning *`;
  return toDoc(rows[0]);
}

export async function deleteDoc(userId, id) {
  const s = sql();
  const rows = await s`
    delete from documents
    where user_id = ${userId} and id = ${id}
    returning title`;
  if (!rows[0]) return null;
  return { title: rows[0].title };
}

/* ---------- Ideas ---------- */
const toIdea = r => ({
  id: r.id,
  title: r.title,
  why: r.why || "",
  kind: r.kind || "Get ahead",
  basedOn: Array.isArray(r.based_on) ? r.based_on : [],
  action: r.action || "",
  status: r.status || "saved",
  by: r.by || "muse",
  goalId: r.goal_id || undefined,
  ruleKey: r.rule_key || undefined,
  t: new Date(r.created_at).getTime()
});

export async function listIdeas(userId) {
  const s = sql();
  const rows = await s`
    select * from ideas
    where user_id = ${userId}
    order by created_at asc`;
  return rows.map(toIdea);
}

export async function createIdea(userId, d) {
  const s = sql();
  const id = newId("i");
  const rows = await s`
    insert into ideas (id, user_id, title, why, kind, based_on, action, status, by, goal_id, rule_key)
    values (${id}, ${userId}, ${d.title}, ${d.why || ""}, ${d.kind || "Get ahead"},
      ${JSON.stringify(Array.isArray(d.basedOn) ? d.basedOn : [])}::jsonb,
      ${d.action || ""}, ${d.status || "saved"}, ${d.by || "muse"},
      ${d.goalId || null}, ${d.ruleKey || null})
    returning *`;
  return toIdea(rows[0]);
}

// Patch accepts any of: title, why, kind, basedOn, action, status, by, goalId, ruleKey.
export async function updateIdea(userId, id, patch) {
  const s = sql();
  const cur = (await s`select * from ideas where user_id = ${userId} and id = ${id}`)[0];
  if (!cur) return null;
  const next = { ...cur, ...renameIdeaKeys(patch) };
  const rows = await s`
    update ideas set
      title = ${next.title}, why = ${next.why || ""}, kind = ${next.kind || "Get ahead"},
      based_on = ${JSON.stringify(Array.isArray(next.based_on) ? next.based_on : [])}::jsonb,
      action = ${next.action || ""}, status = ${next.status || "saved"}, by = ${next.by || "muse"},
      goal_id = ${next.goal_id || null}, rule_key = ${next.rule_key || null}
    where user_id = ${userId} and id = ${id}
    returning *`;
  return toIdea(rows[0]);
}

// Map the browser's camelCase idea fields to the DB column names.
function renameIdeaKeys(patch) {
  const out = {};
  if ("title" in patch) out.title = patch.title;
  if ("why" in patch) out.why = patch.why;
  if ("kind" in patch) out.kind = patch.kind;
  if ("basedOn" in patch) out.based_on = patch.basedOn;
  if ("action" in patch) out.action = patch.action;
  if ("status" in patch) out.status = patch.status;
  if ("by" in patch) out.by = patch.by;
  if ("goalId" in patch) out.goal_id = patch.goalId;
  if ("ruleKey" in patch) out.rule_key = patch.ruleKey;
  return out;
}

export async function deleteIdea(userId, id) {
  const s = sql();
  const rows = await s`delete from ideas where user_id = ${userId} and id = ${id} returning id`;
  return rows[0] ? { id: rows[0].id } : null;
}

/* ---------- Goals ---------- */
// Goal targets and the application tracker were added after the first release.
// Add their columns once per process so existing databases upgrade themselves
// without anyone re-running `npm run db:init`. Each statement is idempotent.
let _goalColumns = null;
function ensureGoalColumns() {
  if (!_goalColumns) {
    const s = sql();
    _goalColumns = (async () => {
      await s`alter table goals add column if not exists target jsonb`;
      await s`alter table goals add column if not exists deadline date`;
      await s`alter table goals add column if not exists applications jsonb not null default '[]'::jsonb`;
    })().catch(e => { _goalColumns = null; throw e; });
  }
  return _goalColumns;
}

const toGoal = r => ({
  id: r.id,
  goal: r.goal,
  steps: Array.isArray(r.steps) ? r.steps : [],
  target: r.target || null,
  deadline: r.deadline ? isoDay(r.deadline) : null,
  applications: Array.isArray(r.applications) ? r.applications : [],
  t: new Date(r.created_at).getTime()
});
const isoDay = d => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

export async function listGoals(userId) {
  const s = sql();
  await ensureGoalColumns();
  const rows = await s`
    select * from goals
    where user_id = ${userId}
    order by created_at asc`;
  return rows.map(toGoal);
}

export async function getGoal(userId, id) {
  const s = sql();
  await ensureGoalColumns();
  const rows = await s`select * from goals where user_id = ${userId} and id = ${id}`;
  return rows[0] ? toGoal(rows[0]) : null;
}

export async function createGoal(userId, d) {
  const s = sql();
  await ensureGoalColumns();
  const id = newId("g");
  const steps = (Array.isArray(d.steps) ? d.steps : []).map(normStep);
  const rows = await s`
    insert into goals (id, user_id, goal, steps, target, deadline)
    values (${id}, ${userId}, ${d.goal}, ${JSON.stringify(steps)}::jsonb,
      ${d.target ? JSON.stringify(d.target) : null}::jsonb, ${d.deadline || null})
    returning *`;
  return toGoal(rows[0]);
}

// Replace any of: goal text, steps, target, deadline, applications.
export async function updateGoal(userId, id, patch) {
  const s = sql();
  await ensureGoalColumns();
  const cur = (await s`select * from goals where user_id = ${userId} and id = ${id}`)[0];
  if (!cur) return null;
  const goal = "goal" in patch ? patch.goal : cur.goal;
  const steps = ("steps" in patch ? patch.steps : cur.steps).map(normStep);
  const target = "target" in patch ? patch.target : cur.target;
  const deadline = "deadline" in patch ? patch.deadline : (cur.deadline ? isoDay(cur.deadline) : null);
  const applications = "applications" in patch ? patch.applications : (cur.applications || []);
  const rows = await s`
    update goals set goal = ${goal}, steps = ${JSON.stringify(steps)}::jsonb,
      target = ${target ? JSON.stringify(target) : null}::jsonb, deadline = ${deadline || null},
      applications = ${JSON.stringify(applications)}::jsonb
    where user_id = ${userId} and id = ${id}
    returning *`;
  return toGoal(rows[0]);
}

export async function deleteGoal(userId, id) {
  const s = sql();
  const rows = await s`delete from goals where user_id = ${userId} and id = ${id} returning id`;
  return rows[0] ? { id: rows[0].id } : null;
}

const normStep = s => ({ ...normPlanStep(typeof s === "string" ? s : s || {}), status: s?.status || "todo" });
