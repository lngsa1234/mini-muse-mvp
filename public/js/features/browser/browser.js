// Chrome extension bridge. The server agent can't reach the extension, so it
// asks this page to run the browser_* tools (server/agent/tools/browser.js
// defines them and asks for approvals; agent/run.js calls runBrowserTool on a
// client_tool event). The extension is optional.

// muse-bridge.js marks the page when the extension is running in this tab.
const noBridge = () => location.hostname !== "mini-muse-project.vercel.app" && location.hostname !== "localhost"
  ? `Mini Muse Browser Bridge did not respond: the extension only works on https://mini-muse-project.vercel.app, and this tab is ${location.host}.`
  : document.documentElement.dataset.museBridge
    ? "Mini Muse Browser Bridge is installed but did not respond — reload this Mini Muse tab, or reload the extension at chrome://extensions."
    : "Mini Muse Browser Bridge did not respond: the Chrome extension isn't installed or enabled in this Chrome profile, or it was added after this tab opened — reload this Mini Muse tab.";

const request = (request, ms = 12_000) => new Promise((resolve, reject) => {
  const id = crypto.randomUUID();
  const timer = setTimeout(() => { cleanup(); reject(new Error(noBridge() + " Don't retry browser tools this turn. To read a page use web_open; to find openings use jobs_search or web_search. Only filling in an application form needs the extension.")); }, ms);
  const receive = event => {
    if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== "mini-muse-extension" || event.data.id !== id) return;
    cleanup(); event.data.error ? reject(new Error(event.data.error)) : resolve(event.data.result);
  };
  const cleanup = () => { clearTimeout(timer); window.removeEventListener("message", receive); };
  window.addEventListener("message", receive);
  window.postMessage({ source: "mini-muse", id, request }, window.location.origin);
});

export const fillWait = n => Math.min(40_000, 12_000 + 2_500 * n);

const RUN = {
  // Waits briefly for the page to load before returning.
  browser_open: async ({ url }) => { const out = await request({ type: "open", url: String(url) }); await new Promise(r => setTimeout(r, 2000)); return out; },
  browser_snapshot: () => request({ type: "snapshot" }),
  browser_focus: ({ url, company }) => request({ type: "focus", url: url ? String(url) : "", company: company ? String(company) : "" }),
  // Listing every dropdown's choices can be slow, above all when the form is in
  // a frame or its tab is in the background (Samsara gave up at 12s, Dec 23).
  browser_fields: () => request({ type: "fields" }, 40_000),
  // Dropdowns and type-and-pick fields take a few seconds each: Motive's form
  // took 12.6s and the page gave up at 12 (Dec 21). Stays under the server's 45s.
  // slow: a location or school box, where a background tab can need longer.
  browser_fill: ({ fields, slow }) => { const list = Array.isArray(fields) ? fields : []; return request({ type: "fill", fields: list }, slow ? 40_000 : fillWait(list.length)); },
  // The server only sends this after the user approved the click.
  browser_click: ({ selector, watch }) => request({ type: "click", selector: String(selector), watch: !!watch }),
  // What a click would do (opens the application vs sends it), asked before the click.
  browser_describe: ({ selector }) => request({ type: "describe", selector: String(selector) }),
  browser_upload: ({ selector, name, mime, base64 }) => request({ type: "upload", selector: String(selector), name: String(name), mime: String(mime), base64: String(base64) })
};

// The extension version this app's form filling needs. An unpacked extension
// doesn't update itself: after a pull, Chrome keeps running the old copy until
// it's reloaded (Dec 16, Conviva: 0.9.0 read every picked dropdown as empty).
export const NEEDS_BRIDGE = "0.9.2";
const older = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };
export function bridgeOutdated(version = document.documentElement.dataset.museBridge) {
  return version && older(version, NEEDS_BRIDGE)
    ? `The Mini Muse Browser Bridge in this Chrome is version ${version}, and form filling needs ${NEEDS_BRIDGE} or newer. Update the chrome-extension folder (git pull), open chrome://extensions, press the reload arrow on Mini Muse Browser Bridge, then reload this tab. Don't retry browser tools this turn.`
    : "";
}

export async function runBrowserTool(name, input) {
  const fn = RUN[name];
  if (!fn) throw new Error("This page can't run " + name);
  const outdated = bridgeOutdated();
  if (outdated) throw new Error(outdated);
  return fn(input || {});
}
