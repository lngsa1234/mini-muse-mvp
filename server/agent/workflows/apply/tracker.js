/*
 * Where an application is, saved after every step: on the job's tracker entry
 * (application.apply) and on Muse's message (applyingTo.progress), so the next
 * turn knows instead of working it out from the chat.
 */

import { requiredEmpty, isApplicationForm } from "./form.js";
import { unanswered } from "../../context/applicant.js";
import { sameUrl, trackedAt } from "../../intent/target.js";
import { USE_ORIGINAL } from "../../intent/request.js";

export function addTracker(turn) {
  const { ctx, msg, goals, text, s, prev, stop, lower } = turn;

  // The tracked job behind a link.
  const jobAt = url => trackedAt(goals, url);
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
    // Nothing required is empty: ready only when this is the application's form, or
    // something on it is filled in. One optional photo field isn't (Dec 28).
    const real = isApplicationForm(form) || form.fields.some(f => !unanswered(f));
    await setStep(null, waiting.length ? "needs_answers" : real ? "ready" : "form_open", { waiting });
  }

  Object.assign(turn, { jobAt, appFor, saveApp, setStep, noteForm });
}
