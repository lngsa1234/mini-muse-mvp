// "Uncaught Error: Select a normal website tab before using browser tools."
// The bridge remembered chrome://extensions (just visited to install it) as
// the tab to work in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

async function loadBackground(tabs, frames = {}) {
  const listeners = {};
  const on = k => ({ addListener: f => { listeners[k] = f; } });
  globalThis.chrome = {
    tabs: { onActivated: on("activated"), onCreated: on("created"), get: async id => { const t = tabs.find(t => t.id === id); if (!t) throw new Error("No tab"); return t; }, query: async () => tabs, sendMessage: async (id, m) => ({ tab: id, type: m.request.type }), create: async () => ({ id: 99 }), reload: async () => {} },
    runtime: { onMessage: on("message"), onInstalled: on("installed") },
    permissions: { contains: async () => true },
    // Frame 0 is the page; frames lists extra frames' answers by type.
    scripting: { executeScript: async ({ target, func, args }) => {
      if (!func) return [];
      const [type, arg] = args;
      const pages = { 0: { tab: target.tabId, type }, ...(frames[type] || {}) };
      const ids = target.frameIds || Object.keys(pages).map(Number);
      return ids.map(id => ({ frameId: id, result: { ok: typeof pages[id] === "function" ? pages[id](arg) : pages[id] } }));
    } }
  };
  const src = readFileSync(new URL("../chrome-extension/background.js", import.meta.url), "utf8");
  await import("data:text/javascript," + encodeURIComponent(src + `\n//${Math.random()}`));
  const ask = request => listeners.message({ type: "mini-muse:browser-request", request }, { origin: "https://mini-muse-project.vercel.app" });
  return { listeners, ask };
}

test("Chrome's own pages are skipped; the bridge uses the last website tab", async () => {
  const tabs = [
    { id: 1, url: "https://jobs.parallelpartners.example/apply", lastAccessed: 10 },
    { id: 2, url: "chrome://extensions/", lastAccessed: 20 },
    { id: 3, url: "https://mini-muse-project.vercel.app/", lastAccessed: 30 }
  ];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 1 });
  await listeners.activated({ tabId: 2 });
  await listeners.activated({ tabId: 3 });
  assert.deepEqual(await ask({ type: "describe", selector: "#x" }), { tab: 1, type: "describe" });
});

test("a closed remembered tab falls back to the most recent website tab", async () => {
  const tabs = [{ id: 5, url: "https://boards.greenhouse.io/x/jobs/1", lastAccessed: 5 }, { id: 6, url: "chrome://newtab/", lastAccessed: 50 }];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 5 });
  tabs.splice(0, 1, { id: 7, url: "https://jobs.lever.co/y/2", lastAccessed: 40 });
  assert.deepEqual(await ask({ type: "describe", selector: "#x" }), { tab: 7, type: "describe" });
});

test("no website tab open: says to open the application", async () => {
  const { ask } = await loadBackground([{ id: 2, url: "chrome://extensions/" }]);
  await assert.rejects(ask({ type: "snapshot" }), /Open the job application in a Chrome tab/);
});

test("a form embedded in a frame is read and filled there", async () => {
  const tabs = [{ id: 1, url: "https://parallelpartners.example/careers/ai-pm", lastAccessed: 10 }];
  const filled = [];
  const { ask } = await loadBackground(tabs, {
    fields: { 0: { title: "Careers", url: tabs[0].url, fields: [{ selector: "#q", label: "Search", type: "text" }] }, 4: { url: "https://boards.greenhouse.io/embed/job_app", fields: [{ selector: "#first_name", label: "First Name", type: "text" }] } },
    fill: { 4: list => { filled.push(...list); return { filled: list.map(f => f.selector), skipped: [] }; } }
  });
  const out = await ask({ type: "fields" });
  assert.deepEqual(out.fields.map(f => f.selector), ["#q", "frame:4 #first_name"]);
  const done = await ask({ type: "fill", fields: [{ selector: "frame:4 #first_name", value: "Ling" }] });
  assert.deepEqual(filled, [{ selector: "#first_name", value: "Ling" }]);
  assert.deepEqual(done.filled, ["frame:4 #first_name"]);
});

test("Apply opening a new tab moves the bridge to it", async () => {
  const tabs = [{ id: 1, url: "https://parallelpartners.example/jobs/1", lastAccessed: 10 }, { id: 3, url: "https://mini-muse-project.vercel.app/", lastAccessed: 30 }];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 1 });
  tabs.push({ id: 8, url: "https://jobs.ashbyhq.com/pp/apply", lastAccessed: 5, openerTabId: 1 });
  listeners.created({ id: 8, openerTabId: 1 });
  assert.deepEqual(await ask({ type: "describe", selector: "#x" }), { tab: 8, type: "describe" });
});

test("a chat app is never the target, even if the user was just there", async () => {
  const tabs = [
    { id: 1, url: "https://jobs.parallelpartners.example/tpm", lastAccessed: 10 },
    { id: 2, url: "https://claude.ai/chat/abc", lastAccessed: 40 },
    { id: 3, url: "https://mail.google.com/mail/u/0/", lastAccessed: 30 }
  ];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 1 });
  await listeners.activated({ tabId: 2 });
  await listeners.activated({ tabId: 3 });
  assert.deepEqual(await ask({ type: "describe", selector: "#x" }), { tab: 1, type: "describe" });
});

test("focus works in the job's tab, keeps an Apply tab opened from it, else opens the job", async () => {
  const tabs = [
    { id: 1, url: "https://careers.parallelpartners.example/jobs/42", lastAccessed: 10 },
    { id: 2, url: "https://news.example/today", lastAccessed: 50 }
  ];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 2 });
  assert.deepEqual(await ask({ type: "focus", url: "https://careers.parallelpartners.example/jobs/42" }), { focused: tabs[0].url, tabId: 1, opened: false });
  assert.deepEqual(await ask({ type: "describe", selector: "#x" }), { tab: 1, type: "describe" });
  // Apply opened the form on Greenhouse in a new tab: focusing the job keeps it.
  tabs.push({ id: 7, url: "https://boards.greenhouse.io/pp/jobs/42/apply", openerTabId: 1, lastAccessed: 60 });
  listeners.created({ id: 7, openerTabId: 1 });
  assert.equal((await ask({ type: "focus", url: "https://careers.parallelpartners.example/jobs/42" })).tabId, 7);
  // Not open anywhere: open it.
  assert.equal((await ask({ type: "focus", url: "https://jobs.lever.co/other/9" })).opened, "https://jobs.lever.co/other/9");
});

test("focus by company: a tab naming the company counts; another job on the same site doesn't", async () => {
  const tabs = [
    { id: 1, url: "https://www.linkedin.com/jobs/view/222", title: "Staff Engineer | Acme | LinkedIn", lastAccessed: 50 },
    { id: 2, url: "https://job-boards.greenhouse.io/toast/jobs/7", title: "Job Application for Senior PM at Toast", lastAccessed: 10 }
  ];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 1 });
  assert.equal((await ask({ type: "focus", url: "https://www.linkedin.com/jobs/view/111", company: "Toast" })).tabId, 2);
  assert.equal((await ask({ type: "focus", url: "", company: "Toast" })).tabId, 2);
  await assert.rejects(ask({ type: "focus", url: "", company: "Figma" }), /No open tab shows the Figma job/);
  // Not open and only a link: open it.
  assert.equal((await ask({ type: "focus", url: "https://www.linkedin.com/jobs/view/333", company: "Figma" })).opened, "https://www.linkedin.com/jobs/view/333");
});

// Dec 16: Conviva's form opened in a second tab while the first, half filled,
// was still open. Opening a page that a tab already shows reuses that tab.
test("opening a page that a tab already shows reuses that tab (query string aside)", async () => {
  const tabs = [
    { id: 4, url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003?jr_id=6b0488d64c822a415e671cc5", lastAccessed: 10 },
    { id: 5, url: "https://mini-muse-project.vercel.app/", lastAccessed: 20 }
  ];
  const created = [], activated = [];
  const { ask } = await loadBackground(tabs);
  chrome.tabs.create = async o => { created.push(o.url); return { id: 99, url: o.url }; };
  chrome.tabs.update = async (id, o) => { activated.push([id, o.active]); return tabs.find(t => t.id === id); };
  const again = await ask({ type: "open", url: "https://job-boards.greenhouse.io/conviva/jobs/8214282003" });
  assert.equal(again.tabId, 4);
  assert.equal(again.reused, true);
  assert.deepEqual(created, []);
  assert.deepEqual(activated, [[4, true]]);
  const other = await ask({ type: "open", url: "https://job-boards.greenhouse.io/conviva/jobs/999" });
  assert.equal(other.tabId, 99, "another job still gets its own tab");
  assert.deepEqual(created, ["https://job-boards.greenhouse.io/conviva/jobs/999"]);
});
