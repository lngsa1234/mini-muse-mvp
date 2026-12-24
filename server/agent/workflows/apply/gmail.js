/*
 * What Gmail says about an application: a confirmation, or a code the site
 * is waiting for.
 */

import { confirmationQuery, findConfirmation, findCodeEmail, codeQuery } from "./confirm.js";
import { codeIn } from "../../intent/replies.js";

export function addGmail(turn) {
  const { ctx, msg, tool, goals, appFor, saveApp } = turn;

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
    const onTracker = sent?.confirmation === "pending" ? await appFor(sent) : null;
    if (sent?.confirmation === "pending" && sent.company && !/^email:/.test(onTracker?.app.confirmation || "") && !waiting.some(w => String(w.app.company).toLowerCase() === sent.company.toLowerCase())) {
      const mail = await searchMail(sent);
      if (mail.found) {
        msg.applyingTo = { ...sent, confirmation: "email" };
        confirmedNote += `Good news: ${sent.company} emailed a confirmation for your application (“${mail.found.subject}”).\n\n`;
      }
    }
  } catch (e) { if (e?.code === "cancelled" || e?.code === "parked") throw e; }
  return confirmedNote;
  }

  Object.assign(turn, { searchMail, gmailProblem, codeFromMail, when, applicationStatus, checkWaiting });
}
