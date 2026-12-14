// "Uncaught Error: Select a normal website tab before using browser tools."
// The bridge remembered chrome://extensions (just visited to install it) as
// the tab to work in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

async function loadBackground(tabs) {
  const listeners = {};
  const on = k => ({ addListener: f => { listeners[k] = f; } });
  globalThis.chrome = {
    tabs: { onActivated: on("activated"), get: async id => { const t = tabs.find(t => t.id === id); if (!t) throw new Error("No tab"); return t; }, query: async () => tabs, sendMessage: async (id, m) => ({ tab: id, type: m.request.type }), create: async () => ({ id: 99 }), reload: async () => {} },
    runtime: { onMessage: on("message"), onInstalled: on("installed") },
    permissions: { contains: async () => true },
    scripting: { executeScript: async () => {} }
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
  assert.deepEqual(await ask({ type: "snapshot" }), { tab: 1, type: "snapshot" });
});

test("a closed remembered tab falls back to the most recent website tab", async () => {
  const tabs = [{ id: 5, url: "https://boards.greenhouse.io/x/jobs/1", lastAccessed: 5 }, { id: 6, url: "chrome://newtab/", lastAccessed: 50 }];
  const { listeners, ask } = await loadBackground(tabs);
  await listeners.activated({ tabId: 5 });
  tabs.splice(0, 1, { id: 7, url: "https://jobs.lever.co/y/2", lastAccessed: 40 });
  assert.deepEqual(await ask({ type: "fields" }), { tab: 7, type: "fields" });
});

test("no website tab open: says to open the application", async () => {
  const { ask } = await loadBackground([{ id: 2, url: "chrome://extensions/" }]);
  await assert.rejects(ask({ type: "snapshot" }), /Open the job application in a Chrome tab/);
});
