// Goals: plan_context, create_goal, update_step, revise_plan, track_application.
// Planning (plan_context, the step structure and its check) lives in ../plan.js.
// The evidence rules (a step is only doing/done when a tool really did its work
// this turn) now run on the server, so a modified browser can't skip them.
import { S } from "./schema.js";
import { LOG_ID, logGoal } from "../workflows/apply/job-log.js";
import { checkPlan, planFacts, planContext, PLANNING_TOOLS, sameGoals, oldPlan, isJobGoal, targetFromText, resumeFirstProblem, fillObviousTools } from "../workflows/plan-goal/plan.js";
import { masterResume } from "../../../public/js/features/library/rank.js";
import { CONNECTORS, isOn } from "./connectors.js";
import { scoredThisTurn } from "./jobs.js";
import { APP_STATUSES, TARGET_METRICS, normTarget, deadlineIn, normApplication, findApplication, goalProgress, revisePlan, diffPlan, normPlanStep } from "../../../public/js/features/goals/model.js";
import { RESUME_OR_LETTER } from "../../../public/js/core/words.js";

const STATUSES = ["todo", "doing", "done", "blocked"];
// Tools that only record intent, not real work — they can't count as proof of
// progress when the model tries to mark a step doing/done.
export const BOOKKEEPING = PLANNING_TOOLS;
const MAIL_TOOLS = new Set(["mail_search", "mail_read"]);
const TARGET_STEP = /\b(?:set|read)\b[^.]*\btarget\b|\btarget roles\b/i;
const VERDICTS_TO_SAVE = new Set(["strong", "possible"]);
const short = v => { const t = String(v || ""); return t.length > 60 ? t.slice(0, 59) + "…" : t; };
const norm = v => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Same company or role, however it's written: "Auto Integrate" is the board's
// "autointegrate", "AutoFi" is "autofi". Compared without spaces or punctuation.
const compact = v => norm(v).replace(/ /g, "");
export const sameJob = (a, b) => { const x = compact(a), y = compact(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
// The user asked this turn to save or track this company's job themselves.
const userAskedToSave = (text, company) => /\b(?:save|track|add)\b/i.test(String(text || "")) && norm(text).includes(norm(company));
const DOCUMENT_STEP = RESUME_OR_LETTER;
// The user's own word this turn that they applied ("I applied", "I've submitted it").
export const saysApplied = text => /\b(?:i|we)(?:'ve| have)?\s+(?:just\s+|already\s+|finally\s+)?(?:applied|submitted)\b/i.test(String(text || "")) && !/\b(?:not|n't|haven't|didn't)\b[^.?!]*\b(?:applied|submitted)\b/i.test(String(text || ""));


// "I'm not interested in Via", "skip the Motive job".
const notInterested = text => /\b(?:not interested|no interest|skip|pass on|don'?t want|remove|drop)\b/i.test(String(text || ''));

const ranThisTurn = (h, names) => h.turnActions().find(a => names.has(a.tool)) || null;
const approvedSubmit = h => h.turnActions().find(a => a.tool === "browser_click" && a.approval === "approved" && /submit|apply|send/i.test(a.card?.summary || "")) || null;

// The goal a call means. A model that creates a goal and uses it in the same
// step can't know the new id yet (every call in a step is written before any
// runs), so it sends "" — Dec 13: five track_application calls failed "no goal".
// An empty or unknown id means the goal created this turn, else the only goal
// of the right kind; otherwise the error lists the goals to pick from.
async function resolveGoal(ctx, h, id, { jobOnly = false } = {}) {
  const goals = await ctx.goals();
  const exact = goals.find(g => g.id === String(id || "") && (jobOnly || !g.log));
  if (!exact && jobOnly && id === LOG_ID) return logGoal([]);
  if (exact) return exact;
  const made = [...h.turnActions()].reverse().find(a => a.tool === "create_goal" && a.goal_id);
  const fresh = made && goals.find(g => g.id === made.goal_id);
  if (fresh) return fresh;
  const pool = jobOnly ? goals.filter(g => isJobGoal(g.goal) || (g.applications || []).length) : goals.filter(g => !g.log);
  if (pool.length === 1) return pool[0];
  // Applications don't need a goal: they're tracked in the log (job-log.js).
  if (jobOnly && !pool.length) return logGoal([]);
  const real = pool.filter(g => !g.log);
  if (jobOnly && real.length === 1) return real[0];
  throw new Error(`${id ? `There's no goal ${id}` : "goal_id is missing"}. Use one of: ${goals.map(g => `${g.id} (“${g.goal}”)`).join(", ") || "no goals yet — create one first"}.`);
}

async function findGoal(ctx, id) {
  const g = (await ctx.goals()).find(p => p.id === String(id));
  if (!g) throw new Error("no goal " + id);
  return g;
}

// What checkPlan needs this turn. index.js imports this module, so load it lazily.
async function factsFor(ctx) {
  const { activeTools, allTools } = await import("./index.js");
  return planFacts({ tools: activeTools(ctx), all: allTools(), connectors: CONNECTORS, docs: await ctx.docs() });
}
const planError = problems => new Error(`The plan needs changes before it can be saved:\n- ${problems.join("\n- ")}\nFix these and call again.`);
const PLAN_STEP = {
  type: "object",
  properties: {
    text: { type: "string", description: "The step, short and imperative." },
    owner: { type: "string", enum: ["muse", "user"], description: "muse: a tool does it. user: only the user can." },
    tools: { type: "array", items: S, description: "The tools that do this step, from plan_context's can_do_now. Required: never empty for a Muse step; [] for a user step." },
    done_when: { type: "string", description: "What has to be true for this step to count as done." },
    why: { type: "string", enum: ["approve", "review", "only_you", "missing_info"], description: "User steps: why only the user can do it." }
  },
  required: ["text", "owner", "tools", "done_when"]
};

export default {
  id: "goals",
  guidance: "Goals: to make a goal (anything bigger than one step, or an idea the user wants to turn into a goal), plan from facts: first call plan_context with the goal (if it reports same_goal_exists, follow its what_to_do instead of creating a duplicate; if it returns ask_first, ask that one question and stop without creating the goal; never say you created a goal unless create_goal succeeded this turn), then look up what it tells you to (for a job search, docs_read the résumé it found), then call create_goal with structured steps that follow its playbook and checklist (pass idea_id if it came from an idea). create_goal refuses a plan made without plan_context this turn, and checks every step: a Muse step names tools that are available now, a user step says why only the user can do it, and every step has done_when. After create_goal, start on step 1 in the same turn and keep working through the Muse steps; stop only where the user is needed (reviewing a draft, approving a submission, information no tool can find). New steps are todo. Mark a step doing or done only for the specific step a tool just did this turn, and pass evidence naming that tool; for a step with tools, the evidence must be one of them. update_step refuses otherwise. One action (e.g. a web search) only advances the step it did — not other steps you merely intend to do or assume are done. If no tool can do a step, do not silently skip it: set that step to blocked and tell the user what you need from them (or offer an alternative). For a step about a document like a résumé or cover letter, never try to edit the user's files — use docs_search to check the Library: a suitable résumé is enough for a combined “résumé and cover letter” step unless the user explicitly requires a cover letter. If none exists, ask the user to add one or offer to draft one with docs_add. Never assume a document or result exists. If the user says they did a step themselves, tell them to click it — you cannot mark it for them. When you set a job target from the résumé, state it in one line and invite changes (e.g. “Targeting Senior Product Manager and Product Lead roles in Detroit, MI or remote — tell me if you want something different”), mark that step done with evidence docs_read, and go straight on without waiting for a reply. Never invent compensation, sponsorship or other constraints the résumé doesn't show. For a measurable goal like “land 3 interviews in 30 days”, also pass target_metric (interviews or applications), target_count, and days, so the Goals page can show progress against the target and the days left. For a job-search goal, track each job with track_application: saved when you find a posting worth applying to; drafted after you write a tailored résumé with tailor_resume (pass goal_id and it marks the job drafted itself); applied right after the user approved your browser_click on the Submit button, when the user tells you this turn that they applied, or when mail_search / mail_read found the company's application confirmation email (“thank you for applying”, “application received”) this turn; interview, offer, or rejected only after mail_search or mail_read found the employer's email this turn (interview and offer also need the user to confirm). Otherwise ask the user to click the application's status on the Goals page. When the user says they applied or submitted an application, work out which tracked job they mean (ask if it's unclear) and mark it applied with track_application; their word is enough. If Gmail is connected you can also watch for the employer's replies. Never count an interview you only expect. To change a goal's plan (reword, add, or remove steps) when the user asks, call plan_context, then revise_plan with the full list of structured steps; it shows the user the before and after and changes nothing unless they approve. Never use it to change a step's status.",
  tools: [
    { name: "plan_context", parallel: true, early: true, description: "Call before create_goal or revise_plan. Returns what to plan from: the tools Muse can use right now (and which apps aren't connected), whether the Library holds a résumé, existing goals by title, the playbook for this kind of goal, the step format with a good and a bad example, and a checklist. Look up what it tells you to before writing the plan.",
      inputSchema: { type: "object", properties: { goal: { type: "string", description: "The goal in the user's words." } }, required: ["goal"] },
      run: async ({ goal }, ctx, h) => {
        const { activeTools, allTools } = await import("./index.js");
        const out = planContext({ goal: String(goal || ""), tools: activeTools(ctx), all: allTools(), connectors: CONNECTORS, isOn: k => isOn(ctx, k), docs: await ctx.docs(), goals: (await ctx.goals()).filter(g => !g.log), memory: ctx.data?.memory || [], userText: ctx.userText || "", lastAssistantText: ctx.lastAssistantText || "" });
        h.act(`Planning “${short(goal)}”: ${Array.isArray(out.resume_in_library) ? "résumé found" : "no résumé"}, ${out.not_connected.length ? out.not_connected.length + " app(s) not connected" : "all apps connected"}`);
        return out;
      } },
    { name: "create_goal", description: "Create a goal on the Goals page with 3-6 ordered, structured steps. Call plan_context first and look up what it says to (for a job goal, docs_read the résumé); if you didn't, this refuses once and returns those facts so the next call can succeed. Each step: { text, owner: \"muse\" | \"user\", tools (Muse steps: the tools that do it, from plan_context's can_do_now), done_when (what must be true), why (user steps: approve | review | only_you | missing_info) }. Pass idea_id if it comes from an idea. For a measurable goal, pass target_metric (interviews or applications), target_count, and days until the deadline (e.g. 3 interviews in 30 days: target_metric \"interviews\", target_count 3, days 30). Returns the goal_id and numbered steps.",
      inputSchema: { type: "object", properties: { goal: S, steps: { type: "array", items: PLAN_STEP }, idea_id: S,
        target_metric: { type: "string", enum: TARGET_METRICS }, target_count: { type: "integer" }, days: { type: "integer" },
        separate_from_existing: { type: "boolean", description: "Only when a goal like this already exists and the user asked for a separate, new one." } }, required: ["goal", "steps"] },
      run: async ({ goal, steps, idea_id, target_metric, target_count, days, separate_from_existing }, ctx, h) => {
        if (!goal) throw new Error("need a goal");
        const same = separate_from_existing ? [] : sameGoals(goal, (await ctx.goals()).filter(g => !g.log));
        if (same.length) throw new Error(`A goal like this already exists: “${same[0].goal}” (${same[0].id}). Don't create a duplicate, and don't tell the user you created one. Tell them it exists${oldPlan(same[0]) ? " and offer to replan it with revise_plan (its plan is in the old format)" : " and continue it"}. Only if the user asked for a separate goal, call create_goal again with separate_from_existing: true.`);
        const facts = await factsFor(ctx);
        // A Muse step whose wording names its tools (“Set target…”) gets them.
        ({ steps } = fillObviousTools(steps, facts));
        // Plan from facts: plan_context, and for a job goal the résumé. If either
        // is missing, gather it here and hand it back with every problem at once,
        // so a small model needs one retry, not three (Dec 13 1:01 PM: refused for
        // plan_context, then the résumé, then the plan, one at a time).
        const acts = h.turnActions();
        const gathered = name => acts.some(a => a.tool === name || (a.gathered || []).includes(name));
        const problems = [];
        const handBack = {};
        if (!gathered("plan_context")) {
          problems.unshift("You hadn't called plan_context: its result is below as plan_context.");
          const { activeTools, allTools } = await import("./index.js");
          const pc = planContext({ goal: String(goal), tools: activeTools(ctx), all: allTools(), connectors: CONNECTORS, isOn: k => isOn(ctx, k), docs: await ctx.docs(), goals: (await ctx.goals()).filter(g => !g.log), memory: ctx.data?.memory || [], userText: ctx.userText || "", lastAssistantText: ctx.lastAssistantText || "" });
          handBack.plan_context = { can_do_now: pc.can_do_now, not_connected: pc.not_connected, about_user: pc.about_user, ...(pc.direction_from_user ? { direction_from_user: pc.direction_from_user } : {}), playbook: pc.playbook, checklist: pc.checklist };
        }
        if (isJobGoal(goal) && facts.hasResume && !gathered("docs_read")) {
          const cv = masterResume(await ctx.docs());
          problems.push("You hadn't read the résumé: it's below as resume. Make step 1 name the themes (titles plus domains from it and what you know about the user).");
          handBack.resume = { doc_id: cv.id, title: cv.title, text: String(cv.text || "").slice(0, 3000) };
        }
        problems.push(...checkPlan(steps, facts));
        { const noResume = resumeFirstProblem(goal, steps, facts); if (noResume) problems.push(noResume); }
        if (problems.length) {
          if (Object.keys(handBack).length) h.act(`Gathered ${Object.keys(handBack).join(" and ").replace("plan_context", "the planning facts")} for the plan`, { gathered: [...(handBack.plan_context ? ["plan_context"] : []), ...(handBack.resume ? ["docs_read"] : [])] });
          throw new Error(`The plan needs changes before it can be saved:\n- ${problems.join("\n- ")}\nFix all of these and call create_goal once more.${Object.keys(handBack).length ? "\n" + JSON.stringify(handBack) : ""}`);
        }
        const list = steps.map(s => normPlanStep(s));
        // The target from the goal's words when the model left it out.
        if (!target_metric && !target_count && !days) ({ target_metric, target_count, days } = targetFromText(goal) || {});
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
        h.act(`${goal} (${created.steps.length} steps${pr ? `, target ${pr.count} ${pr.metric}` : ""}${created.deadline ? `, due ${created.deadline}` : ""})`, { goal_id: created.id });
        return { goal_id: created.id, steps: created.steps.map((s, i) => `${i + 1}. ${s.text}${s.owner ? ` [${s.owner}${s.tools ? ": " + s.tools.join(", ") : ""}]` : ""}`), ...(created.target ? { target: created.target } : {}), ...(created.deadline ? { deadline: created.deadline } : {}), next: "Start on step 1 now, and keep going through the Muse steps." };
      } },
    { name: "update_step", description: "Set a goal step's status. step is 1-based. doing and done require evidence: name the specific tool you used THIS turn to do THIS step's work (e.g. evidence:\"web_search\"). A résumé/cover-letter step requires a successful docs_search result; a résumé is enough for a combined step unless the user explicitly requires a cover letter. The tool refuses doing/done unless that tool actually ran this turn. One tool call does not justify marking other, unrelated steps. Leave a step todo until a tool has really done it — a plan is not progress. The user marks steps they did themselves by clicking them; you cannot do that for them.",
      inputSchema: { type: "object", properties: { goal_id: S, step: { type: "integer" }, status: { type: "string", enum: STATUSES }, evidence: S }, required: ["goal_id", "step", "status"] },
      run: async ({ goal_id, step, status, evidence }, ctx, h) => {
        const g = await resolveGoal(ctx, h, goal_id);
        const s = g.steps[Number(step) - 1]; if (!s) throw new Error("no step " + step);
        if (!STATUSES.includes(status)) throw new Error("bad status");
        // doing/done must cite a real tool action from this turn. The model has to
        // name which tool did the work, and that tool must actually have run — so one
        // search can't silently "complete" unrelated steps like updating a résumé.
        if (status === "doing" || status === "done") {
          const worked = h.turnActions().filter(a => !BOOKKEEPING.has(a.tool));
          if (!worked.length) throw new Error(`Cannot mark "${s.text}" as ${status}: no tool did any work this turn. Do it with a tool first, otherwise leave it todo.`);
          const cite = String(evidence || "").toLowerCase();
          const documentProof = worked.some(a => a.tool === "docs_search" && a.matches > 0 && RESUME_OR_LETTER.test(a.query || ""));
          if (TARGET_STEP.test(s.text) && !worked.some(a => a.tool === "docs_read")) {
            throw new Error(`Cannot mark "${s.text}" as ${status}: open the résumé with docs_read and take the target roles, level and location from what it says. Finding it with docs_search is not enough.`);
          }
          if (s.tools?.length) {
            // A structured step names the tools that do it: one of them must have run.
            const did = worked.filter(a => s.tools.includes(a.tool));
            if (!did.length) throw new Error(`Cannot mark "${s.text}" as ${status}: its tools (${s.tools.join(", ")}) haven't run this turn. Tools used this turn: ${worked.map(a => a.tool).join(", ")}. Do the step with one of its tools first, otherwise leave it ${s.status}.`);
            if (cite && !s.tools.some(t => cite.includes(t.toLowerCase()))) throw new Error(`Cannot mark "${s.text}" as ${status}: evidence should be one of its tools (${s.tools.join(", ")}).`);
          } else if (DOCUMENT_STEP.test(s.text)) {
            if (!documentProof) throw new Error(`Cannot mark "${s.text}" as ${status}: first use docs_search for a résumé and find a matching Library document. A cover letter is optional unless the user explicitly requires one.`);
          } else if (!cite || !worked.some(a => cite.includes(a.tool.toLowerCase()))) {
            throw new Error(`Cannot mark "${s.text}" as ${status}: set "evidence" to the tool you used this turn for THIS step. Tools used this turn: ${worked.map(a => a.tool).join(", ")}. If none did this step's work, leave it todo.`);
          }
        }
        await ctx.repo.updateGoal(g.id, { step: Number(step), status });
        ctx.changed("plans");
        h.act(`${s.text} → ${status}${evidence ? ` (via ${evidence})` : ""}`); return "Updated.";
      } },
    { name: "revise_plan", description: "Change a goal's plan when the user asks: reword a step, add a step, or remove one. Call plan_context first. Pass the goal_id and the full new list of structured steps (same format as create_goal), in order, keeping the wording of steps you aren't changing. Existing steps keep their status when their text is unchanged or reworded in the same position; new steps start as todo. The user approves the change first. Never use it to mark progress.",
      inputSchema: { type: "object", properties: { goal_id: S, steps: { type: "array", items: PLAN_STEP }, reason: S }, required: ["goal_id", "steps"] },
      run: async ({ goal_id, steps, reason }, ctx, h) => {
        const g = await findGoal(ctx, goal_id);
        if (!h.turnActions().some(a => a.tool === "plan_context")) throw new Error("Call plan_context first, then revise_plan with structured steps.");
        const problems = checkPlan(steps, await factsFor(ctx));
        if (problems.length) throw planError(problems);
        const next = revisePlan(g.steps, steps);
        const texts = next.map(s => s.text);
        const before = g.steps.map(s => s.text), changed = diffPlan(before, texts);
        if (!changed.length) return "No change: the new plan matches the current one.";
        const ok = await h.ask("revise_plan", { heading: `Change the plan for “${g.goal}”?`, rows: changed, body: reason ? String(reason) : undefined, yes: "Update plan", summary: `${changed.length} change${changed.length === 1 ? "" : "s"} to “${g.goal}”` });
        if (ok !== true) return h.refusal(ok);
        await ctx.repo.updateGoal(g.id, { steps: next });
        ctx.changed("plans");
        h.act(`${g.goal}: ${changed.map(([k, v]) => `${k} ${v}`).join("; ")}`);
        return { goal_id: g.id, steps: next.map((s, i) => `${i + 1}. ${s.text} (${s.status})`) };
      } },
    { name: "track_application", description: "Add or update a job application on a goal's tracker, matched by company and role. Statuses: saved (a posting score_fit rated strong or possible without dealbreakers this turn, or one the user asked to save), drafted (a tailored résumé was written with tailor_resume, or a cover letter saved with docs_add, this turn), applied (right after the user approved your browser_click on Submit this turn, when the user said this turn that they applied, or after mail_search / mail_read found the company's application confirmation email this turn; put the email's subject in note), interview / offer / rejected (only after mail_search or mail_read found the employer's email this turn; interview and offer also ask the user to confirm), skipped (the user said this turn they are not interested in that job). The tool refuses a status the turn's actions don't prove; then ask the user to click the status on the Goals page instead.",
      inputSchema: { type: "object", properties: { goal_id: S, company: S, role: S, status: { type: "string", enum: APP_STATUSES }, url: S, note: S }, required: ["goal_id", "company", "role", "status"] },
      run: async ({ goal_id, company, role, status, url, note }, ctx, h) => {
        // With no job goal it goes in the applications log, never "create one
        // first": that made the model call create_goal nine times for a question
        // about an email, and never answer (evals, Dec 22).
        const g = await resolveGoal(ctx, h, goal_id, { jobOnly: true });
        const app = normApplication({ company, role, status, url, note });
        const job = `${app.company} · ${app.role}`;
        const prev = findApplication(g.applications, app.company, app.role);
        if (prev?.status === "skipped" && app.status !== "skipped" && !userAskedToSave(ctx.userText, app.company)) throw new Error(`The user isn't interested in ${job}. Don't bring it back unless they ask.`);
        if (prev && APP_STATUSES.indexOf(app.status) < APP_STATUSES.indexOf(prev.status) && app.status !== "saved" && prev.status !== "skipped")
          throw new Error(`${job} is already ${prev.status}. Only the user can move it back, by clicking its status on the Goals page.`);
        let proof = "";
        if (app.status === "saved" && !prev) {
          // Which scored job this is. Job boards name companies by their slug
          // ("c3iot" for C3 AI, "nbcuniversal3"), so fall back to the posting
          // link, then to an exact role title only one scored job has.
          const all = scoredThisTurn(h.turnActions());
          let scored = all.filter(a => sameJob(a.company, app.company) && sameJob(a.role, app.role));
          if (!scored.length && app.url) scored = all.filter(a => a.url && a.url === app.url);
          if (!scored.length) { const byRole = all.filter(a => compact(a.role) === compact(app.role)); if (byRole.length === 1) scored = byRole; }
          const good = scored.find(a => VERDICTS_TO_SAVE.has(a.verdict) && !a.dealbreakers && !a.facts?.closed);
          if (good) proof = `score_fit: ${good.verdict}`;
          else if (userAskedToSave(ctx.userText, app.company)) proof = "you asked to save it";
          else if (scored.length) throw new Error(`Don't save ${job}: score_fit rated it ${scored[0].verdict}${scored[0].dealbreakers ? " with dealbreakers" : ""}. Save only strong or possible fits without dealbreakers.`);
          else throw new Error(`Cannot save ${job}: score it with score_fit first (same company and role), and save it only if it's a strong or possible fit.`);
        } else if (app.status === "skipped") {
          if (!notInterested(ctx.userText)) throw new Error(`Only mark ${job} as skipped when the user says they aren't interested in it.`);
          proof = "you said you're not interested";
        } else if (app.status === "drafted") {
          const made = ranThisTurn(h, new Set(["tailor_resume", "docs_add"]));
          if (!made) throw new Error(`Cannot mark ${job} as drafted: write the tailored résumé with tailor_resume first.`);
          proof = made.tool;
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
