/*
 * Server-side agent runtime: runs one chat turn (ADR-0009).
 * ---------------------------------------------------------------------------
 * The browser POSTs the user's message to /api/agent/turn. This module saves it,
 * builds the prompt from the user's saved data, runs the tool loop, and saves
 * the assistant message as it goes, so any device sees the same chat. Progress
 * streams to the browser as events: emit(name, data).
 *
 * Two things still need a person or the open tab. The turn waits for them in
 * the agent_waits table, so the answer can come from any device or server
 * instance:
 *   approval     h.ask() shows an approval card; the user answers via
 *                /api/agent/answer (from this tab, or another device)
 *   client_tool  Chrome Browser Bridge tools run in the tab that started the
 *                turn; it posts the result back the same way
 * If nobody answers in time the approval counts as "no answer", as before.
 * A card can outlast the turn: when the turn is about to hit the platform's time
 * limit, it pauses ("parks") with the card still open. An answer that comes in
 * before the card's own time runs out starts a follow-up turn (input.resume),
 * which runs the approved tool and lets Muse carry on.
 *
 * Events: user, msg (whole assistant message), text (partial text), phase,
 * client_tool, audit, data (fresh memory/contacts/docs/ideas/plans), error, done.
 */
import { runLoop } from "./loop.js";
import { rememberFromTurn } from "../memory/automemory.js";
import { instructions, buildMessages } from "../context/prompt.js";
import { activeTools } from "../tools/index.js";
import { needsAsk } from "../guardrails/permissions.js";
import { startChildSpan, activeSpan, runInSpan } from "../../observe/trace-node.js";
import { capContent } from "../../observe/trace-core.js";
import { ERR } from "../../../public/js/agent/errors.js";
import { withoutNotConnected } from "../guardrails/claims.js";
import { isJobGoal, planBrief } from "../workflows/plan-goal/plan.js";
import { looksLikeJobPage } from "../../../public/js/agent/jobpage.js";
import { withLog, repoWithLog } from "../../platform/data/job-log.js";
import { knownCompanies, fixNames } from "../intent/company-names.js";
import { makeApply } from "../workflows/apply/apply.js";
import { readyToSubmit, filledEnough, isApplicationForm, requiredEmpty, missingQuestions, submitButton } from "../workflows/apply/form.js";
import { randomBytes } from "node:crypto";
import { POLL_MS, waitFor, TURN_BUDGET_MS, parkId, BUSY_WINDOW_MS, cancelled, running, APPROVAL_TIMEOUT_MS, CLIENT_TOOL_TIMEOUT_MS, makeAsk } from "./waits.js";
import { checkDocumentStep } from "../workflows/plan-goal/document-step.js";
import { applicationBrief } from "../workflows/apply/brief.js";
import { researchBrief } from "../workflows/find-jobs/find-jobs.js";
import { decide, intentLine, makeIntents } from "../intent/route.js";
import { withCompany } from "../intent/target.js";
import { learnFromAnswers } from "../workflows/apply/learn-answers.js";

const rid = (p = "") => p + randomBytes(6).toString("hex");
const short = (v, n = 300) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + "…" : s; };

/* ---------- one turn ---------- */
// deps: { store, repo, llm, services, env, googleConnected, now?, timeouts? }
// input: { text, checkin, tier, tz }
export async function runTurn({ userId, input = {}, deps, emit = () => {} }) {
  const { store, repo, llm } = deps;
  const now = deps.now || (() => new Date());
  const T = { approval: APPROVAL_TIMEOUT_MS, clientTool: CLIENT_TOOL_TIMEOUT_MS, poll: POLL_MS, turn: TURN_BUDGET_MS, ...(deps.timeouts || {}) };
  const startedAt = Date.now();
  const tier = input.tier === "default" ? "default" : "quick";
  // As typed; read with company names spelled right from below on (company-names.js).
  let text = String(input.text || "").trim();
  const checkin = !!input.checkin;
  const resumeId = input.resume ? String(input.resume) : "";
  if (!text && !checkin && !resumeId) { emit("error", { code: "empty", message: "Nothing to send." }); return null; }

  // One turn at a time per user, across devices.
  let chatBefore = await store.listChat(userId);
  const busy = chatBefore.find(m => m.role === "assistant" && m.live && now().getTime() - (m.updatedAt || m.t) < BUSY_WINDOW_MS);
  if (busy) { emit("error", { code: "busy", message: "Muse is still working on another message. Wait for it to finish, or press Stop." }); return null; }

  // A follow-up turn for a card answered after its turn paused.
  let resume = null;
  if (resumeId) {
    const [park, wait] = await Promise.all([store.getWait(userId, parkId(resumeId)), store.getWait(userId, resumeId)]);
    if (park?.status !== "answered" || wait?.status !== "answered") { emit("error", { code: "resume_gone", message: "That request already ended." }); return null; }
    resume = { ...park.request, answer: wait.response?.answer === true, messageId: park.messageId, used: false };
    // Show the answer on the original card.
    const original = chatBefore.find(m => m.id === park.messageId);
    const card = original?.acts?.find(a => a.id === resumeId);
    if (card) {
      card.approval = resume.answer ? "approved" : "declined"; delete card.parked; delete card.until;
      card.label = (resume.answer ? "Approved: " : "Declined: ") + (card.card?.summary || "");
      await store.saveMessage(userId, original); emit("msg", original);
    }
  }

  const data = await store.getState(userId);
  const caches = {};
  const cached = (key, load) => () => (caches[key] ||= load());
  const changedKeys = new Set();

  const userMsg = { id: rid("m"), role: checkin ? "checkin" : "user", text: checkin ? "" : text, t: now().getTime() };
  const msg = { id: rid("m"), role: "assistant", text: "", acts: [], live: true, status: "Thinking…", t: userMsg.t + 1 };
  if (!resume) { await store.saveMessage(userId, userMsg); emit("user", userMsg); }
  // "samara" is Samsara, here and earlier in the chat; what's saved stays as typed.
  try {
    const known = knownCompanies(chatBefore, await (caches.plans = Promise.resolve(withLog(await repo.listGoals(), data.jobs))), await (caches.docs = Promise.resolve(await repo.listDocs())));
    text = fixNames(text, known);
    chatBefore = chatBefore.map(m => (m.role === "user" && m.text ? { ...m, text: fixNames(m.text, known) } : m));
  } catch (_) { delete caches.plans; delete caches.docs; }
  // Notes Muse left on its own ("Samsara confirmed…") aren't what the user is
  // answering: the rules read the conversation without them, the model sees all.
  const wholeChat = chatBefore;
  chatBefore = chatBefore.filter(m => !m.note);
  // The turn's input on its trace, so a trace can be graded on its own (evals/real-conversations/).
  activeSpan()?.set({ "agent.input.kind": resume ? "resume" : checkin ? "checkin" : "user", "agent.input.text": capContent(text), "agent.message_id": msg.id });

  // Persist the assistant message (throttled while streaming text).
  let lastSave = 0, saveTimer = null;
  // One save at a time, each with the message as it is then: a "still working"
  // save once landed after the final one, and Muse refused messages for five
  // minutes ("still working on another message", Dec 23).
  let saving = Promise.resolve();
  const persist = () => {
    clearTimeout(saveTimer); saveTimer = null; lastSave = Date.now(); msg.updatedAt = lastSave;
    return (saving = saving.catch(() => {}).then(() => store.saveMessage(userId, msg)));
  };
  const persistSoon = () => { if (saveTimer) return; saveTimer = setTimeout(() => persist().catch(() => {}), Math.max(0, 1500 - (Date.now() - lastSave))); };
  const show = () => emit("msg", msg);
  let lastPhase;
  const phase = p => { if (p !== lastPhase) { lastPhase = p; emit("phase", p); } };
  await persist(); show();

  const ctl = new AbortController();
  running.set(msg.id, ctl);
  const signal = ctl.signal;
  // Stop pressed on another device / server instance.
  const cancelPoll = setInterval(() => { store.getWait(userId, "cancel_" + msg.id).then(w => { if (w) ctl.abort(); }).catch(() => {}); }, 2000);

  const ctx = {
    userId, data, env: deps.env || {}, tz: input.tz || "UTC", now, signal, llm, userText: text,
    repo: repoWithLog(repo, data, jobs => ctx.setData({ jobs })),
    // The application this conversation is on (company, role, link), for the browser tools.
    applyingTo: withCompany([...chatBefore].reverse().slice(0, 12).find(m => m.role === "assistant" && m.applyingTo)?.applyingTo || null),
    // Muse's previous message, so a tool can tell when the user is answering its question.
    lastAssistantText: [...chatBefore].reverse().find(m => m.role === "assistant" && m.text)?.text || "",
    services: deps.services || {}, googleConnected: !!deps.googleConnected,
    docs: cached("docs", () => repo.listDocs()),
    ideas: cached("ideas", () => repo.listIdeas()),
    // The goals, then the applications tracked without one (job-log.js).
    goals: cached("plans", async () => withLog(await repo.listGoals(), data.jobs)),
    // A tool changed docs / ideas / plans: drop the cache, tell the page to reload it.
    changed: key => { delete caches[key]; changedKeys.add(key); },
    // A tool changed user_state keys (memory, contacts).
    setData: async patch => { Object.assign(data, patch); await store.patchState(userId, patch); emit("data", patch); },
    clientTool: async (name, toolInput) => {
      const waitId = await store.createWait(userId, { messageId: msg.id, kind: "client_tool", request: { name, input: toolInput } });
      emit("client_tool", { waitId, name, input: toolInput });
      const res = await waitFor(store, userId, waitId, { timeoutMs: T.clientTool, signal, pollMs: T.poll });
      if (signal.aborted) throw cancelled();
      if (!res) {
        await store.expireWait(userId, waitId).catch(() => {});
        throw new Error("The Mini Muse tab that sent this message didn't run the browser tool (it may be closed). Don't retry browser tools this turn. To read a page use web_open; to find openings use jobs_search or web_search.");
      }
      if (res.error) throw new Error(String(res.error));
      return res.result;
    }
  };

  const act = (tool, label, extra = {}) => { const a = { id: rid("a"), tool, label, ...extra }; msg.acts.push(a); show(); return a; };
  const audit = async (tool, toolInput, result, by = "muse") => {
    const entry = { t: Date.now(), tool, input: toolInput, result: short(result), by };
    emit("audit", entry);
    await store.appendAudit(userId, [entry]).catch(() => {});
  };

  const ask = makeAsk({ store, userId, msg, resume, act, audit, phase, show, persist, signal, T, startedAt });
  const helpersFor = (name, input) => ({
    act: (label, extra) => act(name, label, extra),
    ask: (tool, card) => ask(tool, card, { name, input }),
    needsAsk: k => needsAsk(ctx, k),
    refusal: ok => ok === null ? "The user did not answer. Nothing was changed." : "The user declined. Nothing was changed.",
    turnActions: () => msg.acts.slice()
  });

  const tools = activeTools(ctx).map(t => ({
    name: t.name, description: t.description, inputSchema: t.inputSchema, parallel: !!t.parallel && !t.client, early: !!t.early,
    execute: async toolInput => {
      if (signal.aborted) throw cancelled();
      phase("tool"); msg.status = "Using " + t.name + "…"; show();
      const span = startChildSpan("tool." + t.name, { kind: "tool" });
      span?.set({ "tool.name": t.name, "tool.input": capContent(toolInput || {}) });
      try {
        const r = await runInSpan(span, () => t.run(toolInput || {}, ctx, helpersFor(t.name, toolInput || {})));
        await audit(t.name, toolInput, r);
        span?.set({ "tool.output": capContent(r) }).end("ok");
        return r;
      } catch (e) {
        if (e?.code !== "cancelled" && e?.code !== "parked") await audit(t.name, toolInput, "Error: " + (e?.message || e));
        span?.set({ "tool.output": capContent(e?.message || String(e)) }).fail(e);
        throw e;
      } finally {
        phase("thinking"); msg.status = "Thinking…"; show(); persist().catch(() => {});
      }
    }
  }));
  const tool = name => tools.find(t => t.name === name);

  if (!resume && text) await learnFromAnswers({ text, chatBefore, ctx });

  phase("thinking");
  try {
    const goals = await ctx.goals();
    const intents = makeIntents(chatBefore, goals);
    // What they want, which job, and what runs: decided once, here.
    const intent = decide({ text, chatBefore, goals, docs: await ctx.docs(), applyingTo: ctx.applyingTo, resume, intents });
    activeSpan()?.set({ "agent.intent": intentLine(intent) });
    let reply = null, research = null;
    const apply = makeApply({ ctx, msg, tool, goals, intents, chatBefore, text, signal, T, act, audit, show, resume });
    apply.addFillTool(tools);
    const confirmedNote = await apply.checkWaiting();

    // 0. A card answered after its turn paused: run that tool now, then let Muse carry on.
    let resumeNote = null;
    if (resume) {
      const t = tool(resume.call.name);
      let result;
      try { result = t ? await t.execute(resume.call.input) : "That tool is no longer available."; }
      catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; result = "Error: " + (e?.message || e); }
      resumeNote = `The user ${resume.answer ? "approved" : "declined"} your earlier request (${resume.card?.summary || resume.tool}) after the last turn ended. ${resume.call.name} has now run and returned: ${short(result, 4000)}. Tell the user the outcome briefly, then continue the task if anything is left. Do not ask for this approval again.`;
    }

    // 1. "I finished my résumé" / "move my goal forward" on a document step: check the Library.
    if (intent.document && tool("docs_search")) reply = await checkDocumentStep(intent.document, tool);

    if (reply == null) {
      // 2. The current goal step is job research: tell the model to search now.
      research = intent.research || null;
      if (research && !tool("find_jobs") && !tool("jobs_search") && !tool("web_search")) reply = "Job search tools aren’t available, so I can’t research job openings right now. Turn on Settings → Web search, then ask me to move this goal forward again. I won’t use Gmail as a substitute for job research.";
    }

    if (reply == null) {
      // 3. Anything about an application (workflows/apply/).
      await apply.start(intent);
      reply = apply.s.reply;
    }

    // 4. Planning a goal: gather the facts before the model writes a plan, so it
    // can't plan without them (Dec 13: create_goal was refused for planning
    // before plan_context and before reading the résumé, turn after turn).
    let planning = null;
    if (reply == null && !resume && !research && !apply.s.application && tool("plan_context")) {
      const want = intent.planning;
      if (want) {
        try {
          const facts = await tool("plan_context").execute({ goal: want.goal });
          planning = { goal: want.goal, plan_context: facts };
          const cv = Array.isArray(facts?.resume_in_library) ? facts.resume_in_library[0] : null;
          if (cv && !facts.ask_first && !facts.same_goal_exists && isJobGoal(want.goal) && tool("docs_read")) planning.resume = await tool("docs_read").execute({ doc_id: cv.doc_id });
        } catch (e) { if (e?.code === "cancelled") throw e; planning = null; }
      }
    }

    let truncated = false;
    if (reply == null) {
      const [ideas, freshGoals] = await Promise.all([ctx.ideas(), ctx.goals()]);
      const messages = buildMessages(instructions(ctx, ideas, freshGoals), resume ? wholeChat : [...wholeChat, { ...userMsg, ...(checkin ? {} : { text }) }], { gmailOn: !!tool("mail_search") });
      if (resumeNote) messages.push({ role: "user", content: resumeNote });
      if (planning) messages.push({ role: "user", content: planBrief(planning) });
      if (research) messages.push({ role: "user", content: researchBrief(research) });
      if (apply.s.application) messages.push({ role: "user", content: applicationBrief(apply.s) });
      // With the application form open and filled in, opening or switching tabs can
      // only lose it (evals, Dec 21: the model opened the same form again).
      const formOpen = apply.s.application && filledEnough(apply.s.application.form);
      const away = new Set(["mail_search", "mail_send", ...(formOpen ? ["browser_open", "browser_focus"] : [])]);
      let loopTools = apply.s.application ? tools.filter(t => !away.has(t.name)) : tools;
      // Nothing to track on: with no job goal, track_application can only fail, and
      // the model then talked about the missing goal instead of the email it had
      // just found (golden eval, Dec 22). Kept when the user asks for a goal or to
      // save or track something.
      const canTrack = freshGoals.some(g => isJobGoal(g.goal) || (g.applications || []).length);
      if (!canTrack && !planning && !research && !intent.planning && !/\b(?:goals?|track|tracker|save|add|log|not interested|skip|(?:i|i've|we)(?: have| just| already)* (?:applied|submitted))\b/i.test(text)) loopTools = loopTools.filter(t => t.name !== "track_application");
      // Backstop: the model read an application form's fields before anything
      // filled it this turn (no apply rule matched its wording): fill it in code
      // first, and give the model the filled form (Dec 21, "Please apply the first 1").
      if (tool("fill_application")) loopTools = loopTools.map(t => t.name !== "browser_fields" ? t : { ...t, execute: async input => {
        const form = await t.execute(input);
        // A posting whose form isn't open yet counts too: code presses Apply
        // (Samsara, Dec 23: the model kept filling the page's region menu).
        if (apply.s.application?.form || !(isApplicationForm(form) || (looksLikeJobPage(form, { byAddress: true }) && !(form?.page?.password_fields > 0)))) return form;
        return tool("fill_application").execute({});
      } });
      const out = await runLoop({
        llm, messages, tools: loopTools, tier, signal,
        onText: partial => { phase("answering"); msg.text = partial; emit("text", { id: msg.id, text: partial }); persistSoon(); }
      });
      reply = out.text; truncated = out.truncated;
    }
    // The form still needs answers only the user has: make sure the reply asks
    // each one, numbered, so "1. $200k" can be read back. The model sometimes
    // summed up what it filled and forgot the question (evals, Dec 21).
    // Read once: the Submit card below uses the same read.
    // Not after a Submit click: that turn is about whether it went through.
    const clicked = (msg.acts || []).some(a => a.tool === "browser_click" && /submit|site confirmed|didn't accept/i.test(a.label || ""));
    const liveForm = apply.s.application && reply && !clicked && tool("browser_fields") ? await tool("browser_fields").execute({}).catch(() => null) : undefined;
    if (liveForm) {
      await apply.noteForm(liveForm);
      // Not the ones the reply already asks to set in Chrome (Samsara, Dec 23: all
      // seven were listed twice).
      const listed = new Set((apply.s.application.stuck || []).map(x => x.label));
      const extra = missingQuestions(reply, requiredEmpty(liveForm).filter(q => !listed.has(q)));
      if (extra) reply = reply.trim() + "\n\n" + extra;
    }
    msg.text = reply;
    if (truncated) msg.error = "The reply was cut short. Ask for less at once.";

    // 5. Filled the application, then asked in words whether to submit: show the
    // Submit card instead (it summarises the live form and has a Submit now button).
    // Not when a required field is still empty: then the reply is (rightly)
    // asking the user for it, and a Submit card would contradict it.
    if (readyToSubmit(msg.acts, reply) && tool("browser_snapshot") && tool("browser_click") && tool("browser_fields")) {
      const form = liveForm !== undefined ? liveForm : await tool("browser_fields").execute({}).catch(() => null);
      const page = await tool("browser_snapshot").execute({}).catch(() => null);
      const button = form && !requiredEmpty(form).length ? submitButton(page) : null;
      if (button) {
        msg.text = (reply ? reply.trim() + "\n\n" : "") + "When you're ready, press Submit now on the card.";
        show();
        try { await tool("browser_click").execute({ selector: button.selector, description: `Submit the application (${button.text})` }); }
        catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; msg.text = reply; }
      }
    }

    // 6. A Submit went out this turn: Muse finds out whether it went through
    // (the page, then Gmail) and says so itself; the job's status follows.
    await apply.settleSubmit();
    if (confirmedNote && !/^Yes: /.test(msg.text || "")) msg.text = confirmedNote + (msg.text || "");
    // The model repeats old lines like "Gmail isn't connected" without checking.
    // Only when Gmail really worked this turn: a true "reconnect Google" stays.
    const gmailFailedNow = ctx.gmailFailed || (msg.acts || []).some(x => x.tool === "mail_search" && x.error);
    if (tool("mail_search") && !gmailFailedNow && msg.text && withoutNotConnected(msg.text) !== String(msg.text).trim())
      msg.text = withoutNotConnected(msg.text) || "Gmail is connected. Ask me to check your application and I'll look.";
  } catch (e) {
    if (e?.code === "parked") {
      const mins = Math.max(1, Math.round(T.approval / 60_000));
      msg.text = (msg.text ? msg.text + "\n\n" : "") + `I'm waiting for your answer on the card above. Answer it within ${mins} minute${mins === 1 ? "" : "s"} of when it appeared and I'll carry on.`;
    } else if (e?.text && e.code !== "refused") msg.text = e.text;
    if (e?.code === "refused") msg.text = "";
    if (e?.code !== "cancelled" && e?.code !== "parked") {
      msg.error = ERR[e?.code] || "Muse couldn't reach the assistant. Send your message again.";
      emit("error", { code: e?.code || "unknown", message: e?.message || String(e) });
    }
  } finally {
    clearInterval(cancelPoll);
    running.delete(msg.id);
  }

  msg.live = false; delete msg.status;
  for (const a of msg.acts) if (a.approval === "pending" && !a.parked) { a.approval = "expired"; a.label = "No answer: " + (a.card?.summary || "request"); }
  if (!msg.text && !msg.error && msg.acts.length) msg.text = "Done.";
  if (!msg.text && !msg.error && !msg.acts.length) msg.hidden = true; // stopped before anything happened

  // Remember what the user said about themselves (server/agent/memory/automemory.js).
  if (text && !checkin && !resume && !msg.error && !signal.aborted) {
    const lastAssistantText = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text)?.text || "";
    await rememberFromTurn({ userText: text, lastAssistantText, enabled: data.prefs?.autoMemory !== false }, {
      llm, memory: data.memory || [], signal,
      setMemory: list => ctx.setData({ memory: list }),
      act: (fact, extra) => act("remember", "Remembered: " + fact, extra)
    });
  }
  activeSpan()?.set({ "agent.output.text": capContent(msg.text || ""), "agent.output.error": msg.error ? String(msg.error.code || msg.error) : undefined, "agent.output.approvals": msg.acts.filter(a => a.approval).map(a => ({ tool: a.tool, approval: a.approval })) });
  await persist();
  show();
  if (changedKeys.size) emit("changed", { keys: [...changedKeys] });
  phase(null);
  emit("done", { id: msg.id });
  return msg;
}
