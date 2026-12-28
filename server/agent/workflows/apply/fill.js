/*
 * Filling the form, in code: the résumé, known facts, drafted answers, then
 * marked estimates for what's left. Nothing is sent.
 */

import { NEVER_GUESS } from "../../guardrails/never-guess.js";
import { typeAndPick, isFollowUp, requiredQuestions, checkboxGroup, unanswered, isPlaceholder as placeholder, groupAnswers } from "../../forms/fields.js";
import { applicantFacts, answerFor } from "../../applicant/facts.js";
import { ANSWER_PREFIX } from "../../memory/saved-answers.js";
import { isJobGoal } from "../plan-goal/plan.js";
import { LOG_ID } from "../../../platform/data/job-log.js";
import { jobFromPage } from "../../../../public/js/agent/jobpage.js";
import { isApplicationForm, openQuestions, resumeUpload, unreadableForm } from "./form.js";
import { SALARY, postedRange, askWithin, salaryValue, salaryReason, suggestPrompt, notApplicable, acceptAnswers, draftPrompt } from "./estimates.js";
import { resumeTexts } from "../../applicant/resume.js";
import { saidWithAnswers } from "../../intent/replies.js";

export function addFill(turn) {
  const { ctx, msg, tool, goals, intents, chatBefore, text, signal, s, prev, stop, lower, setStep, noteForm, answering, ensureTailored, resumeFor, openTheForm } = turn;

  // Muse's estimates on this application, also from earlier messages, so the
  // Submit card can mark them.
  const estimated = () => msg.applyingTo?.estimates || (prev?.estimates && (!msg.applyingTo || lower(prev.company) === lower(msg.applyingTo.company)) ? prev.estimates : []);
  ctx.estimates = estimated;
  ctx.applyingNow = () => msg.applyingTo;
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
    // The page shows a form, but Muse can't read it: say so and stop. The model,
    // left with one photo field, guessed ("attach your résumé as your profile image").
    if (unreadableForm(app.page, app.form)) {
      const name = msg.applyingTo.company ? `${msg.applyingTo.company} application` : "application", seen = (app.form?.fields || []).map(f => f.label).filter(Boolean);
      await setStep(job, "blocked", { reason: "Muse can't read this form" });
      app.blocked = `The ${name} is open in Chrome, but I can't read its form${seen.length ? `: the only field I can see is “${seen.join("”, “")}”` : ""}. I haven't filled in or attached anything.\n\nReload the Mini Muse Browser Bridge at chrome://extensions (version 0.9.4 or newer reads more kinds of forms), refresh the application's tab, then say “try again”. Or fill this one in yourself in that tab.`;
      return app;
    }
    // The résumé upload is Muse's job, not the user's: attach the tailored
    // résumé now (it sends nothing) instead of leaving it to the model,
    // which asked the user to click "Upload Resume".
    const upload = resumeUpload(app.form);
    // Known answers still not in the form: the user has to set these.
    const stillEmpty = list => list.map(a => ({ ...a, label: (app.form?.fields || []).find(f => f.selector === a.selector && unanswered(f))?.label })).filter(a => a.label);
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
    const known = [...(app.form?.fields || []).filter(f => unanswered(f) && !checkboxGroup(f)).map(f => ({ selector: f.selector, value: answerFor(f, facts) })).filter(a => a.value), ...groupAnswers(app.form, facts, { asked: intents.lastAssistantText, text })];
    // A type-and-pick box (location, school) waits on the site's own lookup and can
    // hang, and nothing after it was tried (Samsara, Dec 23): those go last.
    const later = known.filter(a => typeAndPick((app.form?.fields || []).find(f => f.selector === a.selector)));
    app.later = later.map(a => a.selector);
    const answers = known.filter(a => !later.includes(a));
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
        app.stuck = stillEmpty(left);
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
    const open = openQuestions({ ...app.form, fields: (app.form?.fields || []).filter(f => !app.later.includes(f.selector)) }).slice(0, 3);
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
    for (const a of later) {
      try { await tool("browser_fill").execute({ fields: [a] }); } catch (e) { if (stop(e)) throw e; }
      app.form = await tool("browser_fields").execute({}).catch(() => app.form);
    }
    app.stuck = [...(app.stuck || []), ...stillEmpty(later)];
    await noteForm(app.form);
    return app;
  }
  // The required questions still open after the facts and the drafts: one model
  // call that sees only those, and only returns text. Code checks it and fills
  // it. Pay comes from the posting's own range when it has one.
  async function answerRest(app, job, cvText) {
    if (!tool("browser_fill") || !isApplicationForm(app.form)) return;
    const stuck = new Set([...(app.stuck || []).map(x => x.selector), ...(app.later || [])]);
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

  Object.assign(turn, { estimated, fillOpenForm, answerRest });
}
