/*
 * Applying to a job, one step after another, each step saved:
 *
 *   picked → checked (the posting is still open) → tailored → form_open
 *     → needs_answers / ready → submitted → confirmed      (or blocked + why)
 *
 *   prepare.js  posting open? résumé tailored?      open.js     get to the form
 *   fill.js     facts, drafts, estimates            submit.js   Submit card, result
 *   gmail.js    confirmation, emailed codes         tracker.js  saves each step
 *
 * What the user wants and which job is decided before this runs
 * (intent/route.js); nothing here picks another one.
 */

import { looksLikeJobPage, pageName } from "../../../../public/js/agent/jobpage.js";
import { mentions, savedForm } from "../../intent/target.js";
import { LOG_ID } from "../../../platform/data/job-log.js";
import { USE_ORIGINAL } from "../../intent/request.js";
import { nextJobs, proposeNext } from "../find-jobs/shortlist.js";
import { proposedIn } from "../../intent/replies.js";
import { forUser } from "./form.js";
import { addTracker } from "./tracker.js";
import { addFill } from "./fill.js";
import { addSubmit } from "./submit.js";
import { addGmail } from "./gmail.js";
import { addFillApplication } from "./fill-tool.js";
import { addPrepare } from "./prepare.js";
import { addOpen } from "./open.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// One turn's apply flow. `s` is what the turn reads back: the reply (when code
// answered), the application page and form, and whether a posting was opened.
export function makeApply(deps) {
  const { ctx, text } = deps;
  const prev = ctx.applyingTo;
  const s = { reply: null, application: null, opened: null, lost: null };
  // Muse asked whether to use the original résumé, and the user said yes.
  s.original = !!prev?.progress?.original || (/tailor/.test(prev?.progress?.reason || "") && USE_ORIGINAL.test(text));
  const turn = { ...deps, s, prev, sleep, stop: e => e?.code === "cancelled" || e?.code === "parked", lower: v => String(v || "").toLowerCase() };
  // Each adds its functions to `turn`, for the ones after it.
  for (const add of [addTracker, addPrepare, addOpen, addFill, addGmail, addSubmit, addFillApplication]) add(turn);
  return { s, start: intent => start(turn, intent), settleSubmit: turn.settleSubmit, checkWaiting: turn.checkWaiting, addFillTool: turn.addFillTool, noteForm: turn.noteForm };
}

// intent: decide()'s result. Leaves s.reply null when the model should answer.
async function start(turn, intent) {
  const { ctx, msg, tool, goals, intents, s, appFor, saveApp, applicationStatus, enterCode, settleSubmit } = turn;
  const { request, target, unknown, companies } = intent;
  if (intent.route === "ask") {
    s.reply = `I don't have a posting for “${unknown}”, so I haven't opened or submitted anything. Paste its link${companies.length ? `, or tell me if you mean one of these: ${companies.slice(0, 6).join(", ")}` : ""}.`;
  } else if (request === "sent_wrong_company") {
    // Own it, and don't mark either on a misunderstanding.
    const { sent } = intent;
    msg.applyingTo = { company: target.company, role: target.role || "", url: target.url || "", goal_id: target.goal_id };
    s.reply = `You're right, and I'm sorry: the application I sent was ${sent.company}${sent.role ? ` “${sent.role}”` : ""}, not ${target.company}. It can't be unsent from here. I haven't submitted anything to ${target.company}. Say “apply to ${target.company}” and I'll open it and fill it in. (If you sent ${target.company}'s yourself, say “I applied to ${target.company}”.)`;
  } else if (request === "said_applied") {
    // Their word marks it applied (in code, not left to the model), then Gmail
    // is checked for the confirmation with the company's own query.
    const found = await appFor(target);
    const status = await applicationStatus(target, { said: true });
    if (/^Not finished yet/.test(status)) { s.reply = status; return; }
    const after = await appFor(target);
    if (after && after.app.status !== "applied" && !["interview", "offer", "rejected"].includes(after.app.status)) await saveApp(after, { status: "applied", note: "You said you submitted it." });
    // Not tracked yet: it is now, so it isn't recommended again.
    if (!after) { await ctx.repo.updateGoal(LOG_ID, { application: { company: target.company, role: target.role || "(role not given)", url: target.url || "", status: "applied", note: "You said you submitted it." } }).catch(() => {}); ctx.changed("plans"); }
    const name = `${target.company}${target.role ? ` “${target.role}”` : ""}`;
    s.reply = /^Yes:/.test(status) ? status : `Got it: your ${name} application is marked applied${found ? "" : " (I've added it to your tracker)"}. ${status.replace(/^Not confirmed: /, "No confirmation email yet: ")}`;
  } else if (request === "status") {
    // Answered from Gmail, in code. The model answered without looking
    // ("Gmail isn't connected") while it was.
    s.reply = await applicationStatus(target);
  } else if (request === "enter_code") {
    if (!tool("browser_focus")) return;
    msg.applyingTo = { ...target, step: "" };
    await tool("browser_focus").execute({ url: target.url || "", company: target.company || "" }).catch(() => {});
    settleSubmit.codeTried = true;
    const problem = await enterCode(intent.code);
    if (problem) s.reply = problem;
    else { await settleSubmit(); s.reply = msg.text; }
  } else if (request === "another_job") {
    // Not msg.applyingTo: until the user says yes, the conversation is still
    // on the current application (Toast waiting for its emailed code).
    s.reply = proposeNext(nextJobs(goals, [ctx.applyingTo, proposedIn(intents.lastAssistantText)]));
  } else if (request === "apply" || request === "open_posting") await applyTo(turn, intent);
}

// Work in that job's tab (or open it), never whatever tab the user happened to
// use last.
async function applyTo(turn, { target: job, url, wants }) {
  const { msg, tool, s, T, prev, text, stop, sleep, appFor, saveApp, setStep, prepare, openPosting, fillOpenForm, finish } = turn;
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
  // Back to the form this chat already opened, not to its posting.
  const form = savedForm(job, prev, text), openUrl = url && form ? form : url;
  // First the posting and the résumé, then Chrome.
  if (s.reply == null && (job || url) && wants) s.reply = await prepare(job, url || job?.url) || null;
  if (openUrl && s.reply == null) {
    try { s.opened = await tool("browser_open").execute({ url: openUrl }); }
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
    try { focus = await tool("browser_focus").execute({ url: form || job.url || undefined, company: job.company }); }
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
  if (!job && !url && !s.opened && s.reply == null && wants && tool("browser_focus")) {
    try { await tool("browser_focus").execute({ any_job_tab: true }); } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
  }
  for (let pass = 0; pass < 2 && s.reply == null && !s.lost && (s.opened || wants); pass++) {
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
      await fillOpenForm(s.application, job, { tailor: wants });
      if (s.application.blocked) { s.reply = s.application.blocked; s.application = null; break; }
      // Opened only to look at: the model answers. Otherwise code finishes it.
      if (wants) s.reply = await finish(s.application);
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
