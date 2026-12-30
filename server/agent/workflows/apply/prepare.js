/*
 * Before Chrome is touched: is the posting still open, and is there a résumé
 * tailored for it?
 */

import { isTailored } from "../../../../public/js/features/library/rank.js";
import { lostFacts } from "../../../../public/js/features/jobs/tailor.js";
import { ERR } from "../../../../public/js/agent/errors.js";
import { answersNumbered } from "../../forms/fields.js";
import { picksFromList } from "../../intent/replies.js";
import { findResume, pickResume, tailoredDoc } from "../../applicant/resume.js";

export function addPrepare(turn) {
  const { ctx, msg, tool, intents, text, show, s, prev, stop, lower, setStep } = turn;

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
    // once, in place of the old one. rewrites says it was; two documents with the
    // same title are a rewrite from before that was counted.
    const have = tailoredDoc(docs, job), mine = findResume(docs);
    const redo = !!have && !!mine && mine.id !== have.id && !have.rewrites && docs.filter(d => d.title === have.title).length === 1 && lostFacts(have.text, mine.text).length > 0;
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
  // With "use my original résumé", that one, even if another job's exists.
  const resumeFor = (docs, job) => s.original ? pickResume(docs.filter(d => !isTailored(d)), null) : pickResume(docs, job);

  Object.assign(turn, { answering, underWay, prepare, closed, ensureTailored, resumeFor });
}
