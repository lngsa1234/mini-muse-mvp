const MUSE_ORIGINS = new Set(["https://mini-muse-project.vercel.app", "http://localhost:3000"]);
let lastTargetTabId = null;

// Chrome only adds the bridge to pages loaded after install or update, so an
// already-open Mini Muse tab would never hear back. Reload those tabs.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ["https://mini-muse-project.vercel.app/*", "http://localhost:3000/*"] });
  for (const tab of tabs) chrome.tabs.reload(tab.id).catch(() => {});
});

// Remember the last website tab the user looked at. Chrome's own pages
// (chrome://extensions, a new tab) can't be read, so they don't count.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (isTarget(tab)) lastTargetTabId = tabId;
});

chrome.runtime.onMessage.addListener((message, sender) => {
  // target.js waiting in a background tab, where Chrome slows a page's own timers.
  if (message?.type === "mini-muse:sleep" && sender.id === chrome.runtime.id) return new Promise(r => setTimeout(() => r(true), Math.min(1000, Number(message.ms) || 0)));
  let origin = sender.origin;
  if (!origin && sender.url) { try { origin = new URL(sender.url).origin; } catch {} }
  if (message?.type !== "mini-muse:browser-request" || !MUSE_ORIGINS.has(origin)) return;
  return dispatch(message.request);
});

async function dispatch(request) {
  if (request?.type === "open") return openPage(request.url);
  if (request?.type === "focus") return focusPage(request.url, request.company);
  // The remembered tab may be closed or have moved to a Chrome page: fall back
  // to the most recently used website tab.
  let tab = lastTargetTabId ? await chrome.tabs.get(lastTargetTabId).catch(() => null) : null;
  if (!isTarget(tab)) { lastTargetTabId = await findRecentTarget(); tab = lastTargetTabId ? await chrome.tabs.get(lastTargetTabId).catch(() => null) : null; }
  if (!isTarget(tab)) throw new Error("Open the job application in a Chrome tab (a normal website, not a Chrome page), then return to Mini Muse.");
  const origin = new URL(tab.url).origin + "/*";
  if (!(await chrome.permissions.contains({ origins: [origin] }))) {
    throw new Error("Browser access for this website is not enabled. Open the Mini Muse extension and allow browser control, then retry.");
  }
  return inTab(lastTargetTabId, request);
}

// Selectors in frame f look like "frame:f <css>"; the top page's have no prefix.
const FRAME = /^frame:(\d+) ([\s\S]*)$/;
const inFrame = sel => { const m = String(sel || "").match(FRAME); return m ? [Number(m[1]), m[2]] : [0, String(sel || "")]; };

// Run target.js's functions in the tab's frames and merge the answers.
async function inTab(tabId, request) {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["target.js"] }).catch(() =>
    chrome.scripting.executeScript({ target: { tabId }, files: ["target.js"] }));
  const run = async (frameIds, type, arg) => {
    const out = await chrome.scripting.executeScript({
      target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
      args: [type, arg ?? null],
      func: async (type, arg) => { try { return { ok: await globalThis.__miniMuse[type](arg) }; } catch (e) { return { err: e?.message || String(e) }; } }
    });
    return out.map(r => ({ frameId: r.frameId, ...(r.result || { err: "no answer" }) }));
  };
  const one = async (frameId, type, arg) => { const [r] = await run([frameId], type, arg); if (!r || r.err) throw new Error(r?.err || "No answer from the page."); return r.ok; };

  if (request.type === "snapshot") {
    const all = await run(null, "snapshot");
    const top = all.find(r => r.frameId === 0)?.ok;
    if (!top) throw new Error("Couldn't read the page.");
    const frames = all.filter(r => r.frameId !== 0 && r.ok);
    for (const f of frames) for (const b of f.ok.buttons || []) top.buttons.push({ ...b, selector: `frame:${f.frameId} ${b.selector}` });
    top.frames = frames.map(f => ({ url: f.ok.url, title: f.ok.title, text: (f.ok.text || "").slice(0, 3000) })).filter(f => f.text.trim());
    return top;
  }
  if (request.type === "fields") {
    const all = await run(null, "fields");
    const top = all.find(r => r.frameId === 0)?.ok || { title: "", url: "", fields: [] };
    for (const f of all) if (f.frameId !== 0 && f.ok?.fields?.length) {
      for (const field of f.ok.fields) top.fields.push({ ...field, selector: `frame:${f.frameId} ${field.selector}`, frame: f.ok.url });
    }
    top.fields = top.fields.slice(0, 120);
    // One page summary for the whole tab: a CAPTCHA or password box in any frame counts.
    const pages = all.map(f => f.ok?.page).filter(Boolean);
    top.page = {
      password_fields: pages.reduce((n, p) => n + (p.password_fields || 0), 0),
      captcha: pages.some(p => p.captcha),
      sign_up: pages.some(p => p.sign_up),
      sign_in: pages.some(p => p.sign_in)
    };
    return top;
  }
  if (request.type === "fill") {
    const byFrame = new Map();
    for (const field of request.fields || []) { const [id, sel] = inFrame(field.selector); byFrame.set(id, [...(byFrame.get(id) || []), { ...field, selector: sel }]); }
    if (!byFrame.size) throw new Error("No form fields were provided.");
    const filled = [], skipped = [], failed = [], picked = {};
    for (const [id, list] of byFrame) {
      const tag = s => id ? `frame:${id} ${s}` : s;
      const out = await one(id, "fill", list).catch(e => ({ filled: [], skipped: [], failed: list.map(f => ({ selector: f.selector, error: e.message })) }));
      filled.push(...out.filled.map(tag)); skipped.push(...out.skipped.map(tag));
      failed.push(...(out.failed || []).map(f => ({ ...f, selector: tag(f.selector) })));
      for (const [k, v] of Object.entries(out.picked || {})) picked[tag(k)] = v;
    }
    return { filled, skipped, failed, picked, url: (await chrome.tabs.get(tabId)).url };
  }
  if (request.type === "click" && request.watch) {
    const [id, sel] = inFrame(request.selector);
    return submitAndWatch(tabId, id, sel);
  }
  if (request.type === "click" || request.type === "describe") {
    const [id, sel] = inFrame(request.selector);
    return one(id, request.type, sel);
  }
  if (request.type === "upload") {
    const [id, sel] = inFrame(request.selector);
    return one(id, "upload", { ...request, selector: sel });
  }
  throw new Error("Unsupported browser action.");
}

// Click Submit and report what the site answered: the browser's own validation
// messages, Turbo/fetch's result, error text the site shows, whether the page
// moved on. Runs in the page's own world so it sees the site's events (Toast's
// form submits through Turbo, whose answer never reached the trace before).
async function submitAndWatch(tabId, frameId, selector) {
  const run = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] }, world: "MAIN", args: [selector],
    func: async sel => {
      // Into web components too, as target.js does (" >>> ").
      const foreign = /^(?:plasmo-|grammarly-|loom-|simplify-|jobright-)/i;
      const inside = n => (n.shadowRoot && !foreign.test(n.tagName) ? n.shadowRoot : null);
      const findAll = (css, root = document, all = []) => { for (const n of root.querySelectorAll("*")) { if (n.matches(css)) all.push(n); const r = inside(n); if (r) findAll(css, r, all); } return all; };
      let el = null, root = document;
      for (const part of sel.split(" >>> ")) { el = root ? root.querySelector(part) : null; root = el && inside(el); }
      if (!el) return { err: `No element matches ${sel}` };
      const form = el.form || el.closest("form");
      const out = { clicked: sel, urlBefore: location.href, submitEvent: form ? false : null };  // null: there is no <form> to send an event
      const labelOf = f => (f.labels?.[0]?.innerText || f.getAttribute("aria-label") || f.getRootNode().host?.getAttribute?.("label") || f.name || f.id || "").replace(/\s+/g, " ").trim().slice(0, 100);
      if (form && !form.noValidate && !form.checkValidity()) {
        out.invalid = [...form.elements].filter(f => f.willValidate && !f.checkValidity()).slice(0, 10).map(f => ({ field: labelOf(f), message: f.validationMessage }));
      }
      const done = new Promise(resolve => {
        const t = setTimeout(() => resolve("timeout"), 8000);
        form?.addEventListener("submit", () => { out.submitEvent = true; }, { once: true, capture: true });
        document.addEventListener("turbo:submit-end", e => {
          const r = e.detail?.fetchResponse?.response;
          out.turbo = { success: e.detail?.success ?? null, status: r?.status ?? null, redirected: !!r?.redirected };
          clearTimeout(t); setTimeout(() => resolve("turbo"), 800);
        }, { once: true });
        window.addEventListener("pagehide", () => resolve("navigated"), { once: true });
        // A single-page site moves on without leaving the page.
        const moved = setInterval(() => { if (location.href !== out.urlBefore) { clearInterval(moved); setTimeout(() => resolve("navigated"), 500); } }, 200);
        setTimeout(() => clearInterval(moved), 8000);
      });
      el.click();
      out.ended = await done;
      const visible = n => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden";
      out.errors = [...findAll('.invalid-feedback, .field_with_errors, .error, .errors, .form-error, .alert-danger, .alert-error, [role="alert"], .flash-error, .help-block.error')]
        .filter(visible).map(n => n.innerText.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 8).map(t => t.slice(0, 160));
      // The site marked fields wrong but says nothing we can read: name them.
      if (!out.errors.length) out.errors = findAll('[aria-invalid="true"]').filter(visible).slice(0, 8).map(f => `${labelOf(f) || "a field"} isn't accepted`);
      out.urlAfter = location.href;
      return { ok: out };
    }
  }).catch(e => [{ result: { ok: { clicked: selector, ended: "navigated", note: String(e?.message || e).slice(0, 120) } } }]);
  const r = run?.[0]?.result;
  if (!r) throw new Error("No answer from the page.");
  if (r.err) throw new Error(r.err);
  return r.ok;
}

// "Apply" often opens the form in a new tab: follow it.
chrome.tabs.onCreated.addListener(tab => {
  if (tab.openerTabId && tab.openerTabId === lastTargetTabId) lastTargetTabId = tab.id;
});

async function findRecentTarget() {
  const tabs = await chrome.tabs.query({});
  const target = tabs
    .filter(isTarget)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  return target?.id || null;
}

// Work in the tab that shows this job: the job's own page, or a tab whose title
// or address names the company (an Apply tab on Greenhouse says "…at Toast"),
// or an application tab opened from one of those. Else open the job's link.
// Another job on the same site (LinkedIn) doesn't count.
const squash = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const recentFirst = list => [...list].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
// A job site by its address: application systems, or careers/jobs/apply pages.
const JOB_SITE = /^https?:\/\/(?:[^/]*\.)?(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|icims\.com|jobvite\.com|bamboohr\.com|workable\.com|recruitee\.com|teamtailor\.com|breezy\.hr|applytojob\.com|taleo\.net|successfactors\.(?:com|eu)|rippling(?:-ats)?\.com|dover\.com|wellfound\.com)\/|^https?:\/\/[^/]+\/(?:[^?#]*\/)?(?:careers?|jobs?|job-openings|openings|positions?|apply|application)(?:[\/?#-]|$)/i;
async function focusPage(value, company) {
  let want = null;
  if (value) { try { want = new URL(String(value)); } catch { throw new Error("Mini Muse can only focus a valid http(s) URL."); } }
  const name = squash(company).length >= 3 ? squash(company) : "";
  const tabs = (await chrome.tabs.query({})).filter(isTarget);
  // No job named: the most recent tab that is a job site by its address, never
  // just the last tab the user looked at (often GitHub, email, a doc).
  if (!want && !name) {
    const jobSite = recentFirst(tabs.filter(t => JOB_SITE.test(t.url || "")))[0];
    if (!jobSite) throw new Error("No open tab is a job application or careers page.");
    lastTargetTabId = jobSite.id;
    return { focused: jobSite.url, tabId: jobSite.id, opened: false };
  }
  const parts = t => { try { const u = new URL(t.url); return [u.hostname, u.pathname.replace(/\/$/, "")]; } catch { return ["", ""]; } };
  const samePage = t => { if (!want) return false; const [h, p] = parts(t); return h === want.hostname && p.startsWith(want.pathname.replace(/\/$/, "")) && (p.length > 1 || want.pathname.length <= 1); };
  const named = t => !!name && squash(`${t.title} ${t.url}`).includes(name);
  const isJob = t => samePage(t) || named(t);
  const recent = list => list.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  const current = tabs.find(t => t.id === lastTargetTabId);
  if (current && (isJob(current) || tabs.some(o => o.id === current.openerTabId && isJob(o)))) return { focused: current.url, tabId: current.id, opened: false };
  const match = recent(tabs.filter(samePage)) || recent(tabs.filter(named));
  if (match) { lastTargetTabId = match.id; return { focused: match.url, tabId: match.id, opened: false }; }
  if (want) return { ...(await openPage(want.toString())), focused: want.toString() };
  throw new Error(`No open tab shows the ${company} job, and there's no link for it.`);
}

async function openPage(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error("Mini Muse can only open a valid http(s) URL."); }
  if (!/^https?:$/i.test(url.protocol)) throw new Error("Mini Muse can only open http(s) URLs.");
  // A tab already showing this page (same site and path; ?jr_id=… and the like
  // don't matter) is reused, not opened again: Dec 16, Conviva's form opened in
  // a second tab while the first, half filled, stayed open. Tabs never expire.
  const page = u => { try { const x = new URL(u); return `${x.hostname}${x.pathname.replace(/\/+$/, "")}`.toLowerCase(); } catch { return ""; } };
  const same = recentFirst((await chrome.tabs.query({})).filter(t => isTarget(t) && page(t.url) === page(url.toString())))[0];
  if (same) {
    await chrome.tabs.update(same.id, { active: true }).catch(() => {});
    lastTargetTabId = same.id;
    return { opened: same.url, tabId: same.id, reused: true };
  }
  const tab = await chrome.tabs.create({ url: url.toString(), active: true });
  lastTargetTabId = tab.id;
  return { opened: url.toString(), tabId: tab.id };
}

const isMuseTab = tab => {
  try { return MUSE_ORIGINS.has(new URL(tab.url || "").origin); } catch { return false; }
};

// Chat, AI and email apps are never the page to fill, even if the user was just
// there (pasting Mini Muse's reply into Claude made Claude's chat the target).
const NEVER = /(?:^|\.)(?:claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com|mail\.google\.com|outlook\.(?:live|office|office365)\.com|perplexity\.ai|copilot\.microsoft\.com|meta\.ai|x\.com|twitter\.com|facebook\.com|instagram\.com|threads\.net|reddit\.com|youtube\.com|tiktok\.com|discord\.com|slack\.com|web\.whatsapp\.com|messenger\.com|web\.telegram\.org)$/i;
const isTarget = tab => {
  if (!tab || isMuseTab(tab) || !/^https?:/i.test(tab.url || "")) return false;
  try { return !NEVER.test(new URL(tab.url).hostname); } catch { return false; }
};
