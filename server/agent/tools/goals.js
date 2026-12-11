// Goals: create_goal, update_step, revise_plan, track_application.
// The evidence rules (a step is only doing/done when a tool really did its work
// this turn) now run on the server, so a modified browser can't skip them.
import { S } from "./schema.js";
import { MIN_STEPS, MAX_STEPS } from "../../goals.js";
import { APP_STATUSES, TARGET_METRICS, normTarget, deadlineIn, normApplication, findApplication, goalProgress, revisePlan, diffPlan } from "../../../public/js/features/goals/model.js";

const STATUSES = ["todo", "doing", "done", "blocked"];
// Tools that only record intent, not real work — they can't count as proof of
// progress when the model tries to mark a step doing/done.
export const BOOKKEEPING = new Set(["create_goal", "update_step", "track_application", "revise_plan"]);
const MAIL_TOOLS = new Set(["mail_search", "mail_read"]);
const TARGET_STEP = /\b(?:set|read)\b[^.]*\btarget\b|\btarget roles\b/i;
const VERDICTS_TO_SAVE = new Set(["strong", "possible"]);
const norm = v => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const sameJob = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
// The user asked this turn to save or track this company's job themselves.
const userAskedToSave = (text, company) => /\b(?:save|track|add)\b/i.test(String(text || "")) && norm(text).includes(norm(company));
const DOCUMENT_STEP = /\b(?:résumé|resume|cv|cover letter)\b/i;
// The user's own word this turn that they applied ("I applied", "I've submitted it").
export const saysApplied = text => /\b(?:i|we)(?:'ve| have)?\s+(?:just\s+|already\s+|finally\s+)?(?:applied|submitted)\b/i.test(String(text || "")) && !/\b(?:not|n't|haven't|didn't)\b[^.?!]*\b(?:applied|submitted)\b/i.test(String(text || ""));

// A step that hands the user a question their résumé already answers. Muse reads
// the target from the Library instead; plans copied from older goals still carry it.
export const ASKS_FOR_TARGET = /^\s*(?:confirm|choose|pick|decide(?:\s+on)?|define|clarify)\b[^.]*\b(?:target|roles?|titles?|jobs?)\b/i;
export const targetStepError = steps => {
  const bad = steps.find(t => ASKS_FOR_TARGET.test(t));
  return bad ? `Step “${bad}” asks the user to confirm their target. Don't: Muse reads it from the résumé. Use “Read your résumé and set target roles and location” instead (and don't copy steps from older goals), then call this again.` : "";
};

const ranThisTurn = (h, names) => h.turnActions().find(a => names.has(a.tool)) || null;
const approvedSubmit = h => h.turnActions().find(a => a.tool === "browser_click" && a.approval === "approved" && /submit|apply|send/i.test(a.card?.summary || "")) || null;

async function findGoal(ctx, id) {
  const g = (await ctx.goals()).find(p => p.id === String(id));
  if (!g) throw new Error("no goal " + id);
  return g;
}

export default {
  id: "goals",
  guidance: "Goals: for a goal bigger than one step, or when asked to turn an idea into a goal, call create_goal with 3-6 concrete steps (pass idea_id if it came from an idea). New steps are todo. Mark a step doing or done only for the specific step a tool just did this turn, and pass evidence naming that tool; update_step refuses otherwise. One action (e.g. a web search) only advances the step it did — not other steps you merely intend to do or assume are done. If no tool can do a step, do not silently skip it: set that step to blocked and tell the user what you need from them (or offer an alternative). For a step about a document like a résumé or cover letter, never try to edit the user's files — use docs_search to check the Library: a suitable résumé is enough for a combined “résumé and cover letter” step unless the user explicitly requires a cover letter. If none exists, ask the user to add one or offer to draft one with docs_add. Never assume a document or result exists. If the user says they did a step themselves, tell them to click it — you cannot mark it for them. For a job-search goal, plan steps Muse's tools can actually do, in this shape: read the résumé and set target roles and location (docs_search, docs_read), find openings on employers' hiring sites (jobs_search), score the best matches and save only strong or possible fits, at most 5 (score_fit, then track_application), tailor the résumé for each saved job (docs_add; the user reviews), apply (browser_fill when the Chrome extension is connected; the user approves Submit), and watch Gmail for employer replies and log them (mail_search). Don't make the user confirm what their résumé already says: word the first step like “Read your résumé and set target roles and location”, never “Confirm target roles” (create_goal and revise_plan refuse that step). Don't copy steps from an older goal: plan fresh in this shape even when a goal with the same title already exists. Unless the user already named roles and location, work the target out yourself right after create_goal, in the same turn: docs_search for “résumé”, docs_read the best match (update_step refuses the step until docs_read ran; if the only résumé looks like a sample or template rather than the user's, ask), and take 1-3 job titles at the level of their most recent role plus the location in the résumé's header (with “remote” as an alternative). State the target in one line and invite changes (e.g. “Targeting Senior Product Manager and Product Lead roles in Detroit, MI or remote — tell me if you want something different”), mark the step done with evidence docs_read, and go straight on to the next step without waiting for a reply. Ask the user only when the Library has no résumé (set the step blocked and ask them to add one) or it shows no clear title or location. Never invent compensation, sponsorship or other constraints the résumé doesn't show; leave them open instead of asking up front. Keep working through the steps Muse can do itself (read, search, score, save, draft) in the same turn, and stop only where the user is needed: reviewing a tailored résumé and approving a submission. Don't write steps like “identify job boards” or “search Indeed/LinkedIn”: Muse can't search general job sites. For a measurable goal like “land 3 interviews in 30 days”, also pass target_metric (interviews or applications), target_count, and days, so the Goals page can show progress against the target and the days left. For a job-search goal, track each job with track_application: saved when you find a posting worth applying to; drafted after you save a tailored résumé or cover letter with docs_add; applied right after the user approved your browser_click on the Submit button, when the user tells you this turn that they applied, or when mail_search / mail_read found the company's application confirmation email (“thank you for applying”, “application received”) this turn; interview, offer, or rejected only after mail_search or mail_read found the employer's email this turn (interview and offer also need the user to confirm). Otherwise ask the user to click the application's status on the Goals page. When the user says they applied or submitted an application, work out which tracked job they mean (ask if it's unclear) and mark it applied with track_application; their word is enough. If Gmail is connected you can also watch for the employer's replies. Never count an interview you only expect. To change a goal's plan (reword, add, or remove steps) when the user asks, call revise_plan; it shows the user the before and after and changes nothing unless they approve. Never use it to change a step's status.",
  tools: [
    { name: "create_goal", description: "Create a goal on the Goals page with 3-6 ordered steps. Pass idea_id if it comes from an idea. For a measurable goal, pass target_metric (interviews or applications), target_count, and days until the deadline (e.g. 3 interviews in 30 days: target_metric \"interviews\", target_count 3, days 30). Returns the goal_id and numbered steps.",
      inputSchema: { type: "object", properties: { goal: S, steps: { type: "array", items: S }, idea_id: S,
        target_metric: { type: "string", enum: TARGET_METRICS }, target_count: { type: "integer" }, days: { type: "integer" } }, required: ["goal", "steps"] },
      run: async ({ goal, steps, idea_id, target_metric, target_count, days }, ctx, h) => {
        const given = (Array.isArray(steps) ? steps : []).map(s => String(s).trim()).filter(Boolean);
        if (!goal) throw new Error("need a goal");
        if (given.length < MIN_STEPS || given.length > MAX_STEPS) throw new Error(`a goal needs ${MIN_STEPS} to ${MAX_STEPS} steps; you gave ${given.length}. Plan it again with ${MIN_STEPS} to ${MAX_STEPS} concrete steps.`);
        const bad = targetStepError(given); if (bad) throw new Error(bad);
        const list = given;
        const extra = {};
        if (target_metric || target_count) extra.target = normTarget({ metric: target_metric, count: target_count });
        if (days) extra.deadline = deadlineIn(days, ctx.now());
        const created = await ctx.repo.createGoal({ goal: String(goal), steps: list, ...extra });
        ctx.changed("plans");
        if (idea_id) {
          const idea = (await ctx.ideas()).find(i => i.id === String(idea_id));
          if (idea) { try { await ctx.repo.updateIdea(idea.id, { goalId: created.id }); ctx.changed("ideas"); } catch (_) {} }
        }
        const pr = goalProgress(created, ctx.now());
        h.act(`${goal} (${created.steps.length} steps${pr ? `, target ${pr.count} ${pr.metric}` : ""}${created.deadline ? `, due ${created.deadline}` : ""})`);
        return { goal_id: created.id, steps: created.steps.map((s, i) => `${i + 1}. ${s.text}`), ...(created.target ? { target: created.target } : {}), ...(created.deadline ? { deadline: created.deadline } : {}) };
      } },
    { name: "update_step", description: "Set a goal step's status. step is 1-based. doing and done require evidence: name the specific tool you used THIS turn to do THIS step's work (e.g. evidence:\"web_search\"). A résumé/cover-letter step requires a successful docs_search result; a résumé is enough for a combined step unless the user explicitly requires a cover letter. The tool refuses doing/done unless that tool actually ran this turn. One tool call does not justify marking other, unrelated steps. Leave a step todo until a tool has really done it — a plan is not progress. The user marks steps they did themselves by clicking them; you cannot do that for them.",
      inputSchema: { type: "object", properties: { goal_id: S, step: { type: "integer" }, status: { type: "string", enum: STATUSES }, evidence: S }, required: ["goal_id", "step", "status"] },
      run: async ({ goal_id, step, status, evidence }, ctx, h) => {
        const g = await findGoal(ctx, goal_id);
        const s = g.steps[Number(step) - 1]; if (!s) throw new Error("no step " + step);
        if (!STATUSES.includes(status)) throw new Error("bad status");
        // doing/done must cite a real tool action from this turn. The model has to
        // name which tool did the work, and that tool must actually have run — so one
        // search can't silently "complete" unrelated steps like updating a résumé.
        if (status === "doing" || status === "done") {
          const worked = h.turnActions().filter(a => !BOOKKEEPING.has(a.tool));
          if (!worked.length) throw new Error(`Cannot mark "${s.text}" as ${status}: no tool did any work this turn. Do it with a tool first, otherwise leave it todo.`);
          const cite = String(evidence || "").toLowerCase();
          const documentProof = worked.some(a => a.tool === "docs_search" && a.matches > 0 && /\b(?:résumé|resume|cv|cover letter)\b/i.test(a.query || ""));
          if (TARGET_STEP.test(s.text) && !worked.some(a => a.tool === "docs_read")) {
            throw new Error(`Cannot mark "${s.text}" as ${status}: open the résumé with docs_read and take the target roles, level and location from what it says. Finding it with docs_search is not enough.`);
          }
          if (DOCUMENT_STEP.test(s.text)) {
            if (!documentProof) throw new Error(`Cannot mark "${s.text}" as ${status}: first use docs_search for a résumé and find a matching Library document. A cover letter is optional unless the user explicitly requires one.`);
          } else if (!cite || !worked.some(a => cite.includes(a.tool.toLowerCase()))) {
            throw new Error(`Cannot mark "${s.text}" as ${status}: set "evidence" to the tool you used this turn for THIS step. Tools used this turn: ${worked.map(a => a.tool).join(", ")}. If none did this step's work, leave it todo.`);
          }
        }
        await ctx.repo.updateGoal(String(goal_id), { step: Number(step), status });
        ctx.changed("plans");
        h.act(`${s.text} → ${status}${evidence ? ` (via ${evidence})` : ""}`); return "Updated.";
      } },
    { name: "revise_plan", description: "Change a goal's plan when the user asks: reword a step, add a step, or remove one. Pass the goal_id and the full new list of step texts, in order (keep the wording of steps you aren't changing). Existing steps keep their status when their text is unchanged or reworded in the same position; new steps start as todo. The user approves the change first. Never use it to mark progress.",
      inputSchema: { type: "object", properties: { goal_id: S, steps: { type: "array", items: S }, reason: S }, required: ["goal_id", "steps"] },
      run: async ({ goal_id, steps, reason }, ctx, h) => {
        const g = await findGoal(ctx, goal_id);
        const texts = (Array.isArray(steps) ? steps : []).map(s => String(s).trim()).filter(Boolean);
        if (texts.length < MIN_STEPS || texts.length > MAX_STEPS) throw new Error(`a plan needs ${MIN_STEPS} to ${MAX_STEPS} steps; you gave ${texts.length}`);
        const bad = targetStepError(texts); if (bad) throw new Error(bad);
        const next = revisePlan(g.steps, texts);
        const before = g.steps.map(s => s.text), changed = diffPlan(before, texts);
        if (!changed.length) return "No change: the new plan matches the current one.";
        const ok = await h.ask("revise_plan", { heading: `Change the plan for “${g.goal}”?`, rows: changed, body: reason ? String(reason) : undefined, yes: "Update plan", summary: `${changed.length} change${changed.length === 1 ? "" : "s"} to “${g.goal}”` });
        if (ok !== true) return h.refusal(ok);
        await ctx.repo.updateGoal(g.id, { steps: next });
        ctx.changed("plans");
        h.act(`${g.goal}: ${changed.map(([k, v]) => `${k} ${v}`).join("; ")}`);
        return { goal_id: g.id, steps: next.map((s, i) => `${i + 1}. ${s.text} (${s.status})`) };
      } },
    { name: "track_application", description: "Add or update a job application on a goal's tracker, matched by company and role. Statuses: saved (a posting score_fit rated strong or possible without dealbreakers this turn, or one the user asked to save), drafted (a tailored résumé or cover letter was saved with docs_add this turn), applied (right after the user approved your browser_click on Submit this turn, when the user said this turn that they applied, or after mail_search / mail_read found the company's application confirmation email this turn; put the email's subject in note), interview / offer / rejected (only after mail_search or mail_read found the employer's email this turn; interview and offer also ask the user to confirm). The tool refuses a status the turn's actions don't prove; then ask the user to click the status on the Goals page instead.",
      inputSchema: { type: "object", properties: { goal_id: S, company: S, role: S, status: { type: "string", enum: APP_STATUSES }, url: S, note: S }, required: ["goal_id", "company", "role", "status"] },
      run: async ({ goal_id, company, role, status, url, note }, ctx, h) => {
        const g = await findGoal(ctx, goal_id);
        const app = normApplication({ company, role, status, url, note });
        const job = `${app.company} · ${app.role}`;
        const prev = findApplication(g.applications, app.company, app.role);
        if (prev && APP_STATUSES.indexOf(app.status) < APP_STATUSES.indexOf(prev.status) && app.status !== "saved")
          throw new Error(`${job} is already ${prev.status}. Only the user can move it back, by clicking its status on the Goals page.`);
        let proof = "";
        if (app.status === "saved" && !prev) {
          const scored = h.turnActions().filter(a => a.tool === "score_fit" && sameJob(a.company, app.company) && sameJob(a.role, app.role));
          const good = scored.find(a => VERDICTS_TO_SAVE.has(a.verdict) && !a.dealbreakers);
          if (good) proof = `score_fit: ${good.verdict}`;
          else if (userAskedToSave(ctx.userText, app.company)) proof = "you asked to save it";
          else if (scored.length) throw new Error(`Don't save ${job}: score_fit rated it ${scored[0].verdict}${scored[0].dealbreakers ? " with dealbreakers" : ""}. Save only strong or possible fits without dealbreakers.`);
          else throw new Error(`Cannot save ${job}: score it with score_fit first (same company and role), and save it only if it's a strong or possible fit.`);
        } else if (app.status === "drafted") {
          if (!ranThisTurn(h, new Set(["docs_add"]))) throw new Error(`Cannot mark ${job} as drafted: save the tailored résumé or cover letter with docs_add first.`);
          proof = "docs_add";
        } else if (app.status === "applied") {
          const mail = ranThisTurn(h, MAIL_TOOLS);
          if (approvedSubmit(h)) proof = "approved submit";
          else if (saysApplied(ctx.userText)) proof = "you said you applied";
          else if (mail) proof = `${mail.tool}: confirmation email`;
          else throw new Error(`Cannot mark ${job} as applied: there's no proof it was submitted this turn. Search Gmail for the company's application confirmation (e.g. "thank you for applying") with mail_search, or ask the user whether they applied.`);
        } else if (["interview", "offer", "rejected"].includes(app.status)) {
          const mail = ranThisTurn(h, MAIL_TOOLS);
          if (!mail) throw new Error(`Cannot mark ${job} as ${app.status}: find the employer's email with mail_search or mail_read first. If the user told you, ask them to click its status on the Goals page.`);
          proof = mail.tool;
          if (app.status !== "rejected") {
            const ok = await h.ask("track_application", { heading: `Count this as ${app.status === "offer" ? "an offer" : "an interview"}?`, rows: [["Job", job], ["From", "an email Muse found in Gmail"]], yes: "Yes, count it", summary: `${job} → ${app.status}` });
            if (ok !== true) return h.refusal(ok);
          }
        }
        const updated = await ctx.repo.updateGoal(g.id, { application: app });
        ctx.changed("plans");
        h.act(`${job} → ${app.status}${proof ? ` (via ${proof})` : ""}`);
        const pr = goalProgress(updated, ctx.now());
        return pr ? `Tracked. Progress: ${pr.done}/${pr.count} ${pr.metric}${pr.daysLeft != null ? `, ${pr.daysLeft} days left` : ""}.` : "Tracked.";
      } }
  ]
};
