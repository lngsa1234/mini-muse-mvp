/*
 * Applying to a job, one step after another, each step saved:
 *
 *   picked → checked (the posting is still open) → tailored → form_open
 *     → needs_answers / ready → submitted → confirmed      (or blocked + why)
 *
 * setStep() writes the step on the job's tracker entry (application.apply) and
 * on Muse's message (applyingTo.progress), so the next turn knows where the
 * application is instead of working it out from the chat, and the Goals page
 * shows it. The résumé is tailored before the form is opened when the posting
 * can be read, and always before one is attached; if it can't be tailored, Muse
 * asks before using the original.
 */
import { saysApplied } from "../../tools/goals.js";
import { ANOTHER_JOB, nextJobs, proposeNext, proposedIn } from "../find-jobs/shortlist.js";
import { startChildSpan } from "../../../observe/trace-node.js";
import { capContent } from "../../../observe/trace-core.js";
import { isEmailRequest, asksApplicationStatus } from "../../../../public/js/agent/intent.js";
import { requiredQuestions, checkboxGroup, groupAnswers, draftPrompt, isPlaceholder as placeholder, applicantFacts, answerFor, unanswered, answersNumbered } from "../../context/applicant.js";
import { findConfirmation, confirmationQuery, withoutClaims, withoutCheckYourself, codeField, codeIn, findCodeEmail, codeQuery } from "./confirm.js";
import { isJobGoal } from "../plan-goal/plan.js";
import { NEVER_GUESS, SALARY, postedRange, askWithin, salaryValue, salaryReason, suggestPrompt, acceptAnswers, openFields, isFollowUp, notApplicable } from "./estimates.js";
import { rejected, unknownCompany } from "../../intent/company-names.js";
import { LOG_ID } from "./job-log.js";
import { ANSWER_PREFIX } from "../../context/applicant.js";
import { ERR } from "../../../../public/js/agent/errors.js";
import { findResume } from "../../tools/jobs.js";
import { lostFacts } from "../../../../public/js/features/jobs/tailor.js";
import { isTailored } from "../../../../public/js/features/library/rank.js";
import { looksLikeJobPage, pageName, jobFromPage } from "../../../../public/js/agent/jobpage.js";
import { forUser, filledEnough, isApplicationForm, openQuestions, picksFromList, requiredEmpty, stillEmpty, missingQuestions, resumeTexts, DOUBLE_CHECK, DOUBTS_MAIL, SAID_ABOUT_MAIL, APPLICATION_TALK, boardGuesses, mentions, resumeUpload, pickResume, submitButton, sameUrl, saidWithAnswers, tailoredDoc, USE_ORIGINAL } from "./form.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// One turn's apply flow. `s` is what the turn reads back: the reply (when code
// answered), the application page and form, and whether a posting was opened.
export function makeApply({ ctx, msg, tool, goals, intents, chatBefore, text, signal, T, act, audit, show, resume }) {
const s = { reply: null, application: null, opened: null, lost: null };
const prev = ctx.applyingTo;
const stop = e => e?.code === "cancelled" || e?.code === "parked";
const lower = v => String(v || "").toLowerCase();
// Muse asked whether to use the original résumé, and the user said yes.
s.original = !!prev?.progress?.original || (/tailor/.test(prev?.progress?.reason || "") && USE_ORIGINAL.test(text));

// Save where this application is. Best effort: tracking never stops the work.
async function setStep(job, step, { waiting, reason } = {}) {
  const at = { step, ...(waiting?.length ? { waiting } : {}), ...(reason ? { reason } : {}), ...(s.original ? { original: true } : {}) };
  const on = msg.applyingTo || job;
  if (!on) return;
  msg.applyingTo = { company: on.company || "", role: on.role || "", url: on.url || "", goal_id: on.goal_id, ...on, progress: at };
  try {
    const found = await appFor(msg.applyingTo);
    if (found && JSON.stringify({ ...found.app.apply, t: 0 }) !== JSON.stringify({ ...at, t: 0 })) await saveApp(found, { apply: at });
  } catch (e) { if (stop(e)) throw e; }
}
// The step a form is at: which required questions are still empty, if any.
async function noteForm(form) {
  if (!form?.fields?.length || !msg.applyingTo) return;
  const waiting = requiredEmpty(form);
  await setStep(null, waiting.length ? "needs_answers" : "ready", { waiting });
}
// This conversation already has the job's form open: no need to start over.
// (Answers to Muse's numbered questions about a form mean the same.)
const answering = answersNumbered(text, intents.lastAssistantText) || picksFromList(text, intents.lastAssistantText);
const underWay = job => !!job && (answering || ["form_open", "needs_answers", "ready", "submitted"].includes(prev?.progress?.step) && lower(prev.company) === lower(job.company));

// Before Chrome is touched: is the posting still open, and is the résumé
// tailored? Returns what to tell the user when the application stops here, or "".
async function prepare(job, url = job?.url) {
  if (underWay(job)) return "";
  if (job) await setStep(job, "picked");
  const posting = url && ctx.services.jobPosting ? await ctx.services.jobPosting({ url }).catch(() => null) : null;
  if (posting?.status === 200) {
    s.posting = posting.json;
    if (posting.json.closed) return closed(job);
    if (job) await setStep(job, "checked");
  }
  return job?.url ? ensureTailored(job) : "";
}
async function closed(job) {
  if (job) await setStep(job, "blocked", { reason: "the posting is closed" });
  return `${job ? `The ${job.company}${job.role ? ` “${job.role}”` : ""}` : "That"} posting is closed, so I didn't apply. Say “apply to the next one” and I'll suggest another saved job.`;
}
// The résumé for this job: the one already tailored, else a new one. page: the
// open posting, for when the link alone couldn't be read.
async function ensureTailored(job, page) {
  if (!tool("tailor_resume") || s.original || !job?.company) return "";
  const docs = await ctx.docs();
  // One that lost a degree or its years (Samsara's, Dec 23) is written again,
  // once; the old document stays in the Library, and the newest is attached.
  const have = tailoredDoc(docs, job), mine = findResume(docs);
  const redo = !!have && !!mine && mine.id !== have.id && docs.filter(d => d.title === have.title).length === 1 && lostFacts(have.text, mine.text).length > 0;
  if (have && !redo) { if (!page) await setStep(job, "tailored"); return ""; }
  // Drafted before this step existed: that application already has its résumé.
  if (!redo && (job.status !== "saved" || !mine)) return "";
  const before = msg.text;
  msg.text = `Tailoring your résumé for ${job.company}…`; show();
  try {
    const posting_text = String(page?.text || "").length >= 200 ? String(page.text) : undefined;
    await tool("tailor_resume").execute({ company: job.company, role: job.role || page?.title || "", url: job.url || page?.url, ...(posting_text ? { posting_text } : {}), goal_id: job.goal_id });
    await setStep(job, "tailored");
    return "";
  } catch (e) {
    if (stop(e)) throw e;
    const why = String(e?.message || e);
    if (/posting is closed/i.test(why)) return closed(job);
    // The posting couldn't be read from its link: try again from the open page.
    const busy = ["no_credits", "rate_limited"].includes(e?.code) ? ERR[e.code] : "";
    if (!page && !busy && !/usable tailored|valid JSON/i.test(why)) return "";
    await setStep(job, "blocked", { reason: "couldn't tailor the résumé" });
    return `I couldn't tailor your résumé for ${job.company}${job.role ? ` “${job.role}”` : ""}, so I haven't filled anything in.${busy ? ` ${busy}` : ""} Say “try again”, or “use my original résumé” and I'll apply with that one.`;
  } finally { msg.text = before; }
}
// Read the form, pressing the posting's own Apply button first when the form
// isn't there yet (Samsara: "Apply Now" on its careers site loads Greenhouse's
// form in a frame). Only a button the page says opens the application, which
// sends nothing. A form that's still loading is read again.
async function openTheForm(app) {
  const read = async () => { try { app.form = await tool("browser_fields").execute({}); delete app.formError; } catch (e) { if (stop(e)) throw e; app.formError = e?.message || String(e); } };
  await read();
  if (isApplicationForm(app.form) || app.form?.page?.password_fields > 0) return;
  // Its Submit button is already on the page: the form is open, nothing to press.
  if (submitButton(app.page)) { if (!app.form) await read(); return; }
  const opener = (app.page?.buttons || []).find(b => !b.submits && /^\s*(?:apply(?: now| here| today| online| for (?:this|the) (?:job|role|position))?|start (?:your |my )?application|i['’]m interested)\s*[!→>]*\s*$/i.test(b.text || ""));
  if (!opener) return;
  const what = await ctx.clientTool("browser_describe", { selector: opener.selector }).catch(e => { if (stop(e)) throw e; return null; });
  if (!(what?.opensApplication === true && what.submits === false)) return;
  await tool("browser_click").execute({ selector: opener.selector, description: `Open the application form (${opener.text})` });
  for (let i = 0; i < 4 && !isApplicationForm(app.form); i++) { await sleep(T.pageLoad ?? 2500); await read(); }
  // The Submit button is on the page as it is now.
  app.page = await tool("browser_snapshot").execute({}).catch(e => { if (stop(e)) throw e; return app.page; });
}
// Fill the open application form from what Muse knows, in code: attach the
// résumé, then name, email, phone, location, work authorization… from the
// résumé, saved application answers and what the user said. The model only
// handles what's left (open questions, and asking the user the rest).
// Used by step 3 and by the fill_application tool, so an application is
// filled the same way however it was asked for (Dec 21: "Please apply the
// first 1" matched no rule, and the model listed every field back with
// "[Your First Name]" placeholders).
async function fillOpenForm(app, job, { tailor = true } = {}) {
  await openTheForm(app);
  // Remember the application this conversation is on, link included, and
  // make an untracked one a tracked job (Toast never was, so later turns
  // had nothing to find its tab with).
  {
    // An untracked job with no tailored résumé: the page itself names the
    // company. Without it nothing later could look for its email (Motive, Dec 22).
    const known = job?.company ? job : intents.tailoredFor(app.page);
    const onPage = jobFromPage(app.page);
    const cv = known || (onPage.company ? onPage : job);
    const pageUrl = /^https?:/i.test(app.page?.url || "") ? app.page.url : "";
    msg.applyingTo = { company: cv?.company || "", role: cv?.role || app.page?.title || "", url: pageUrl || job?.url || "", goal_id: job?.goal_id };
    if (cv?.company && (!job || job.untracked)) {
      const goal = goals.find(g => g.id === job?.goal_id) || goals.find(g => isJobGoal(g.goal)) || { id: LOG_ID, applications: [] };
      if (!(goal.applications || []).some(x => String(x.company).toLowerCase() === cv.company.toLowerCase())) {
        await ctx.repo.updateGoal(goal.id, { application: { company: cv.company, role: cv.role || "", status: "drafted", url: pageUrl, note: "Added when Muse started this application." } }).catch(() => {});
        ctx.changed("plans");
        msg.applyingTo.goal_id = goal.id;
      }
    }
  }
  // The résumé upload is Muse's job, not the user's: attach the tailored
  // résumé now (it sends nothing) instead of leaving it to the model,
  // which asked the user to click "Upload Resume".
  const upload = resumeUpload(app.form);
  if (app.form?.fields?.length) await setStep(job, "form_open");
  if (upload && tailor && !answering) {
    const at = msg.applyingTo || {};
    app.blocked = await ensureTailored(job || (at.company && at.role && !intents.tailoredFor(app.page) ? { ...at, status: "saved" } : null), app.page || {});
    if (app.blocked) return app;
  }
  const cvForUpload = upload && tool("browser_attach_resume") ? resumeFor(await ctx.docs(), job || msg.applyingTo) : null;
  if (cvForUpload) {
    try {
      await tool("browser_attach_resume").execute({ selector: upload.selector, doc_id: cvForUpload.id });
      app.attached = cvForUpload.title || cvForUpload.id;
      app.form = await tool("browser_fields").execute({}).catch(() => app.form);
    } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
  }
  // Standard fields from facts Muse has (résumés + what the user told it):
  // name, email, phone, location, postal code, links, work authorization,
  // sponsorship, agreements, declined self-ID. Code fills them, then the
  // model only handles what's left.
  const facts = applicantFacts({ resumes: resumeTexts(await ctx.docs()), memory: ctx.data?.memory || [], said: saidWithAnswers(chatBefore, text), profile: ctx.data?.applicant });
  const answers = [...(app.form?.fields || []).filter(f => unanswered(f) && !checkboxGroup(f)).map(f => ({ selector: f.selector, value: answerFor(f, facts) })).filter(a => a.value), ...groupAnswers(app.form, facts, { asked: intents.lastAssistantText, text })];
  if (answers.length && tool("browser_fill")) {
    try {
      app.autofill = await tool("browser_fill").execute({ fields: answers });
    } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; app.fillError = e?.message || String(e); }
    // Always reply from the form as it is now, even after a fill that
    // "failed" (it usually did most of the work); retry what's still empty once.
    app.form = await tool("browser_fields").execute({}).catch(() => app.form);
    const left = answers.filter(a => { const f = (app.form?.fields || []).find(x => x.selector === a.selector); return f && unanswered(f); });
    if (left.length) {
      try {
        const again = await tool("browser_fill").execute({ fields: left });
        app.autofill = { ...(app.autofill || {}), filled: [...new Set([...(app.autofill?.filled || []), ...(again?.filled || [])])] };
        delete app.fillError;
      } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
      app.form = await tool("browser_fields").execute({}).catch(() => app.form);
      // Known answers the site won't keep: the user has to set these.
      app.stuck = left.map(a => ({ ...a, label: (app.form?.fields || []).find(f => f.selector === a.selector && unanswered(f))?.label })).filter(a => a.label);
    }
  }
  // The whole résumé, header included (name, email, phone, city): search
  // snippets can leave the header out, and then Muse asked the user for them.
  try {
    const cv = resumeFor(await ctx.docs(), job || msg.applyingTo);
    app.resume = cv && tool("docs_read") ? await tool("docs_read").execute({ doc_id: cv.id }) : await tool("docs_search").execute({ query: "résumé resume CV name email phone experience education skills" });
  } catch (_) {}
  // Open questions ("What about Motive makes it an appealing place to
  // work?"): drafted here from the résumé and the posting, filled, and shown
  // to the user to review. The model wrote generic ones from neither (Dec 21).
  const open = openQuestions(app.form).slice(0, 3);
  const cvText = typeof app.resume === "object" ? app.resume?.text : "";
  if (open.length && cvText && ctx.llm?.json && tool("browser_fill")) {
    const company = job?.company || msg.applyingTo?.company || "";
    const drafts = (await Promise.all(open.map(q => ctx.llm.json(draftPrompt({ question: q, company, posting: app.page?.text, resume: cvText }), { tier: "default", signal, purpose: "Draft application answer", about: `${company || "application"} · ${q.slice(0, 60)}`, using: app.resume?.title || "résumé" })
      .then(o => ({ q, a: String(o?.answer || "").trim() }))
      .catch(e => { if (e?.code === "cancelled") throw e; return null; })))).filter(d => d?.a && !placeholder(d.a));
    const fields = drafts.map(d => ({ selector: (app.form?.fields || []).find(f => f.label === d.q)?.selector, value: d.a })).filter(f => f.selector);
    if (fields.length) {
      try { await tool("browser_fill").execute({ fields }); app.drafted = drafts; }
      catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
      app.form = await tool("browser_fields").execute({}).catch(() => app.form);
    }
  }
  await answerRest(app, job, cvText);
  // Then the "if you selected other" kind, now that the question before is answered.
  const skip = notApplicable(app.form);
  if (skip.length && tool("browser_fill")) {
    try { await tool("browser_fill").execute({ fields: skip }); } catch (e) { if (stop(e)) throw e; }
    app.form = await tool("browser_fields").execute({}).catch(() => app.form);
  }
  await noteForm(app.form);
  return app;
}
// The required questions still open after the facts and the drafts: one model
// call that sees only those, and only returns text. Code checks it and fills
// it. Pay comes from the posting's own range when it has one.
async function answerRest(app, job, cvText) {
  if (!tool("browser_fill") || !isApplicationForm(app.form)) return;
  const stuck = new Set((app.stuck || []).map(x => x.selector));
  const open = requiredQuestions(app.form).filter(q => !stuck.has(q.selector) && !isFollowUp(q) && !NEVER_GUESS.test(q.label || ""));
  if (!open.length) return;
  const company = job?.company || msg.applyingTo?.company || "", role = job?.role || msg.applyingTo?.role || "";
  const posting = s.posting?.text || app.page?.text || "", range = postedRange(s.posting?.facts, posting);
  const got = [];
  for (const q of open) if (range && SALARY.test(q.label || "") && q.selector) {
    const value = salaryValue(q, askWithin(range));
    if (value) got.push({ q, fields: [{ selector: q.selector, value }], value, estimate: true, why: salaryReason(range) });
  }
  const rest = open.filter(q => !got.some(g => g.q === q)).slice(0, 15);
  if (rest.length && cvText && ctx.llm?.json) {
    const notes = (ctx.data?.memory || []).map(f => (typeof f === "string" ? f : f?.fact || "")).filter(f => f && !f.startsWith(ANSWER_PREFIX)).slice(0, 30);
    try { got.push(...acceptAnswers(await ctx.llm.json(suggestPrompt({ questions: rest, company, role, posting, resume: cvText, notes, request: text }), { tier: "default", signal, purpose: "Answer what's left on the form", about: `${company || "application"} · ${rest.length} question${rest.length === 1 ? "" : "s"}`, using: app.resume?.title || "résumé" }), rest)); }
    catch (e) { if (stop(e)) throw e; }
  }
  if (!got.length) return;
  try { await tool("browser_fill").execute({ fields: got.flatMap(g => g.fields) }); }
  catch (e) { if (stop(e)) throw e; }
  app.form = await tool("browser_fields").execute({}).catch(() => app.form);
  // Only what the form kept counts as answered.
  const kept = got.filter(g => g.fields.some(f => { const x = (app.form?.fields || []).find(y => y.selector === f.selector); return x && !unanswered(x); }));
  app.estimates = kept.filter(g => g.estimate).map(g => ({ label: g.q.group ? "Pick any that apply" : g.q.label, value: g.value, selectors: g.fields.map(f => f.selector), ...(g.why ? { why: g.why } : {}) }));
  app.fromResume = kept.filter(g => !g.estimate).map(g => ({ label: g.q.label, value: g.value }));
  if (msg.applyingTo) msg.applyingTo.estimates = [...estimated().filter(e => !app.estimates.some(x => x.label === e.label)), ...app.estimates];
}
// Muse's estimates on this application, also from earlier messages, so the
// Submit card can mark them.
const estimated = () => msg.applyingTo?.estimates || (prev?.estimates && (!msg.applyingTo || lower(prev.company) === lower(msg.applyingTo.company)) ? prev.estimates : []);
ctx.estimates = estimated;
ctx.applyingNow = () => msg.applyingTo;

// What the user hears once the form is filled, written by code: what Muse
// estimated or drafted, then the questions only they can answer, or the Submit
// card. null: not something code can finish (a next page, a sign-in,
// no form yet), so the model takes it from here.
async function finish(app) {
  const form = app.form, clean = l => String(l || "").replace(/[\s*:]+$/, "");
  if (!(isApplicationForm(form) || filledEnough(form)) || form.page?.password_fields > 0) return null;
  const stuck = (app.stuck || []).filter(x => (form.fields.find(f => f.selector === x.selector) || {}).required && unanswered(form.fields.find(f => f.selector === x.selector)));
  const need = requiredQuestions(form).filter(q => !stuck.some(x => x.selector === q.selector));
  const button = submitButton(app.page);
  if (!need.length && !stuck.length && !button) return null;
  const at = msg.applyingTo || {}, name = at.company ? `${at.company} application` : "application";
  const guesses = estimated(), drafts = app.drafted || [];
  const parts = [`I filled in the ${name}${app.attached ? ` and attached “${app.attached}”` : ""}.`];
  if (guesses.length) parts.push(`**My estimates, please check:**\n${guesses.map(e => `- ${clean(e.label)}: **${e.value}**${e.why ? ` (${e.why})` : ""}`).join("\n")}`);
  if (app.fromResume?.length) parts.push(`**From your résumé:**\n${app.fromResume.map(e => `- ${clean(e.label)}: ${e.value}`).join("\n")}`);
  if (drafts.length) parts.push(`**Drafted for you:**\n${drafts.map(d => `- “${clean(d.q)}” → “${d.a}”`).join("\n")}`);
  if (stuck.length) parts.push(`**The site didn't keep these, so please set them in Chrome:**\n${stuck.map(x => `- ${clean(x.label)}: ${x.value}`).join("\n")}`);
  const change = guesses.length || drafts.length ? "To change anything, tell me (like “make my salary $210k”) or edit it in Chrome. " : "";
  if (need.length) return [...parts, missingQuestions("", need.map(q => q.label)), change.trim()].filter(Boolean).join("\n\n");
  if (stuck.length) return [...parts, `${change}Then say “continue” and I'll get it ready to submit.`].join("\n\n");
  if (/\b(?:don'?t|do not|without|not yet)\b[^.?!]{0,25}\bsubmit/i.test(text)) return [...parts, `${change}It's ready: say “submit it” when you want the Submit card.`].join("\n\n");
  msg.text = [...parts, `${change}Nothing is sent until you press Submit now on the card.`].join("\n\n"); show();
  const out = await tool("browser_click").execute({ selector: button.selector, description: `Submit the application (${button.text})` });
  // Approved or not, settleSubmit() (end of turn) says what happened and sets
  // the job's status only on a confirmation.
  if (typeof out === "string") return `${/did not answer/i.test(out) ? "I didn't get an answer, so I didn't submit it." : "OK, I didn't submit it."} The form is still filled in your Chrome tab.${[...parts.slice(1), change.trim()].filter(Boolean).map(x => `\n\n${x}`).join("")}`;
  return guesses.length ? `Sent with my estimates: ${guesses.map(e => `${clean(e.label)}: ${e.value}`).join("; ")}.` : "";
}
// With "use my original résumé", that one, even if another job's exists.
const resumeFor = (docs, job) => s.original ? pickResume(docs.filter(d => !isTailored(d)), null) : pickResume(docs, job);

// One tool for any application: the model calls it instead of reading and
// filling field by field.
function addFillTool(tools) {
if (tool("browser_fields") && tool("browser_fill") && tool("browser_snapshot")) {
  tools.push({
    name: "fill_application", description: "Fill the job application form open in Chrome (or open url first) from the applicant's résumé, saved application answers and what the user said. Use this for any request to apply to a job or fill an application, before browser_fill. It attaches the résumé, fills every field it can, and returns the fields still empty plus the résumé: write open answers (e.g. \"why this company?\") from the résumé and the posting with browser_fill, ask the user the rest as one numbered list, and never put placeholders like \"[Your Name]\" in a reply. It never submits.",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "The posting or application link, if the form isn't open yet." } } },
    parallel: false, early: false,
    execute: async ({ url } = {}) => {
      const span = startChildSpan("tool.fill_application", { kind: "tool" });
      span?.set({ "tool.name": "fill_application", "tool.input": capContent({ url }) });
      try {
        const job = url ? jobAt(url) : msg.applyingTo?.company ? jobAt(msg.applyingTo.url) : null;
        if (job) msg.applyingTo = { company: job.company, role: job.role || "", url: job.url || "", goal_id: job.goal_id };
        const halt = url ? await prepare(job, url) : "";
        if (halt) { span?.set({ "tool.output": halt }).end("ok"); return halt; }
        if (url) { await tool("browser_open").execute({ url }); await sleep(T.pageLoad ?? 2500); }
        const app = { page: await tool("browser_snapshot").execute({}) };
        if (!looksLikeJobPage(app.page)) { const r = `The Chrome tab is ${pageName(app.page)}, which isn't a job application, so nothing was filled. Open the posting (pass its url) and call fill_application again.`; span?.set({ "tool.output": r }).end("ok"); return r; }
        await fillOpenForm(app, job || (msg.applyingTo?.company ? msg.applyingTo : null));
        if (app.blocked) { span?.set({ "tool.output": app.blocked }).end("ok"); return app.blocked; }
        if (!s.application) s.application = app; else Object.assign(s.application, app);
        const filled = (app.autofill?.filled || []).length;
        act("fill_application", `filled ${filled} field${filled === 1 ? "" : "s"} from your résumé and saved answers${app.attached ? ", attached your résumé" : ""}`);
        // Code finishes the turn (the questions only the user can answer, or the
        // Submit card): the model has nothing to add to a filled form.
        const said = await finish(app);
        if (said != null) {
          span?.set({ "tool.output": capContent({ filled_from_facts: filled, estimates: app.estimates || [], drafted: app.drafted || [], still_empty: requiredEmpty(app.form), reply: said }) }).end("ok");
          throw Object.assign(new Error("answered"), { code: "answered", text: said });
        }
        const out = { page: { title: app.page?.title, url: app.page?.url }, filled_from_facts: filled, attached_resume: app.attached || null,
          buttons: app.page?.buttons, drafted: app.drafted || [], still_empty: requiredEmpty(app.form), form: openFields(app.form), resume: app.resume,
          next: (app.form?.fields || []).length ? `${app.drafted?.length ? `You drafted and filled these answers from the résumé and the posting: quote each one to the user as your draft, so they can edit it in Chrome: ${app.drafted.map(d => `“${d.q}” → “${d.a}”`).join("; ")}. ` : ""}${stillEmpty(app.form)}${openQuestions(app.form).length ? ` Open questions you can draft yourself from the résumé and the posting (2-4 sentences each, first person, only what the résumé supports): ${openQuestions(app.form).map(q => `“${q}”`).join(", ")}. Fill your drafts with browser_fill and tell the user you drafted them so they can edit; don't ask them these.` : ""} Don't submit; summarise what was filled and ask the user to review the form in Chrome.` : "No application fields on this page: if it's a posting with an Apply button (see buttons), click it with browser_click (it opens the form and needs no approval), then call fill_application again. Don't submit." };
        span?.set({ "tool.output": capContent(out) }).end("ok");
        await audit("fill_application", { url }, out);
        return out;
      } catch (e) { if (e?.code !== "answered") span?.set({ "tool.output": capContent(e?.message || String(e)) }).fail(e); throw e; }
    }
  });
}

}
// The tracked job behind a link.
function jobAt(url) { return goals.flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id }))).find(a => sameUrl(a.url, url)) || null; }
// The tracked application a submit or a pending confirmation belongs to.
const appFor = async job => {
  if (!job?.company) return null;
  const goals = await ctx.goals();
  const at = goals.flatMap(goal => (goal.applications || []).filter(a => lower(a.company) === lower(job.company)).map(app => ({ goal, app })));
  // Two openings at one company: the one with this role or link.
  return at.find(x => job.role && lower(x.app.role) === lower(job.role)) || at.find(x => sameUrl(x.app.url, job.url)) || at[0] || null;
};
// Only what changes, so a step saved meanwhile isn't overwritten.
const saveApp = async (found, patch) => {
  await ctx.repo.updateGoal(found.goal.id, { application: { company: found.app.company, role: found.app.role, status: found.app.status, ...patch } }).catch(() => {});
  ctx.changed("plans");
};
const searchMail = async job => {
  if (!tool("mail_search")) return { checked: false, found: null };
  try { return { checked: true, found: findConfirmation(await tool("mail_search").execute({ query: confirmationQuery(job) }), job, job.submitted_at) }; }
  catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; ctx.gmailFailed = true; return { checked: false, found: null, error: e?.message || String(e) }; }
};
const gmailProblem = mail => !tool("mail_search") ? "Gmail isn't connected" : /expired|reconnect/i.test(mail?.error || "") ? "your Google connection has expired (reconnect Google in Settings)" : mail?.error ? `Gmail answered with an error (${mail.error})` : "";
// The code the site emailed, from Gmail.
const codeFromMail = async job => {
  if (!tool("mail_search")) return { code: "", problem: gmailProblem(null) };
  try {
    const msgs = await tool("mail_search").execute({ query: codeQuery(job) });
    const m = findCodeEmail(msgs, job, job.submitted_at);
    return { code: m ? codeIn(`${m.subject} ${m.preview}`) : "", from: m?.subject || "" };
  } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; ctx.gmailFailed = true; return { code: "", problem: gmailProblem({ error: e?.message || String(e) }) }; }
};
// Where an application stands, from Gmail: a confirmation, or a code the
// site is still waiting for. Times in the user's time zone.
const when = d => { try { return new Date(d).toLocaleString("en-US", { timeZone: ctx.tz || "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch { return d; } };
async function applicationStatus(job, { said = false } = {}) {
  // The conversation is on this job now: "try again" next means its check.
  if (!msg.applyingTo) msg.applyingTo = { company: job.company, role: job.role || "", url: job.url || "", goal_id: job.goal_id, ...(job.submitted_at ? { submitted_at: job.submitted_at } : {}) };
  // Never sent by Muse, as far as it knows: say that first.
  const known = await appFor(job);
  const unsent = !said && !job.submitted_at && (!known || ["saved", "drafted"].includes(known.app.status));
  const none = unsent ? `No: I haven't submitted an application to ${job.company}${job.role ? ` (“${job.role}”)` : ""}. ` : "";
  const next = unsent ? ` Say “apply to ${job.company}” and I'll open it and fill it in.` : "";
  if (!tool("mail_search")) return `${none}I can't check: ${gmailProblem(null)}. Connect Gmail in Settings and I'll look for ${job.company}'s confirmation; or, if you know it went through, click the job's status on the Goals page.`;
  let mails;
  try { mails = await tool("mail_search").execute({ query: confirmationQuery(job) }); }
  catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; ctx.gmailFailed = true; return `${none}I can't check Gmail right now: ${gmailProblem({ error: e?.message || String(e) })}.${next}`; }
  const all = Array.isArray(mails) ? mails : [];
  // Sent at a known time: an earlier application's email doesn't count
  // (Motive confirmed one on Dec 17 and another on Dec 22).
  const conf = findConfirmation(all, job, job.submitted_at);
  const older = conf ? null : findConfirmation(all, job, null);
  const code = findCodeEmail(all, job, null);
  const found = await appFor(job);
  const name = `${job.company}${job.role ? ` “${job.role}”` : ""}`;
  if (code && (!conf || String(code.date) > String(conf.date))) {
    const value = codeIn(`${code.subject} ${code.preview}`);
    msg.applyingTo = { company: job.company, role: job.role || "", url: job.url || found?.app?.url || "", goal_id: job.goal_id || found?.goal?.id, step: "code", code: value };
    return `Not finished yet: ${job.company} emailed a verification code on ${when(code.date)} (“${code.subject}”) and is waiting for it: **${value}**. Say “enter the code” and I'll finish the ${name} application in your Chrome tab (codes can expire, so sooner is better).`
      + (conf ? `\n\nAlso in your Gmail: “${conf.subject}” on ${when(conf.date)}, so ${job.company} has received an application from you before. Check it isn't for this same role.` : "");
  }
  if (conf) {
    // Record the email even when it's already marked applied (on the user's word).
    const later = found && ["interview", "offer", "rejected"].includes(found.app.status);
    if (found && (found.app.status !== "applied" || !found.app.confirmation)) await saveApp(found, { ...(later ? {} : { status: "applied" }), confirmation: `email: ${conf.subject}` });
    return `Yes: ${job.company} confirmed it — “${conf.subject}” on ${when(conf.date)}.${found ? " It's marked applied." : ""}`;
  }
  if (unsent) return `${none}Your Gmail has no confirmation from them either.${next}`;
  return `Not confirmed: there's no confirmation from ${job.company} in your Gmail ${/newer_than:14d/.test(confirmationQuery(job)) ? "from the last two weeks" : "since you submitted"}. If you submitted, the confirmation may still be on its way; I'll keep checking.${older ? ` (There is an earlier one, “${older.subject}” on ${when(older.date)}, from before this submit.)` : ""}`;
}
// Type the code into the page and press its button. The user already
// approved this application's Submit; the code only finishes it.
const enterCode = async code => {
  const form = await tool("browser_fields").execute({}).catch(() => null);
  const field = codeField(form);
  if (!field) return "I couldn't find where to enter the code on the page.";
  await tool("browser_fill").execute({ fields: [{ selector: field.selector, value: code }] });
  const page = await tool("browser_snapshot").execute({}).catch(() => null);
  const button = submitButton(page) || (page?.buttons || []).find(b => /verify|confirm|continue|submit|next/i.test(b.text));
  if (!button) return "I entered the code, but couldn't find the button to confirm it.";
  ctx.codeApproved = true;
  try { await tool("browser_click").execute({ selector: button.selector, description: "Submit the verification code" }); }
  finally { ctx.codeApproved = false; }
  return "";
};
// The submit's time, for later turns: a confirmation counts only if it came after.
const sentNow = (job, at, confirmation) => { if (job) msg.applyingTo = { ...job, submitted_at: at, confirmation }; };
async function settleSubmit() {
  const acts = msg.acts || [];
  const confirmed = acts.some(a => a.tool === "browser_click" && /site confirmed the application/.test(a.label || ""));
  const pending = acts.some(a => a.tool === "browser_click" && /clicked Submit; no confirmation/.test(a.label || ""));
  const refused = acts.find(a => a.tool === "browser_click" && /the site didn't accept it: /.test(a.label || ""));
  const codeAsked = acts.filter(a => a.tool === "browser_click").at(-1)?.label?.includes("asked for the code it emailed");
  if (codeAsked && !confirmed) {
    const job = { ...(msg.applyingTo || ctx.applyingTo || {}), submitted_at: new Date().toISOString() };
    const name = job.company || "The site";
    if (!settleSubmit.codeTried) {
      settleSubmit.codeTried = true;
      // The email can take a few seconds.
      let got = await codeFromMail(job);
      for (let i = 0; i < 3 && !got.code && !got.problem; i++) { await sleep(T.pageLoad ?? 4000); got = await codeFromMail(job); }
      if (got.code) {
        const problem = await enterCode(got.code);
        if (!problem) return settleSubmit();   // the click after the code: confirmed, refused, or still pending
        msg.text = `${name} accepted the form and emailed a verification code; I found it in Gmail, but ${problem.charAt(0).toLowerCase() + problem.slice(1)}`;
        return;
      }
      msg.applyingTo = { ...(msg.applyingTo || ctx.applyingTo || {}), step: "code" };
      await setStep(null, "submitted", { waiting: ["the code they emailed you"] });
      msg.text = `Almost done: ${name} accepted the form and emailed you a verification code to finish the application. Paste the code here and I'll enter it.${got.problem ? ` (I couldn't read it from Gmail myself: ${got.problem}.)` : ""}`;
      return;
    }
  }
  if (refused && !confirmed) {
    const job = msg.applyingTo || ctx.applyingTo || null;
    const why = refused.label.replace(/^.*the site didn't accept it: /, "");
    if (job) { msg.applyingTo ||= job; await setStep(job, "blocked", { reason: `the site didn't accept it: ${why}` }); }
    msg.text = `Not submitted: ${job?.company || "the site"} didn't accept the application. The reason it gave: ${why}.\n\n${withoutClaims(msg.text)}`.trim();
    return;
  }
  if (!confirmed && !pending) return;
  const job = msg.applyingTo || ctx.applyingTo || null;
  const found = await appFor(job);
  const name = job?.company ? `${job.company}${job.role ? ` “${job.role}”` : ""} application` : "application";
  const now = new Date().toISOString();
  if (confirmed) {
    sentNow(job, now, "page");
    if (found) await saveApp(found, { status: "applied", submitted_at: now, confirmation: "the site's confirmation page" });
    await setStep(job, "confirmed");
    // The model wrote its text before the confirmation: drop its own claims and
    // its "no confirmation yet" / "check your email" lines.
    const rest = withoutCheckYourself(withoutClaims(msg.text)).replace(/[^.!?\n]*\bno confirmation\b[^.!?\n]*[.!?]?/gi, "").trim();
    msg.text = `Submitted: the site confirmed it received your ${name}.${found ? " I've marked it applied." : ""}${rest ? `\n\n${rest}` : ""}`;
    return;
  }
  // No thank-you on the page: look for the company's email.
  const mail = await searchMail({ ...job, submitted_at: now });
  sentNow(job, now, mail.found ? "email" : "pending");
  await setStep(job, mail.found ? "confirmed" : "submitted");
  if (mail.found) {
    if (found) await saveApp(found, { status: "applied", submitted_at: now, confirmation: `email: ${mail.found.subject}` });
    msg.text = `Submitted: ${job?.company || "the company"} emailed a confirmation (“${mail.found.subject}”).${found ? " I've marked it applied." : ""}\n\n${withoutCheckYourself(withoutClaims(msg.text))}`.trim();
    return;
  }
  if (found) await saveApp(found, { submitted_at: now, confirmation: "pending" });
  msg.text = `I clicked Submit on your ${name}, but the page shows no confirmation${mail.checked ? " and nothing from them is in your Gmail yet. I'll check Gmail again when you next message me and in the morning check-in" + (found ? ", and mark it applied when the confirmation arrives." : ".") : `, and I couldn't check Gmail: ${gmailProblem(mail)}.`}\n\n${withoutClaims(msg.text)}`.trim();
}

// Applications sent earlier whose confirmation hasn't arrived: check Gmail
// now, quietly, and mention it only when one has come in.
async function checkWaiting() {
let confirmedNote = "";
try {
  const waiting = (goals || []).flatMap(g => (g.applications || []).filter(a => a.confirmation === "pending").map(a => ({ goal: g, app: a })));
  for (const w of waiting.slice(0, 3)) {
    const mail = await searchMail({ company: w.app.company, url: w.app.url, submitted_at: w.app.submitted_at });
    if (mail.found) {
      await saveApp(w, { status: "applied", confirmation: `email: ${mail.found.subject}` });
      confirmedNote += `Good news: ${w.app.company} emailed a confirmation for your application (“${mail.found.subject}”), so I've marked it applied.\n\n`;
    }
  }
  // The application this chat just sent, when it isn't on the tracker.
  const sent = ctx.applyingTo;
  if (sent?.confirmation === "pending" && sent.company && !waiting.some(w => String(w.app.company).toLowerCase() === sent.company.toLowerCase())) {
    const mail = await searchMail(sent);
    if (mail.found) {
      msg.applyingTo = { ...sent, confirmation: "email" };
      confirmedNote += `Good news: ${sent.company} emailed a confirmation for your application (“${mail.found.subject}”).\n\n`;
    }
  }
} catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
return confirmedNote;
}

// The job's posting, found in code: the company's board on Greenhouse, Lever
// or Ashby (best title match), else a web search result on a job site that
// names the company. Never left to the model, which tended to hand the
// problem back to the user ("please navigate to the right page").
const findPosting = async job => {
  const words = t => String(t || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
  const want = new Set(words(job.role));
  const fit = title => want.size ? words(title).filter(w => want.has(w)).length / want.size : 1;
  if (tool("jobs_search")) try {
    const out = await tool("jobs_search").execute({ boards: boardGuesses(job.company) });
    const best = (out?.jobs || []).map(j => [fit(j.title), j]).sort((a, b) => b[0] - a[0])[0];
    if (best && best[0] >= 0.6) return best[1].url;
  } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
  if (tool("web_search")) try {
    const found = String(await tool("web_search").execute({ query: `${job.company} ${job.role || ""} job application`.trim() }));
    for (const line of found.split("\n")) for (const [link] of line.matchAll(/https?:\/\/[^\s)]+/g))
      if (looksLikeJobPage({ url: link }) && mentions({ title: line, url: link }, job.company)) return link;
  } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
  return null;
};
// Open the lost job's posting and carry on; ask for the link only when it
// can't be found anywhere.
const openPosting = async () => {
  const job = s.lost;
  const link = job.url || await findPosting(job);
  if (!link) {
    s.reply = `I couldn't find the ${job.company}${job.role ? ` “${job.role}”` : ""} posting on ${job.company}'s job board or on the web, and no Chrome tab shows it. Paste its link and I'll open it and carry on.`;
    await setStep(job, "blocked", { reason: "couldn't find the posting" });
    return;
  }
  try { s.opened = await tool("browser_open").execute({ url: link }); }
  catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; s.reply = `I couldn't open the ${job.company} posting (${link}): ${forUser(e?.message || e)}`; return; }
  s.lost = null;
  await sleep(T.pageLoad ?? 2500);
  // Remember the link so next time Muse goes straight to it.
  // (Only the link changes: the job keeps its status and notes.)
  if (!job.url && job.goal_id) {
    const { goal_id, ...app } = job;
    await ctx.repo.updateGoal(goal_id, { application: { ...app, url: link } }).catch(() => {});
  }
};

// The user asked to apply, asks about an application, or answers for one.
async function start() {
// 3. Apply through a website: open the posting, then read the page and form.
const url = resume ? null : intents.applicationToOpen(text);
// "Is my application complete?": answered from Gmail, in code. The model
// answered without looking ("Gmail isn't connected") while it was.
const checkAgain = /^\s*(?:please\s+|can you\s+|ok(?:ay)?,?\s+)?(?:check|look|try)(?: it| that)? (?:again|once more)\b|^\s*(?:re-?check|any (?:update|news|word)s?)\b/i.test(text) && !!ctx.applyingTo?.company
  // "I just connected Gmail, please try again", after a check that couldn't run.
  || /\b(?:re-?)?connect(?:ed)?\b/i.test(text) && /\b(?:again|agin|retry|check|now)\b/i.test(text) && !!ctx.applyingTo?.company && [...chatBefore].reverse().filter(m => m.role === "assistant").slice(0, 3).some(m => /I can't check/.test(m.text || ""))
  || DOUBLE_CHECK.test(text) && !!ctx.applyingTo?.company && APPLICATION_TALK.test(`${intents.lastAssistantText} ${text}`)
  || DOUBTS_MAIL.test(text) && !!ctx.applyingTo?.company && SAID_ABOUT_MAIL.test(intents.lastAssistantText) && APPLICATION_TALK.test(intents.lastAssistantText);
// "I have submitted successfully, please check": their word marks it
// applied (in code, not left to the model), then Gmail is checked for
// the confirmation with the company's own query.
if (s.reply == null && !resume && saysApplied(text)) {
  const done = intents.trackedJob(text, goals) || (ctx.applyingTo?.company ? { ...ctx.applyingTo } : null);
  // "I just submitted to Samsara, not Tekmetric", right after Muse sent
  // Tekmetric's: own it, and don't mark either on a misunderstanding.
  const sent = ctx.applyingTo?.submitted_at ? ctx.applyingTo : null;
  if (sent?.company && done?.company && lower(sent.company) !== lower(done.company) && rejected(text, [sent.company]).length) {
    msg.applyingTo = { company: done.company, role: done.role || "", url: done.url || "", goal_id: done.goal_id };
    s.reply = `You're right, and I'm sorry: the application I sent was ${sent.company}${sent.role ? ` “${sent.role}”` : ""}, not ${done.company}. It can't be unsent from here. I haven't submitted anything to ${done.company}. Say “apply to ${done.company}” and I'll open it and fill it in. (If you sent ${done.company}'s yourself, say “I applied to ${done.company}”.)`;
  } else if (done?.company) {
    const found = await appFor(done);
    const status = await applicationStatus(done, { said: true });
    if (/^Not finished yet/.test(status)) s.reply = status;
    else {
      const after = await appFor(done);
      if (after && after.app.status !== "applied" && !["interview", "offer", "rejected"].includes(after.app.status)) await saveApp(after, { status: "applied", note: "You said you submitted it." });
      const name = `${done.company}${done.role ? ` “${done.role}”` : ""}`;
      s.reply = /^Yes:/.test(status) ? status : `Got it: your ${name} application is marked applied${found ? "" : " (it wasn't on your tracker)"}. ${status.replace(/^Not confirmed: /, "No confirmation email yet: ")}`;
    }
  }
}
if (s.reply == null && !resume && (asksApplicationStatus(text) || checkAgain)) {
  const asked = intents.trackedJob(text, goals) || (ctx.applyingTo?.company ? { ...ctx.applyingTo } : null);
  if (asked?.company) s.reply = await applicationStatus(asked);
}
// The site is waiting for the code it emailed, and the user pasted it (or
// says to use the one Muse found).
const waitingCode = ctx.applyingTo?.step === "code" ? (codeIn(text) || (/\b(?:enter|use|type|finish|go ahead|do it|yes)\b/i.test(text) ? ctx.applyingTo.code || "" : "")) : "";
if (waitingCode && s.reply == null && tool("browser_focus")) {
  msg.applyingTo = { ...ctx.applyingTo, step: "" };
  await tool("browser_focus").execute({ url: ctx.applyingTo.url || "", company: ctx.applyingTo.company || "" }).catch(() => {});
  settleSubmit.codeTried = true;
  const problem = await enterCode(waitingCode);
  if (problem) s.reply = problem;
  else { await settleSubmit(); s.reply = msg.text; }
}
// Asked to apply to a job Muse is tracking: work in that job's tab (or open
// it), never whatever tab the user happened to use last.
// "Submit another application": code picks the next tracked job and
// proposes it (Dec 15: the model asked for the company and link though
// find_jobs had ranked several).
const another = s.reply == null && !url && !resume && ANOTHER_JOB.test(text) && !isEmailRequest(text);
if (another) {
  const list = nextJobs(goals, [ctx.applyingTo, proposedIn(intents.lastAssistantText)]);
  // Not msg.applyingTo: until the user says yes, the conversation is still
  // on the current application (Toast waiting for its emailed code).
  s.reply = proposeNext(list);
}
intents.setTailoredJobs(await ctx.docs());
// A company Muse has no posting for: ask, and never carry on with the
// application it was on (Dec 23: asked for Samsara, sent Tekmetric's).
const stranger = s.reply == null && !resume && ctx.applyingTo?.company && intents.asksApply(text) && !isEmailRequest(text) ? unknownCompany(text, intents.companies()) : "";
if (stranger) s.reply = `I don't have a posting for “${stranger}”, so I haven't opened or submitted anything. Paste its link${intents.companies().length ? `, or tell me if you mean one of these: ${intents.companies().slice(0, 6).join(", ")}` : ""}.`;
// A link Muse opened (from its last message) is still a tracked job: its
// tailored résumé, its tracker entry (Dec 15: Conviva's link went
// straight to the page and got Toast's résumé).
const tracked = !another && !resume && intents.wantsToApply(text) ? intents.trackedJob(text, goals) : null;
const byUrl = url ? jobAt(url) || intents.jobInChat("", url) : null;
const job = url ? (byUrl || (tracked && (sameUrl(tracked.url, url) || !tracked.url) ? tracked : null)) : tracked;
// "Not interested", and now the user asks to apply: it's back on.
if (job?.status === "skipped") {
  job.status = "saved";
  const found = await appFor(job);
  if (found) await saveApp(found, { status: "saved" });
}
// lost: the job Muse must find itself (no tab shows it, or the tab is another job)
// Already sent (applied, interview, offer, rejected): say so rather than
// working in some tab to send it again.
// (Not when the user is retrying the application this conversation was on.)
if (job && s.reply == null && !job.viaConversation && !["saved", "drafted"].includes(job.status)) {
  s.reply = `Your ${job.company}${job.role ? ` “${job.role}”` : ""} application is already marked ${job.status}${job.status === "applied" ? ": the submit went through" : ""}. Look for the site's confirmation email to be sure. If it didn't go through, open the application and tell me “reapply to ${job.company}”.`;
}
// Remember which application this conversation is on, for "try again".
if (job) msg.applyingTo = { company: job.company, role: job.role || "", url: job.url || "", goal_id: job.goal_id };
// First the posting and the résumé, then Chrome.
if (s.reply == null && !resume && (job || url) && intents.wantsToApply(text)) s.reply = await prepare(job, url || job?.url) || null;
if (url && s.reply == null) {
  try { s.opened = await tool("browser_open").execute({ url }); }
  catch (e) {
    if (stop(e)) throw e;
    s.reply = `I couldn’t open the application page: ${e?.message || e}`;
    if (job) await setStep(job, "blocked", { reason: "couldn't open the page in Chrome" });
  }
  // A freshly opened tab needs a moment to load before we read its form.
  if (s.opened) await sleep(T.pageLoad ?? 2500);
}
if (job && s.reply == null) {
  let focus = null;
  try { focus = await tool("browser_focus").execute({ url: job.url || undefined, company: job.company }); }
  catch (e) {
    if (e?.code === "cancelled" || e?.code === "parked") throw e;
    // An extension before 0.4.0 can't focus: open the posting instead.
    if (/Unsupported browser action/i.test(e?.message || "") && job.url) { try { focus = await tool("browser_open").execute({ url: job.url }); } catch (_) {} }
    // Any other failure (no tab names it, no link, an older extension):
    // never fall back to whatever tab the user used last.
    if (!focus) s.lost = job;
  }
  if (focus?.opened) { s.opened = focus; await sleep(T.pageLoad ?? 2500); }
}
// No tab shows the job: find its posting in code and open it.
if (s.lost && s.reply == null) await openPosting();
// No job known: ask the extension for the most recent job-site tab, rather
// than reading whatever tab the user looked at last.
if (!job && !url && !s.opened && s.reply == null && !resume && intents.wantsToApply(text) && tool("browser_focus")) {
  try { await tool("browser_focus").execute({ any_job_tab: true }); } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
}
for (let pass = 0; pass < 2 && s.reply == null && !resume && !s.lost && (s.opened || intents.wantsToApply(text)); pass++) {
  try {
    s.application = { page: await tool("browser_snapshot").execute({}) };
    // The tab isn't a job posting or application (X's home page, a news
    // site…): touch nothing and say which page it was.
    // A job page, but not this company's (another posting on LinkedIn):
    // Muse finds the right posting itself instead of asking the user.
    if (job && looksLikeJobPage(s.application.page) && !mentions(s.application.page, job.company)) { s.lost = job; s.application = null; throw Object.assign(new Error("other job"), { code: "not_job_page" }); }
    // No tracked job to check against: the tab must be a job site by its
    // address (a chat about job applications has all the job words).
    if (!looksLikeJobPage(s.application.page, { byAddress: !job && !url && !s.opened })) {
      const which = job ? `the ${job.company} job` : "the job";
      s.reply = `The Chrome tab I'd work in is ${pageName(s.application.page)}, which isn't a job application, so I didn't read or fill anything there. Open ${which}'s application in Chrome${job ? "" : " or paste its link here"}, then ask me again.`;
      s.application = null;
      throw Object.assign(new Error("not a job page"), { code: "not_job_page" });
    }
    await fillOpenForm(s.application, job, { tailor: intents.wantsToApply(text) });
    if (s.application.blocked) { s.reply = s.application.blocked; s.application = null; break; }
    // Opened only to look at: the model answers. Otherwise code finishes it.
    if (intents.wantsToApply(text)) s.reply = await finish(s.application);
  } catch (e) {
    if (e?.code === "cancelled" || e?.code === "parked") throw e;
    if (e?.code === "not_job_page") { /* reply already says which page */ } else
    { if (msg.applyingTo) await setStep(null, "blocked", { reason: forUser(e?.message || e) });
    s.reply = s.application?.form ? `I couldn’t finish the application in Chrome: ${forUser(e?.message || e)}` : `I can’t access an application page yet: ${forUser(e?.message || e)} Open the job application in Chrome, enable the Mini Muse Browser Bridge, then ask me to continue. I won’t use Gmail as a substitute unless you explicitly ask to send an email.`; }
  }
  // The tab was another company's job: open the real posting and read again.
  if (s.lost && s.reply == null && pass === 0) { await openPosting(); continue; }
  break;
}
}

return { s, start, settleSubmit, checkWaiting, addFillTool, noteForm };
}
