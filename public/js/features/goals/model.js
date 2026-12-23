/*
 * Goal targets and the application tracker: pure helpers shared by the browser
 * (features/goals) and the server (server/platform/data/goals.js). No DOM, no state imports.
 *
 * A measurable goal has a target and a deadline, for example
 *   { target: { metric: "interviews", count: 3 }, deadline: "2026-12-16" }
 * and an applications list that tracks each job from saved to an outcome:
 *   { company, role, url?, status, note?, t }
 */

export const APP_STATUSES = ["saved", "drafted", "applied", "interview", "offer", "rejected", "skipped"];
// skipped: the user isn't interested. find_jobs doesn't suggest it again.
export const statusLabel = s => (s === "skipped" ? "not interested" : s);
// Where an application is between "saved" and "applied" (server/agent/workflows/apply/apply.js).
export const APPLY_STEPS = ["picked", "checked", "tailored", "form_open", "needs_answers", "ready", "submitted", "confirmed", "blocked"];
// "Needs your answer: Desired salary", for the Goals page and the prompt.
export function applyLabel(a) {
  const x = a?.apply;
  if (!x || !["saved", "drafted"].includes(a.status)) return "";
  const ask = (x.waiting || []).join(", ");
  return { picked: "Starting", checked: "Posting is open", tailored: "Résumé ready", form_open: "Form open in Chrome", needs_answers: `Needs your answer${ask ? `: ${ask}` : ""}`,
    ready: "Ready to submit", submitted: ask ? `Waiting for: ${ask}` : "Submitted, waiting for confirmation", blocked: `Stopped${x.reason ? `: ${x.reason}` : ""}` }[x.step] || "";
}
export function normApply(x, now = Date.now()) {
  if (!APPLY_STEPS.includes(x?.step)) return null;
  const waiting = (Array.isArray(x.waiting) ? x.waiting : []).map(w => clip(w, 200)).filter(Boolean).slice(0, 20);
  return { step: x.step, ...(waiting.length ? { waiting } : {}), ...(clip(x.reason, 1) ? { reason: clip(x.reason, 200) } : {}), ...(x.original ? { original: true } : {}), t: Number(x.t) || now };
}
export const TARGET_METRICS = ["interviews", "applications"];
// Which application statuses count toward each kind of target.
const COUNTS = {
  interviews: new Set(["interview", "offer"]),
  applications: new Set(["applied", "interview", "offer", "rejected"])
};
const MAX_APPS = 200;
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// { metric, count } or null when missing. Throws on a target that is present but invalid.
export function normTarget(t) {
  if (t == null || t === "") return null;
  const metric = String(t.metric || "");
  const count = Number(t.count);
  if (!TARGET_METRICS.includes(metric)) throw new Error(`target metric must be one of: ${TARGET_METRICS.join(", ")}`);
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error("target count must be a whole number from 1 to 500");
  return { metric, count };
}

// "YYYY-MM-DD" or null when missing. Throws on a deadline that is present but invalid.
export function normDeadline(d) {
  if (d == null || d === "") return null;
  const s = String(d).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) throw new Error("deadline must be a date like 2026-12-16");
  return s;
}

// Deadline `days` after `from` (a Date), as "YYYY-MM-DD" in local time.
export function deadlineIn(days, from = new Date()) {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error("days must be a whole number from 1 to 365");
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function normApplication(a, now = Date.now()) {
  const company = clip(a?.company, 120), role = clip(a?.role, 120);
  if (!company || !role) throw new Error("an application needs a company and a role");
  const status = String(a?.status || "saved");
  if (!APP_STATUSES.includes(status)) throw new Error(`status must be one of: ${APP_STATUSES.join(", ")}`);
  const url = clip(a?.url, 500);
  if (url && !/^https?:\/\//i.test(url)) throw new Error("url must start with http:// or https://");
  const out = { company, role, status, t: now };
  if (url) out.url = url;
  const note = clip(a?.note, 300);
  if (note) out.note = note;
  // Whether the site or the company confirmed a submit: "pending" until the
  // confirmation page or email is seen (server/agent/workflows/apply/confirm.js).
  const confirmation = clip(a?.confirmation, 200);
  if (confirmation) out.confirmation = confirmation;
  const submitted = clip(a?.submitted_at, 40);
  if (submitted && !Number.isNaN(Date.parse(submitted))) out.submitted_at = submitted;
  const apply = normApply(a?.apply, now);
  if (apply) out.apply = apply;
  // The fit score find_jobs gave it (0-100): orders "apply to the next one".
  const fit = Number(a?.fit);
  if (a?.fit != null && a?.fit !== "" && Number.isFinite(fit)) out.fit = Math.max(0, Math.min(100, Math.round(fit)));
  return out;
}

const sameJob = (a, b) => a.company.toLowerCase() === b.company.toLowerCase() && a.role.toLowerCase() === b.role.toLowerCase();

// Add a new application, or update the one with the same company and role.
// Fields not given on an update (url, note) keep their old values.
export function upsertApplication(list, app) {
  const apps = Array.isArray(list) ? list.slice() : [];
  const i = apps.findIndex(x => sameJob(x, app));
  if (i >= 0) apps[i] = { ...apps[i], ...app };
  else {
    if (apps.length >= MAX_APPS) throw new Error(`a goal can track at most ${MAX_APPS} applications`);
    apps.push(app);
  }
  return apps;
}

export const findApplication = (list, company, role) =>
  (Array.isArray(list) ? list : []).find(x => sameJob(x, { company: String(company || ""), role: String(role || "") })) || null;

// Next status when the user clicks an application's status chip.
// "Not interested" has its own button; clicking that chip brings the job back.
const CYCLE = APP_STATUSES.filter(s => s !== "skipped");
export const nextStatus = s => CYCLE[(CYCLE.indexOf(s) + 1) % CYCLE.length];

// { metric, count, done, daysLeft } for a goal with a target, else null.
// daysLeft is null without a deadline, and 0 on or after the deadline day.
export function goalProgress(goal, now = new Date()) {
  const target = goal?.target;
  if (!target || !COUNTS[target.metric]) return null;
  const done = (goal.applications || []).filter(a => COUNTS[target.metric].has(a.status)).length;
  let daysLeft = null;
  if (goal.deadline) {
    const [y, m, d] = goal.deadline.split("-").map(Number);
    const end = new Date(y, m - 1, d), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    daysLeft = Math.max(0, Math.round((end - today) / 86400000));
  }
  return { metric: target.metric, count: target.count, done, daysLeft };
}

// A plan step: { text, status, owner?, tools?, doneWhen?, why? }.
//   owner     "muse" (a tool does it) or "user" (only the user can)
//   tools     for a Muse step, the tools that do it (update_step checks them)
//   doneWhen  what "done" means, so progress is checkable
//   why       for a user step: approve | review | only_you | missing_info
// Steps from before plans were structured are just { text, status }.
export const PLAN_OWNERS = ["muse", "user"];
export const USER_STEP_WHY = ["approve", "review", "only_you", "missing_info"];
export function normPlanStep(s) {
  if (typeof s === "string") return { text: s.trim(), status: "todo" };
  const out = { text: String(s?.text ?? "").trim(), status: s?.status || "todo" };
  if (PLAN_OWNERS.includes(s?.owner)) out.owner = s.owner;
  const tools = Array.isArray(s?.tools) ? s.tools.map(t => String(t).trim()).filter(Boolean) : [];
  if (tools.length) out.tools = [...new Set(tools)];
  const done = String(s?.doneWhen ?? s?.done_when ?? "").trim();
  if (done) out.doneWhen = done;
  if (USER_STEP_WHY.includes(s?.why)) out.why = s.why;
  return out;
}

// revise_plan helpers: keep a step's status if its text survives (anywhere) or is
// reworded in the same position; brand-new steps start as todo. `texts` may be
// strings or plan steps; a step's owner, tools and doneWhen come with it.
export function revisePlan(old, texts) {
  const steps = texts.map(t => normPlanStep(t));
  const byText = new Map(old.map(s => [s.text.toLowerCase(), s.status]));
  return steps.map((s, i) => ({ ...s, status: byText.get(s.text.toLowerCase()) ?? (old[i] && !steps.some(t => t.text.toLowerCase() === old[i].text.toLowerCase()) ? old[i].status : "todo") }));
}
// [[label, value]] rows describing what changed, for the approval card.
export function diffPlan(before, after) {
  const rows = [], lower = a => a.map(t => t.toLowerCase()), b = lower(before), a = lower(after);
  after.forEach((t, i) => {
    if (b.includes(a[i])) return;
    if (before[i] !== undefined && !a.includes(b[i])) rows.push([`Step ${i + 1}`, `“${before[i]}” → “${t}”`]);
    else rows.push(["Add", `“${t}”`]);
  });
  before.forEach((t, i) => { if (!a.includes(b[i]) && !(after[i] !== undefined && !b.includes(a[i]))) rows.push(["Remove", `“${t}”`]); });
  return rows;
}

// One goal as prompt text: steps, then target, deadline and tracked
// applications, so the model can plan check-ins and look for replies.
export function goalContext(g, now = new Date()) {
  const who = s => (s.owner === "user" ? ` (you${s.why ? ": " + s.why.replace("_", " ") : ""})` : s.owner === "muse" ? ` (Muse${s.tools?.length ? ": " + s.tools.join(", ") : ""})` : "");
  const lines = [g.log ? `Applications tracked without a goal (goal_id "${g.id}" for track_application only):` : `Goal ${g.id}: ${g.goal}`, ...g.steps.map((s, i) => `  ${i + 1}. [${s.status}] ${s.text}${who(s)}${s.doneWhen ? ` — done when ${s.doneWhen}` : ""}`)];
  const pr = goalProgress(g, now);
  if (pr) lines.push(`  Target: ${pr.done}/${pr.count} ${pr.metric}${g.deadline ? `, deadline ${g.deadline} (${pr.daysLeft} days left)` : ""}`);
  else if (g.deadline) lines.push(`  Deadline: ${g.deadline}`);
  const apps = g.applications || [];
  if (apps.length) {
    lines.push(`  Applications (${apps.length}):`);
    for (const a of apps.slice(-30)) {
      const age = Math.max(0, Math.floor((now.getTime() - (a.t || 0)) / 86400000));
      lines.push(`    - ${a.company} · ${a.role} [${statusLabel(a.status)}, updated ${age}d ago]${applyLabel(a) ? ` (${applyLabel(a)})` : ""}${a.url ? ` ${a.url}` : ""}`);
    }
  }
  return lines.join("\n");
}
