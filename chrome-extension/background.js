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
  let origin = sender.origin;
  if (!origin && sender.url) { try { origin = new URL(sender.url).origin; } catch {} }
  if (message?.type !== "mini-muse:browser-request" || !MUSE_ORIGINS.has(origin)) return;
  return dispatch(message.request);
});

async function dispatch(request) {
  if (request?.type === "open") return openPage(request.url);
  // The remembered tab may be closed or have moved to a Chrome page: fall back
  // to the most recently used website tab.
  let tab = lastTargetTabId ? await chrome.tabs.get(lastTargetTabId).catch(() => null) : null;
  if (!isTarget(tab)) { lastTargetTabId = await findRecentTarget(); tab = lastTargetTabId ? await chrome.tabs.get(lastTargetTabId).catch(() => null) : null; }
  if (!isTarget(tab)) throw new Error("Open the job application in a Chrome tab (a normal website, not a Chrome page), then return to Mini Muse.");
  const origin = new URL(tab.url).origin + "/*";
  if (!(await chrome.permissions.contains({ origins: [origin] }))) {
    throw new Error("Browser access for this website is not enabled. Open the Mini Muse extension and allow browser control, then retry.");
  }
  await chrome.scripting.executeScript({ target: { tabId: lastTargetTabId }, files: ["target.js"] });
  return chrome.tabs.sendMessage(lastTargetTabId, { type: "mini-muse:tab-request", request });
}

async function findRecentTarget() {
  const tabs = await chrome.tabs.query({});
  const target = tabs
    .filter(isTarget)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  return target?.id || null;
}

async function openPage(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error("Mini Muse can only open a valid http(s) URL."); }
  if (!/^https?:$/i.test(url.protocol)) throw new Error("Mini Muse can only open http(s) URLs.");
  const tab = await chrome.tabs.create({ url: url.toString(), active: true });
  lastTargetTabId = tab.id;
  return { opened: url.toString(), tabId: tab.id };
}

const isMuseTab = tab => {
  try { return MUSE_ORIGINS.has(new URL(tab.url || "").origin); } catch { return false; }
};

const isTarget = tab => !!tab && !isMuseTab(tab) && /^https?:/i.test(tab.url || "");
