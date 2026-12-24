/*
 * After the form is filled: the questions left or the Submit card, then
 * whether the site took it.
 */

import { requiredQuestions, unanswered } from "../../context/applicant.js";
import { codeField } from "./confirm.js";
import { filledEnough, isApplicationForm, missingQuestions, submitButton } from "./form.js";
import { withoutClaims, withoutCheckYourself } from "../../guardrails/claims.js";

export function addSubmit(turn) {
  const { ctx, msg, tool, text, T, show, sleep, appFor, saveApp, setStep, estimated, searchMail, gmailProblem, codeFromMail } = turn;

  // What the user hears once the form is filled, written by code: what Muse
  // estimated or drafted, then the questions only they can answer, or the Submit
  // card. null: not something code can finish (a next page, a sign-in,
  // no form yet), so the model takes it from here.
  async function finish(app) {
    const form = app.form, clean = l => String(l || "").replace(/[\s*:]+$/, "");
    if (!(isApplicationForm(form) || filledEnough(form)) || form.page?.password_fields > 0) return null;
    // Answers Muse has but couldn't put in. Only required ones hold up the submit.
    const by = x => form.fields.find(f => f.selector === x.selector), left = (app.stuck || []).filter(x => by(x) && unanswered(by(x)));
    const stuck = left.filter(x => by(x).required);
    const need = requiredQuestions(form).filter(q => !stuck.some(x => x.selector === q.selector));
    const button = submitButton(app.page);
    if (!need.length && !stuck.length && !button) return null;
    const at = msg.applyingTo || {}, name = at.company ? `${at.company} application` : "application";
    const guesses = estimated(), drafts = app.drafted || [];
    const parts = [`I filled in the ${name}${app.attached ? ` and attached “${app.attached}”` : ""}.`];
    if (guesses.length) parts.push(`**My estimates, please check:**\n${guesses.map(e => `- ${clean(e.label)}: **${e.value}**${e.why ? ` (${e.why})` : ""}`).join("\n")}`);
    if (app.fromResume?.length) parts.push(`**From your résumé:**\n${app.fromResume.map(e => `- ${clean(e.label)}: ${e.value}`).join("\n")}`);
    if (drafts.length) parts.push(`**Drafted for you:**\n${drafts.map(d => `- “${clean(d.q)}” → “${d.a}”`).join("\n")}`);
    if (left.length) parts.push(`**I couldn't fill these in, so please set them in Chrome:**\n${left.map(x => `- ${clean(x.label)}: ${x.value}${by(x).required ? "" : " (optional)"}`).join("\n")}`);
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
    msg.text = `I clicked Submit on your ${name}, but the page shows no confirmation${mail.checked ? " and nothing from them is in your Gmail yet. I'll keep checking Gmail over the next hour while Mini Muse is open, and whenever you come back" + (found ? ", and mark it applied when the confirmation arrives." : ".") : `, and I couldn't check Gmail: ${gmailProblem(mail)}.`}\n\n${withoutClaims(msg.text)}`.trim();
  }

  Object.assign(turn, { finish, enterCode, sentNow, settleSubmit });
}
