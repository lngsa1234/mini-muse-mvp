/*
 * Applying to a job: open the posting, fill the form, submit, confirm.
 */
import { saysApplied } from "./tools/goals.js";
import { ANOTHER_JOB, nextJobs, proposeNext, proposedIn } from "./shortlist.js";
import { startChildSpan } from "../trace-node.js";
import { capContent } from "../trace-core.js";
import { isEmailRequest, asksApplicationStatus } from "../../public/js/agent/intent.js";
import { requiredQuestions, checkboxGroup, groupAnswers, draftPrompt, isPlaceholder as placeholder, applicantFacts, answerFor, unanswered } from "./applicant.js";
import { findConfirmation, confirmationQuery, withoutClaims, withoutCheckYourself, codeField, codeIn, findCodeEmail, codeQuery } from "./confirm.js";
import { isJobGoal } from "./plan.js";
import { looksLikeJobPage, pageName, jobFromPage } from "../../public/js/agent/jobpage.js";
import { forUser, filledEnough, openQuestions, requiredEmpty, stillEmpty, missingQuestions, resumeTexts, DOUBLE_CHECK, DOUBTS_MAIL, SAID_ABOUT_MAIL, APPLICATION_TALK, boardGuesses, mentions, resumeUpload, pickResume, submitButton, sameUrl, saidWithAnswers } from "./application-form.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// One turn's apply flow. `s` is what the turn reads back: the reply (when code
// answered), the application page and form, and whether a posting was opened.
export function makeApply({ ctx, msg, tool, goals, intents, chatBefore, text, signal, T, act, audit, show, resume }) {
const s = { reply: null, application: null, opened: null, lost: null };
// Fill the open application form from what Muse knows, in code: attach the
// résumé, then name, email, phone, location, work authorization… from the
// résumé, saved application answers and what the user said. The model only
// handles what's left (open questions, and asking the user the rest).
// Used by step 3 and by the fill_application tool, so an application is
// filled the same way however it was asked for (Dec 21: "Please apply the
// first 1" matched no rule, and the model listed every field back with
// "[Your First Name]" placeholders).
async function fillOpenForm(app, job) {
  try { app.form = await tool("browser_fields").execute({}); } catch (e) { app.formError = e?.message || String(e); }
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
      const goal = goals.find(g => g.id === job?.goal_id) || goals.find(g => isJobGoal(g.goal));
      if (goal && !(goal.applications || []).some(x => String(x.company).toLowerCase() === cv.company.toLowerCase())) {
        await ctx.repo.updateGoal(goal.id, { application: { company: cv.company, role: cv.role || "", status: "drafted", url: pageUrl, note: "Added when Muse started this application." } }).catch(() => {});
        msg.applyingTo.goal_id = goal.id;
      }
    }
  }
  // The résumé upload is Muse's job, not the user's: attach the tailored
  // résumé now (it sends nothing) instead of leaving it to the model,
  // which asked the user to click "Upload Resume".
  const upload = resumeUpload(app.form);
  const cvForUpload = upload && tool("browser_attach_resume") ? pickResume(await ctx.docs(), job) : null;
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
  const facts = applicantFacts({ resumes: resumeTexts(await ctx.docs()), memory: ctx.data?.memory || [], said: saidWithAnswers(chatBefore, text) });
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
    }
  }
  // The whole résumé, header included (name, email, phone, city): search
  // snippets can leave the header out, and then Muse asked the user for them.
  try {
    const cv = pickResume(await ctx.docs(), job);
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
  return app;
}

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
        if (url) { await tool("browser_open").execute({ url }); await sleep(T.pageLoad ?? 2500); }
        const app = { page: await tool("browser_snapshot").execute({}) };
        if (!looksLikeJobPage(app.page)) { const r = `The Chrome tab is ${pageName(app.page)}, which isn't a job application, so nothing was filled. Open the posting (pass its url) and call fill_application again.`; span?.set({ "tool.output": r }).end("ok"); return r; }
        await fillOpenForm(app, msg.applyingTo?.company ? msg.applyingTo : null);
        if (!s.application) s.application = app; else Object.assign(s.application, app);
        const filled = (app.autofill?.filled || []).length;
        act("fill_application", `filled ${filled} field${filled === 1 ? "" : "s"} from your résumé and saved answers${app.attached ? ", attached your résumé" : ""}`);
        const out = { page: { title: app.page?.title, url: app.page?.url }, filled_from_facts: filled, attached_resume: app.attached || null,
          buttons: app.page?.buttons, drafted: app.drafted || [], still_empty: requiredEmpty(app.form), form: app.form, resume: app.resume,
          next: (app.form?.fields || []).length ? `${app.drafted?.length ? `You drafted and filled these answers from the résumé and the posting: quote each one to the user as your draft, so they can edit it in Chrome: ${app.drafted.map(d => `“${d.q}” → “${d.a}”`).join("; ")}. ` : ""}${stillEmpty(app.form)}${openQuestions(app.form).length ? ` Open questions you can draft yourself from the résumé and the posting (2-4 sentences each, first person, only what the résumé supports): ${openQuestions(app.form).map(q => `“${q}”`).join(", ")}. Fill your drafts with browser_fill and tell the user you drafted them so they can edit; don't ask them these.` : ""} Don't submit; summarise what was filled and ask the user to review the form in Chrome.` : "No application fields on this page: if it's a posting with an Apply button (see buttons), click it with browser_click (it opens the form and needs no approval), then call fill_application again. Don't submit." };
        span?.set({ "tool.output": capContent(out) }).end("ok");
        await audit("fill_application", { url }, out);
        return out;
      } catch (e) { span?.set({ "tool.output": capContent(e?.message || String(e)) }).fail(e); throw e; }
    }
  });
}

}
// The tracked application a submit or a pending confirmation belongs to.
const appFor = async job => {
  if (!job?.company) return null;
  const goals = await ctx.goals();
  for (const g of goals) for (const a of g.applications || []) if (String(a.company).toLowerCase() === String(job.company).toLowerCase()) return { goal: g, app: a };
  return null;
};
const saveApp = (found, patch) => ctx.repo.updateGoal(found.goal.id, { application: { ...found.app, ...patch } }).catch(() => {});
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
async function applicationStatus(job) {
  if (!tool("mail_search")) return `I can't check: ${gmailProblem(null)}. Connect Gmail in Settings and I'll look for ${job.company}'s confirmation; or, if you know it went through, click the job's status on the Goals page.`;
  let mails;
  try { mails = await tool("mail_search").execute({ query: confirmationQuery(job) }); }
  catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; ctx.gmailFailed = true; return `I can't check Gmail right now: ${gmailProblem({ error: e?.message || String(e) })}.`; }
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
      msg.text = `Almost done: ${name} accepted the form and emailed you a verification code to finish the application. Paste the code here and I'll enter it.${got.problem ? ` (I couldn't read it from Gmail myself: ${got.problem}.)` : ""}`;
      return;
    }
  }
  if (refused && !confirmed) {
    const job = msg.applyingTo || ctx.applyingTo || null;
    const why = refused.label.replace(/^.*the site didn't accept it: /, "");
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
    // The model wrote its text before the confirmation: drop its own claims and
    // its "no confirmation yet" / "check your email" lines.
    const rest = withoutCheckYourself(withoutClaims(msg.text)).replace(/[^.!?\n]*\bno confirmation\b[^.!?\n]*[.!?]?/gi, "").trim();
    msg.text = `Submitted: the site confirmed it received your ${name}.${found ? " I've marked it applied." : ""}${rest ? `\n\n${rest}` : ""}`;
    return;
  }
  // No thank-you on the page: look for the company's email.
  const mail = await searchMail({ ...job, submitted_at: now });
  sentNow(job, now, mail.found ? "email" : "pending");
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
if (url) {
  try { s.opened = await tool("browser_open").execute({ url }); }
  catch (e) { s.reply = `I couldn’t open the application page: ${e?.message || e}`; }
  // A freshly opened tab needs a moment to load before we read its form.
  if (s.opened) await sleep(T.pageLoad ?? 2500);
}
// "Is my application complete?": answered from Gmail, in code. The model
// answered without looking ("Gmail isn't connected") while it was.
const checkAgain = /^\s*(?:please\s+|can you\s+|ok(?:ay)?,?\s+)?(?:check|look|try)(?: it| that)? (?:again|once more)\b|^\s*(?:re-?check|any (?:update|news|word)s?)\b/i.test(text) && !!ctx.applyingTo?.company
  || DOUBLE_CHECK.test(text) && !!ctx.applyingTo?.company && APPLICATION_TALK.test(`${intents.lastAssistantText} ${text}`)
  || DOUBTS_MAIL.test(text) && !!ctx.applyingTo?.company && SAID_ABOUT_MAIL.test(intents.lastAssistantText) && APPLICATION_TALK.test(intents.lastAssistantText);
// "I have submitted successfully, please check": their word marks it
// applied (in code, not left to the model), then Gmail is checked for
// the confirmation with the company's own query.
if (s.reply == null && !resume && saysApplied(text)) {
  const done = intents.trackedJob(text, goals) || (ctx.applyingTo?.company ? { ...ctx.applyingTo } : null);
  if (done?.company) {
    const found = await appFor(done);
    const status = await applicationStatus(done);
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
if (intents.wantsToApply(text)) intents.setTailoredJobs(await ctx.docs());
// A link Muse opened (from its last message) is still a tracked job: its
// tailored résumé, its tracker entry (Dec 15: Conviva's link went
// straight to the page and got Toast's résumé).
const tracked = !another && !resume && intents.wantsToApply(text) ? intents.trackedJob(text, goals) : null;
const byUrl = url ? goals.flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id }))).find(a => sameUrl(a.url, url)) : null;
const job = url ? (byUrl || (tracked && (sameUrl(tracked.url, url) || !tracked.url) ? tracked : null)) : tracked;
// lost: the job Muse must find itself (no tab shows it, or the tab is another job)
// Already sent (applied, interview, offer, rejected): say so rather than
// working in some tab to send it again.
// (Not when the user is retrying the application this conversation was on.)
if (job && s.reply == null && !job.viaConversation && !["saved", "drafted"].includes(job.status)) {
  s.reply = `Your ${job.company}${job.role ? ` “${job.role}”` : ""} application is already marked ${job.status}${job.status === "applied" ? ": the submit went through" : ""}. Look for the site's confirmation email to be sure. If it didn't go through, open the application and tell me “reapply to ${job.company}”.`;
}
// Remember which application this conversation is on, for "try again".
if (job) msg.applyingTo = { company: job.company, role: job.role || "", url: job.url || "", goal_id: job.goal_id };
// A saved job has no tailored résumé yet: write it now (the user picked
// this job), so the upload is the tailored one.
if (job && s.reply == null && job.status === "saved" && job.url && tool("tailor_resume")) {
  const k = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const has = (await ctx.docs()).some(d => /^R[ée]sum[ée]\s*[—–]/.test(d.title || "") && k(d.title).includes(k(job.company)));
  if (!has) {
    msg.text = `Tailoring your résumé for ${job.company}…`; show();
    try { await tool("tailor_resume").execute({ company: job.company, role: job.role || "", url: job.url, goal_id: job.goal_id }); }
    catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
    msg.text = "";
  }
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
    await fillOpenForm(s.application, job);
    // "Go" / "submit it" on a form that's already filled: straight to the
    // final card (live summary + Submit now), no model step in between.
    const button = intents.wantsToSubmit(text) && filledEnough(s.application.form) ? submitButton(s.application.page) : null;
    // Asked to submit with only a "pick any that apply" question open: ask
    // it, before any click. Anything else still empty goes to the model,
    // which can answer from the résumé.
    const open = button ? requiredQuestions(s.application.form) : [];
    if (button && open.length && open.every(q => q.group)) s.reply = "Almost ready to submit. " + missingQuestions("", open.map(q => q.label));
    else if (button && !open.length) {
      msg.text = "Here's the final preview. Press Submit now on the card when it looks right."; show();
      const out = await tool("browser_click").execute({ selector: button.selector, description: `Submit the application (${button.text})` });
      // Approved or not, settleSubmit() (end of turn) says what happened and
      // sets the job's status only on a confirmation.
      s.reply = typeof out === "string" ? "OK, I didn't submit it. The form is still filled in your Chrome tab." : "";
    }
  } catch (e) {
    if (e?.code === "cancelled" || e?.code === "parked") throw e;
    if (e?.code === "not_job_page") { /* reply already says which page */ } else
    s.reply = s.application?.form ? `I couldn’t finish the application in Chrome: ${forUser(e?.message || e)}` : `I can’t access an application page yet: ${forUser(e?.message || e)} Open the job application in Chrome, enable the Mini Muse Browser Bridge, then ask me to continue. I won’t use Gmail as a substitute unless you explicitly ask to send an email.`;
  }
  // The tab was another company's job: open the real posting and read again.
  if (s.lost && s.reply == null && pass === 0) { await openPosting(); continue; }
  break;
}
}

return { s, start, settleSubmit, checkWaiting, addFillTool };
}
