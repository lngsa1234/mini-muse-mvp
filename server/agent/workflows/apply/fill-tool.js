/*
 * fill_application: the same steps as one tool, for wording no rule matches.
 */

import { looksLikeJobPage, pageName } from "../../../../public/js/agent/jobpage.js";
import { startChildSpan } from "../../../observe/trace-node.js";
import { capContent } from "../../../observe/trace-core.js";
import { openFields } from "./estimates.js";
import { requiredEmpty, stillEmpty, openQuestions } from "./form.js";

export function addFillApplication(turn) {
  const { msg, tool, T, act, audit, s, sleep, jobAt, prepare, fillOpenForm, finish } = turn;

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

  Object.assign(turn, { addFillTool });
}
