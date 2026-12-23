// Chrome Browser Bridge tools. These can only run in the user's browser (the
// extension talks to the page), so they are client tools: the server agent asks
// the open tab to run them (orchestrator/turn.js → client_tool event → /api/agent/answer).
// The approval for browser_click is still asked and checked on the server.
import { S } from "./schema.js";
import { masterResume } from "../../../public/js/features/library/rank.js";
import { contactFromResume, cleanProfile } from "../../../public/js/features/jobs/profile.js";
import { resumePdf, resumeFileName } from "../../platform/documents/resume-pdf.js";
import { isResumeTitle } from "../../../public/js/features/jobs/tailor.js";
import { looksLikeJobPage, pageName, jobFromPage } from "../../../public/js/agent/jobpage.js";
import { mentions } from "../workflows/apply/form.js";
import { isPlaceholder, unanswered, tidyFields, requiredQuestions, checkboxGroup, boxesNamed, DELEGATE } from "../context/applicant.js";
import { isCodeStep, codeField } from "../workflows/apply/confirm.js";

// Once per turn, before any browser action: back to the tab of the application
// this conversation is on. At 12:23 the user's answer went to the model, which
// filled without focusing, and the extension used the last tab viewed (muse.ai).
const relay = async (ctx, name, input) => {
  const job = ctx.applyingTo;
  if (job && (job.url || job.company) && !ctx.focusedJobTab && !["browser_focus", "browser_open"].includes(name)) {
    ctx.focusedJobTab = true;
    await ctx.clientTool("browser_focus", { url: job.url || "", company: job.company || "" }).catch(() => {});
  }
  if (name === "browser_focus" || name === "browser_open") ctx.focusedJobTab = true;
  const out = await ctx.clientTool(name, input);
  return name === "browser_fields" ? tidyFields(out) : out;
};

// What the form will send, for the Submit card: the page and every filled
// field (from the Submit button's own frame), the attached files, and any
// required field that's still empty. Sensitive fields are never shown.
const MAX_ROWS = 14;
// Why a submit didn't go through, from submitAndWatch's report, or "".
// "invalid" is read just before the click, so it's a prediction; the page moving
// on, or the server accepting, is what happened (Motive, Dec 22: the page moved
// on and Motive emailed a confirmation, while Muse said "Not submitted").
export function refusal(out) {
  if (!out || typeof out !== "object") return "";
  if (out.ended === "navigated" || out.turbo?.success === true) return "";
  if (out.invalid?.length) return out.invalid.map(i => `${i.field || "a field"}: ${i.message}`).join("; ");
  if (out.turbo && out.turbo.success === false) return `the server answered ${out.turbo.status || "with an error"}${out.errors?.length ? ` (“${out.errors.join("”, “")}”)` : ""}`;
  if (out.errors?.length) return `the page shows: “${out.errors.join("”, “")}”`;
  if (out.submitEvent === false && out.ended === "timeout") return "the form never submitted (the click didn't start a submission)";
  return "";
}
// Without the "check this box" messages for a "pick any" question that already
// has a box ticked: the browser asks for all ten, the site needs one.
export function realInvalid(invalid, form) {
  const name = t => String(t || "").replace(/[\s*]+$/, "").trim().toLowerCase();
  const boxes = (form?.fields || []).filter(checkboxGroup);
  const answered = new Set(boxes.filter(b => b.checked).map(checkboxGroup));
  const fine = new Set(boxes.filter(b => answered.has(checkboxGroup(b))).map(b => name(b.label)));
  return (invalid || []).filter(i => !fine.has(name(i.field)));
}
// What a site says after taking an application.
const CONFIRMED = /\b(?:thank you for (?:applying|your (?:application|interest))|application (?:has been |was )?(?:submitted|received|sent)|we(?:'ve| have) received your application|successfully (?:submitted|applied)|you(?:'ve| have) applied)\b/i;
// The form's send button from a snapshot: one that sends, preferring "Submit".
const sendButton = page => { const sends = (page?.buttons || []).filter(b => b.submits); return sends.find(b => /submit/i.test(b.text)) || (sends.length === 1 ? sends[0] : null); };
// The real field for a fill request: the same selector, the same one without
// a frame prefix the model dropped, else the field whose label best matches the
// request's label (or the words in a made-up selector like "#location").
const words = s => String(s || "").toLowerCase().replace(/^frame:\d+ /, "").split(/[^a-z0-9]+/).filter(w => w.length > 1 && !["input", "name", "id", "field", "the", "your", "select", "textarea", "type", "text"].includes(w));
export function resolveField(req, fields) {
  const sel = String(req.selector || ""), bare = s => String(s).replace(/^frame:\d+ /, "");
  const hit = fields.find(f => f.selector === sel) || (sel && fields.find(f => bare(f.selector) === bare(sel)));
  if (hit) return { ...req, selector: hit.selector };
  const want = words(req.label || sel);
  if (!want.length) return { ...req, unmatched: req.label || sel };
  const score = f => { const have = new Set([...words(f.label), ...words(f.selector)]); return want.filter(w => have.has(w)).length / want.length; };
  const best = fields.filter(f => !f.sensitive).map(f => [score(f), f]).sort((a, b) => b[0] - a[0])[0];
  return best && best[0] >= 0.5 ? { ...req, selector: best[1].selector } : { ...req, selector: sel || "#none", unmatched: req.label || sel };
}
// Before typing into a page or uploading the résumé to it: it must be a job
// posting or application. Typing into X's composer or uploading the résumé to
// an unrelated site is exactly what the user doesn't want.
async function assertJobPage(ctx) {
  const page = await relay(ctx, "browser_snapshot", {});
  if (!looksLikeJobPage(page)) throw new Error(`Not touching ${pageName(page)}: it isn't a job application. Tell the user which page the Chrome tab shows and ask them to open the job's application (or call browser_focus with the job's url).`);
  return page;
}
const filledCount = form => (form?.fields || []).filter(f => !f.sensitive && (f.attached || f.checked || String(f.value || "").trim())).length;
export function submitSummary(form, selector, estimates = []) {
  if (!form?.fields) return [["Form", "Couldn't read the form; check it in the tab"]];
  const frame = String(selector).match(/^frame:\d+ /)?.[0] || "";
  const mine = form.fields.filter(f => !f.sensitive && (frame ? f.selector.startsWith(frame) : !/^frame:\d+ /.test(f.selector)));
  const fields = mine.length ? mine : form.fields.filter(f => !f.sensitive);
  const label = f => (f.label || f.selector).replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 40);
  const shown = f => {
    if (f.type === "file") return f.attached || "";
    if (f.type === "checkbox" || f.type === "radio") return f.checked ? "Yes" : "";
    if (isPlaceholder(f.value)) return "";
    if (f.options) return f.options.find(o => o.value === f.value)?.label || f.value || "";
    return String(f.value || "").trim();
  };
  const rows = [["Page", form.title || form.url || "your Chrome tab"]];
  // Muse's estimates first and marked, so they can't be missed; not once the
  // user changed them.
  const sq = t => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const guess = f => estimates.find(e => (e.selectors || []).includes(f.selector) && (f.type === "checkbox" ? f.checked : sq(shown(f)) === sq(e.value)));
  const all = fields.filter(f => shown(f)), marked = all.filter(guess);
  for (const f of marked) rows.push([label(f), `${shown(f).slice(0, 80)} (my estimate, please check)`]);
  const filled = all.filter(f => !marked.includes(f));
  for (const f of filled.slice(0, MAX_ROWS)) rows.push([label(f), f.type === "file" ? `${shown(f)} (attached)` : shown(f).slice(0, 80)]);
  if (filled.length > MAX_ROWS) rows.push(["…", `and ${filled.length - MAX_ROWS} more filled fields`]);
  const missing = requiredQuestions({ fields }).map(label);
  if (missing.length) rows.push(["Still empty (required)", missing.join(", ")]);
  if (!all.length) rows.push(["Filled", "Nothing filled yet"]);
  return rows;
}

// The card's title names the company, read from the page itself: a card that said
// "this application" got Tekmetric's sent for Samsara's (Dec 23).
export function submitHeading(form, on) {
  const company = on?.company && mentions(form, on.company) ? on.company : jobFromPage(form || {}).company;
  return company ? `Submit your application to ${company}?` : "Ready to submit this application?";
}

export default {
  id: "browser",
  guidance: "Browser: the optional Mini Muse Browser Bridge controls the last non-Mini-Muse Chrome tab. Use the browser tools only to fill in (and, with approval, submit) one specific application the user has chosen. Never use them to find jobs, identify job boards, research companies, or read a posting: use jobs_search, web_search and web_open for that, which need no extension. Before reading or filling an application, call browser_focus with the chosen job's url and company (from its tracked application) so you work in that job's tab. Check the page you see is that job's application (its title, site or company). If it's something else (another company, a list of jobs, a chat or email app), fill nothing and fix it yourself: browser_focus with the company, or find the posting (jobs_search with boards like greenhouse:<company>, lever:<company>, ashby:<company>, else web_search) and browser_open it. Never ask the user to open, find or switch tabs; only ask for the link if you truly can't find the posting. To fill a job application, call browser_fields to read the form's structured inputs (forms embedded from Greenhouse, Lever, Ashby and the like are included, with \"frame:N …\" selectors: use them as given) (labels, selectors, types, dropdown options), then fill them with browser_fill. browser_fill applies values immediately so the user can review them in the page; it does not submit anything. Order: browser_fields, then read the résumé (docs_search \"résumé\", then docs_read the best match) before anything else, then browser_fill every field you can in one call. The résumé's header has their name, email, phone, city and links: fill those yourself and never ask the user for them. Never reply with the form's fields listed for the user to fill in (\"First Name: [Please provide]\"): that is your job. Answers the user gave on earlier applications are in memory as \"Application answer — <question>: <answer>\": use them and never ask those again. Only ask for what neither the résumé nor memory holds, in one message as a numbered list with the form's own question on each line (\"1. Can you work on-site in Foster City 5 days a week? (Yes/No)\"): Muse saves numbered answers for every later application. If the user answers some other way, call remember once per answer with \"Application answer — <the form's question>: <their answer>\". Dropdowns list their options in browser_fields: pass one option's label exactly. Agreement and acknowledgement checkboxes (terms, privacy notice, \"I certify the information is accurate\"): check them. Voluntary self-identification (gender, race, veteran, disability): choose the \"decline to self-identify\" option unless the user said otherwise. Never fill passwords, one-time codes, SSNs, payment details, or CAPTCHAs — the bridge skips those and the user handles them. After filling, summarise what you entered and ask the user to review the page. If browser_fields finds no application fields, call browser_snapshot: if its buttons include one that opens the application (Apply, Apply now, Start application), click it with browser_click, then call browser_fields again. Multi-page forms: fill this page, then click Next (approval asked) and repeat. When the form has a file field for a résumé or CV, call browser_attach_resume with that field's selector and the tailored résumé for this job (docs_search \"Résumé — <company>\"; the original résumé if none was tailored). browser_fields' page tells you what kind of page this is. Sign-in or sign-up (page.password_fields > 0): fill the email (and, for a new account, name and phone) from the résumé with browser_fill, never a password; then tell the user to click the password box and pick Chrome's saved password (or \"Use suggested password\" for a new account), press Sign in / Create account, and tell you \"done\". Stop there. CAPTCHA (page.captcha): ask the user to complete it in the tab and tell you \"done\"; never try to get around it. When the user says done or continue, call browser_fields again and carry on. If a new account needs its email verified and Gmail is connected, find the site's verification email with mail_search and open its link with browser_open; otherwise ask the user to click it. Once every field you can fill is filled and the résumé is attached, call browser_click on the form's Submit button right away: that shows the user a card summarising the form with a Submit now button, so don't ask in text whether to submit. If a required field still needs an answer only the user has, ask for it first. Submit is only ever clicked from that card.",
  tools: [
    { name: "browser_open", client: true, writes: false, description: "Open a public http(s) URL in Chrome (a tab already showing that page is reused, not opened again) and make it the Browser Bridge target, so you can fill in that application form. Only for an application the user chose to fill in now; to read a posting or search for jobs use web_open, jobs_search or web_search instead. Waits briefly for the page to load before returning.", inputSchema: { type: "object", properties: { url: S }, required: ["url"] },
      run: async ({ url }, ctx, h) => { const out = await relay(ctx, "browser_open", { url: String(url) }); h.act(out?.reused ? `back to the tab already showing ${out.opened}` : `opened ${out?.opened || url}`); return out; } },
    { name: "browser_snapshot", client: true, writes: false, description: "Read the title, URL, and visible text from the website tab selected by the Mini Muse Chrome extension.", inputSchema: { type: "object", properties: {} },
      run: async (_input, ctx) => relay(ctx, "browser_snapshot", {}) },
    { name: "browser_fields", client: true, writes: false, description: "Read the structured form fields of the selected Chrome tab: each field's CSS selector, label, type, whether it is required, dropdown options, and current value. Use this before browser_fill to know exactly what to fill and how. Fields marked sensitive (passwords, SSN, payment) are reported but must not be filled.", inputSchema: { type: "object", properties: {} },
      run: async (_input, ctx) => relay(ctx, "browser_fields", {}) },
    { name: "browser_fill", client: true, writes: true, description: "Fill form fields in the selected Chrome tab. For a job application, call fill_application first: it fills everything Muse knows; use browser_fill after it for open answers you wrote or answers the user gave. Each field needs its selector from browser_fields (copy it exactly, \"frame:N …\" included) or its label, and a value. For checkboxes/radios pass true/false; for dropdowns pass the option value or visible label; for autocomplete fields (location, school) pass the text and the extension picks the matching suggestion. Applies immediately so the user can review; it does NOT submit. Sensitive fields are skipped automatically.", inputSchema: { type: "object", properties: { fields: { type: "array", items: { type: "object", properties: { selector: S, label: S, value: S }, required: ["value"] } } }, required: ["fields"] },
      run: async ({ fields }, ctx, h) => {
        const asked = Array.isArray(fields) ? fields : [];
        if (!asked.length) throw new Error("No fields to fill.");
        await assertJobPage(ctx);
        // Point each request at a field that's really on the page: the model
        // sometimes drops a "frame:N " prefix or makes up "#location".
        const form = await relay(ctx, "browser_fields", {}).catch(() => null);
        // "Pick any that apply: Career Growth, Remote Work": no field has that
        // name, each box is its own field: tick the boxes the value names
        // (Motive, Dec 21: the model sent the group as one field, nothing was ticked).
        const resolved = asked.flatMap(f => {
          const r = resolveField(f, form?.fields || []);
          if (!r.unmatched && (form?.fields || []).find(x => x.selector === r.selector)?.type !== "checkbox") return [r];
          const boxes = boxesNamed(form, `${f.value ?? ""}`);
          if (r.unmatched && boxes.length) return boxes.map(b => ({ selector: b.selector, value: "true" }));
          return [r];
        }).map(f => DELEGATE.test(String(f.value || "")) ? { ...f, value: "", delegated: true } : f);
        // Never type a placeholder ("[Your Email]") into a real application.
        const fake = resolved.filter(f => isPlaceholder(f.value) || f.delegated);
        const list = resolved.filter(f => !isPlaceholder(f.value) && !f.delegated);
        let out;
        try { out = list.length ? await relay(ctx, "browser_fill", { fields: list.map(({ selector, value }) => ({ selector, value })) }) : { filled: [], skipped: [], failed: [] }; }
        catch (e) {
          // The page stopped waiting, but the extension usually kept going
          // (Motive, Dec 21: name, email and phone were in, the reply said
          // they weren't). Read the form and report what's really there.
          if (!/did not respond/i.test(e?.message || "")) throw e;
          const now = await relay(ctx, "browser_fields", {}).catch(() => null);
          if (!now) throw e;
          const there = sel => { const f = now.fields.find(x => x.selector === sel); return f && !unanswered(f); };
          out = { filled: list.filter(f => there(f.selector)).map(f => f.selector), skipped: [], failed: list.filter(f => !there(f.selector)).map(f => ({ selector: f.selector, error: "the page stopped waiting before this one was filled: call browser_fill again with just these" })), timedOut: true };
        }
        // Check the site kept each value: read the form again.
        const after = (out?.filled || []).length ? await relay(ctx, "browser_fields", {}).catch(() => null) : null;
        const dropped = after ? (out.filled || []).filter(sel => { const f = after.fields.find(x => x.selector === sel); return f && unanswered(f); }) : [];
        const kept = (out?.filled || []).filter(sel => !dropped.includes(sel));
        const failed = [
          ...(out?.failed || []).map(f => { const r = list.find(x => x.selector === f.selector); return r?.unmatched ? { ...f, error: `no field like “${r.unmatched}” on the page (fields: ${(form?.fields || []).map(x => x.label).filter(Boolean).slice(0, 20).join(", ")})` } : f; }),
          ...fake.map(f => ({ selector: f.selector, error: f.delegated ? "the user asked you to write this one: draft a real answer from the résumé and the posting and fill that" : `“${f.value}” is a placeholder, not the applicant's answer: use the real value from the résumé or memory, or ask the user` })),
          ...dropped.map(sel => ({ selector: sel, error: "the site didn't keep this value (it's empty again); for a dropdown or type-and-pick field, try the option's exact label" }))
        ];
        const filled = kept.length;
        out.filled = kept;
        h.act(`filled ${filled} field${filled === 1 ? "" : "s"}${out?.skipped?.length ? `, skipped ${out.skipped.length} sensitive` : ""}${failed.length ? `, ${failed.length} couldn't be filled` : ""}`);
        const res = { ...out, failed };
        return failed.length ? { ...res, note: "Every other field was filled. For each failed one, fix it from the error (another option label, the field's label or selector from browser_fields) and call browser_fill again with just those; if it still fails, tell the user exactly which field to set by hand." } : res;
      } },
    { name: "browser_focus", client: true, writes: false, description: "Work in the Chrome tab that shows this job: its own page, or a tab whose title or address names the company (or the application tab opened from one), else open the job's URL in a new tab. Pass the tracked job's url and company before reading or filling an application, so you never work in an unrelated tab. If it finds no tab and you have no url, find the posting yourself (jobs_search with boards like greenhouse:<company>, lever:<company>, ashby:<company>, else web_search) and browser_open it; never ask the user to open or switch tabs.", inputSchema: { type: "object", properties: { url: S, company: S } },
      run: async ({ url, company, any_job_tab }, ctx, h) => {
        // any_job_tab: Muse's own fallback (no job known) — the most recent job-site tab.
        if (!url && !company && !any_job_tab) throw new Error("Pass the job's url or company.");
        const out = await relay(ctx, "browser_focus", { url: url ? String(url) : "", company: company ? String(company) : "" });
        h.act(out?.opened ? `opened ${out.opened}` : `working in ${out?.focused || url || company}`);
        return out;
      } },
    { name: "browser_attach_resume", client: true, writes: true, description: "Attach a résumé from the Library to a file upload field in the selected Chrome tab, as a PDF (the original document is untouched). Pass the upload field's selector from browser_fields (\"frame:N …\" ones included) and the doc_id of the tailored résumé for this job, or of the original résumé. Doesn't submit anything.", inputSchema: { type: "object", properties: { selector: S, doc_id: S }, required: ["selector", "doc_id"] },
      run: async ({ selector, doc_id }, ctx, h) => {
        const docs = await ctx.docs(), key = String(doc_id || "");
        // The model passes titles and file names too ("Ling Wang Resume - Vision AI Experiences.pdf").
        const squash = t => String(t || "").toLowerCase().replace(/\.pdf$/, "").replace(/[^a-z0-9]/g, "");
        const d = docs.find(x => x.id === key) || docs.find(x => x.title === key) || docs.find(x => squash(x.title) === squash(key))
          || (isResumeTitle(key) || /resume|cv/i.test(key) ? docs.filter(x => isResumeTitle(x.title)).sort((a, b) => (b.t || 0) - (a.t || 0)).find(x => squash(key).includes(squash(String(x.title).split("·")[0].replace(/^r[ée]sum[ée]\s*[—–]\s*/i, ""))) ) || null : null);
        if (!d) throw new Error(`No document ${doc_id}. Use docs_search to find the résumé's doc_id.`);
        if (!isResumeTitle(d.title) && !/\b(?:experience|education)\b/i.test(String(d.text || ""))) throw new Error(`“${d.title}” doesn't look like a résumé. Attach the tailored résumé for this job.`);
        await assertJobPage(ctx);
        // The real upload field: the given one if it's a file field on the page
        // (frame prefix restored), else the form's résumé/CV upload.
        const form = await relay(ctx, "browser_fields", {}).catch(() => null);
        const files = (form?.fields || []).filter(f => f.type === "file");
        if (form && files.length) {
          const bare = x => String(x).replace(/^frame:\d+ /, "");
          const given = files.find(f => f.selector === String(selector)) || files.find(f => bare(f.selector) === bare(selector));
          const cv = given || files.find(f => /r[ée]sum[ée]|\bcv\b/i.test(`${f.label} ${f.selector}`) && !/cover/i.test(f.label || "")) || (files.length === 1 ? files[0] : null);
          if (!cv) throw new Error(`No résumé upload field matches ${selector}. Upload fields on the page: ${files.map(f => `${f.label || "unlabelled"} (${f.selector})`).join(", ")}.`);
          selector = cv.selector;
        } else if (form) throw new Error("This page has no file upload field. If the form has an \"Attach\" or \"Upload\" button, the upload field may appear after Apply is clicked, or on the next page.");
        // A header that only says "LinkedIn | GitHub" gets the user's own links.
        const links = { ...contactFromResume(masterResume(docs)?.text), ...cleanProfile(ctx.data?.applicant) };
        const bytes = await resumePdf({ text: d.text, title: d.title, links });
        const name = resumeFileName({ text: d.text, title: d.title });
        const out = await relay(ctx, "browser_upload", { selector: String(selector), name, mime: "application/pdf", base64: Buffer.from(bytes).toString("base64") });
        h.act(`attached ${name}`);
        return { ...out, from: d.title };
      } },
    { name: "browser_click", client: true, writes: true, description: "Click a CSS-selected button or link in the selected Chrome tab (selectors from browser_snapshot's buttons or browser_fields, \"frame:N …\" ones included). A button that only opens the application form (Apply, Apply now, Start application) is clicked right away; any other click, and always Submit, asks the user to approve first.", inputSchema: { type: "object", properties: { selector: S, description: S }, required: ["selector", "description"] },
      run: async ({ selector, description }, ctx, h) => {
        // A button that only opens the application form ("Apply", "Start
        // application") sends nothing, so it needs no approval. The extension
        // checks the real button; the model's description doesn't decide it.
        // An older extension can't check, so the card is asked as before.
        let el = await relay(ctx, "browser_describe", { selector: String(selector) }).catch(e => ({ missing: e?.message || String(e) }));
        // A Submit the model aimed at a button that isn't there ("button[type=submit]"):
        // use the form's real Submit button, or stop before any card.
        if (el?.missing && /No element matches/i.test(el.missing)) {
          const wantsSend = /submit|apply|send/i.test(`${description} ${selector}`);
          const real = wantsSend ? sendButton(await relay(ctx, "browser_snapshot", {}).catch(() => null)) : null;
          if (!real) throw new Error(`Nothing matches ${selector} on the page${wantsSend ? ", and the page has no Submit button Muse can find" : ""}. Use a selector from browser_snapshot's buttons.`);
          selector = real.selector;
          el = await relay(ctx, "browser_describe", { selector }).catch(() => null);
        }
        if (el?.missing) el = null;
        // "Submit" aimed at something that doesn't send, like the résumé upload
        // field (#question_2_0_4_0_0 on Toast's form): click the form's Submit.
        if (el && el.submits === false && !el.opensApplication && /submit|send/i.test(String(description))) {
          const real = sendButton(await relay(ctx, "browser_snapshot", {}).catch(() => null));
          if (!real) throw new Error(`${selector} (“${el.text || el.tag}”) isn't a Submit button, and the page has no Submit button Muse can find.`);
          selector = real.selector;
          el = await relay(ctx, "browser_describe", { selector }).catch(() => null);
        }
        if (el && el.opensApplication === true && el.submits === false) {
          const out = await relay(ctx, "browser_click", { selector: String(selector) });
          h.act(`opened the application form (clicked “${el.text}”)`);
          return { ...out, note: "This opened the application form; it sent nothing. Wait a moment, then call browser_fields." };
        }
        // A submit click sends something on the user's behalf (e.g. a job application), so its card
        // says so plainly and shows what's on the form right now, read from the page, not from memory.
        const submits = el?.submits === true || /submit|apply|send/i.test(String(description) + " " + String(selector) + " " + (el?.text || ""));
        const form = submits ? await relay(ctx, "browser_fields", {}).catch(() => null) : null;
        // Never offer to submit a page that isn't a filled application (X's
        // "Post", a newsletter signup…): refuse without showing a card.
        if (submits && form && (!filledCount(form) || !looksLikeJobPage({ ...form, text: form.fields.map(f => f.label).join(" ") }))) {
          throw new Error(`Not submitting: ${pageName(form)} ${filledCount(form) ? "isn't a job application" : "has nothing filled in, so it isn't an application ready to send"}. Tell the user which page you see; don't click anything there.`);
        }
        // No Submit card while a required field is empty or holds a placeholder.
        const notReady = submits && form ? requiredQuestions(form) : [];
        if (notReady.length) throw new Error(`Not ready to submit: these required fields are empty or hold a placeholder: ${notReady.map(f => f.label || f.selector).join("; ")}. Fill them with browser_fill from the résumé and memory; ask the user only for what neither says, in one message as a numbered list with the form's own question on each line.`);
        // The verification code after an approved Submit (entered by the runtime,
        // never by the model) finishes that same application: no second card.
        const codeOnly = ctx.codeApproved === true && /verification code/i.test(String(description));
        const ok = codeOnly ? true : await h.ask("browser_click", submits
          ? { heading: submitHeading(form, ctx.applyingNow?.() || ctx.applyingTo), rows: [...submitSummary(form, String(selector), ctx.estimates?.() || []), ["Check first", "Open the tab if you want to see the whole form"]], yes: "Submit now", summary: String(description) }
          : { heading: "Muse wants to click a button in your Chrome tab. Allow it?", rows: [["Action", String(description)]], yes: "Click button", summary: String(description) });
        if (ok !== true) return h.refusal(ok);
        const out = await relay(ctx, "browser_click", { selector: String(selector), watch: submits });
        if (!submits) return out;
        // What the site answered (extension 0.9.0+): say exactly why it didn't go.
        const why = refusal(out?.invalid ? { ...out, invalid: realInvalid(out.invalid, form) } : out);
        // The page outranks the report: a thank-you with the form gone means it went.
        let went = false;
        if (why) {
          const seen = await relay(ctx, "browser_snapshot", {}).catch(() => null);
          went = CONFIRMED.test(`${seen?.title || ""} ${String(seen?.text || "").slice(0, 6000)}`) && !filledCount(await relay(ctx, "browser_fields", {}).catch(() => form));
        }
        if (why && !went) { h.act(`clicked Submit; the site didn't accept it: ${why}`); return { ...out, submitted: false, reason: why, note: `The site did not accept the application: ${why}. Fix that (browser_fill) and submit again, or tell the user exactly this.` }; }
        // Did it go through? Read the page again: a confirmation, or the form
        // still there (often with a required field it rejected).
        // Sites often show their thank-you a few seconds later: look for ~10s.
        let after = null, confirmed = false;
        for (let i = 0; i < 4 && !confirmed; i++) {
          await new Promise(r => setTimeout(r, ctx.timeouts?.pageLoad ?? 2500));
          after = await relay(ctx, "browser_snapshot", {}).catch(() => null);
          confirmed = CONFIRMED.test(`${after?.title || ""} ${String(after?.text || "").slice(0, 6000)}`);
        }
        if (confirmed) { h.act("the site confirmed the application was received"); return { ...out, submitted: true, page: pageName(after), note: "The site shows a confirmation: the application went through." }; }
        const afterForm = await relay(ctx, "browser_fields", {}).catch(() => null);
        if (isCodeStep(after, afterForm)) {
          h.act("the site asked for the code it emailed");
          return { ...out, submitted: "code", code_field: codeField(afterForm)?.selector || null, page: pageName(after), note: "The site accepted the form and emailed a verification code; Muse enters it next." };
        }
        h.act("clicked Submit; no confirmation on the page yet");
        const still = await relay(ctx, "browser_fields", {}).catch(() => null);
        const missing = requiredQuestions(still).map(f => f.label || f.selector);
        return { ...out, submitted: "unconfirmed", page: pageName(after), still_required: missing,
          note: missing.length ? `The form is still there and these required fields are empty: ${missing.join(", ")}. Fill them (browser_fill), then submit again; tell the user it hasn't gone through yet.` : "No confirmation on the page yet. Tell the user to check the tab (or their email) for the site's confirmation; don't say it was submitted." };
      } }
  ]
};
