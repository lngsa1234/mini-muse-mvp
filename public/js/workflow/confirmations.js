/*
 * After an application is sent, look for the company's email: 2, 5, 15 and 60
 * minutes later, and when the user opens or comes back to Mini Muse. The check
 * itself runs on the server (server/agent/workflows/apply/watch-mail.js); it
 * needs this tab because the Google sign-in lives in this browser.
 */
import { state, rt, isOn } from "../core/state.js";
import { adopt } from "../core/storage.js";
import { checkConfirmations } from "../core/api.js";
import { reloadLists } from "../agent/run.js";
import { renderChat } from "../features/chat/chat.js";

const MIN = 60_000, MARKS = [2, 5, 15, 60].map(m => m * MIN), BACK_AFTER = 5 * MIN;
const apps = s => [...(s.jobs || []), ...(s.plans || []).flatMap(g => g.applications || [])];

// Is a check due? Pure. lastAt: when the last one ran (0: none since opening).
export function checkDue(s, lastAt, now, { back = false } = {}) {
  const list = apps(s);
  if (back || !lastAt) return now - lastAt >= BACK_AFTER && list.some(a => a.confirmation === "pending" || ["saved", "drafted"].includes(a.status));
  return list.some(a => a.confirmation === "pending" && a.submitted_at && MARKS.some(m => { const at = Date.parse(a.submitted_at) + m; return at <= now && lastAt < at; }));
}

let lastAt = 0, running = false;
async function check(opts) {
  if (running || rt.busy || !rt.sample || !isOn("mail") || !checkDue(state, lastAt, Date.now(), opts)) return;
  running = true; const before = lastAt; lastAt = Date.now();
  try {
    const out = await checkConfirmations();
    if (out.busy) lastAt = before;
    if (out.jobs) adopt({ jobs: out.jobs });
    for (const m of out.notes || []) if (!state.chat.some(x => x.id === m.id)) state.chat.push(m);
    if (out.notes?.length) renderChat();
    if (out.changed) await reloadLists(["plans"]);
  } catch (_) { /* offline or signed out: the next check tries again */ }
  finally { running = false; }
}

export function initConfirmations() {
  setInterval(() => check(), MIN);
  setTimeout(() => check(), 8_000); // shortly after the app opens
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check({ back: true }); });
}
