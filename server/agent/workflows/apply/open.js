/*
 * Getting to the form: find the posting, open it, press its Apply button.
 */

import { looksLikeJobPage } from "../../../../public/js/agent/jobpage.js";
import { mentions } from "../../intent/target.js";
import { isApplicationForm, submitButton, forUser, boardGuesses } from "./form.js";

export function addOpen(turn) {
  const { ctx, tool, T, s, stop, sleep, setStep } = turn;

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

  Object.assign(turn, { findPosting, openPosting, openTheForm });
}
