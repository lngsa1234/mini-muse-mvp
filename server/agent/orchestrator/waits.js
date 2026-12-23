/*
 * A turn waiting for the user: approval cards (from any device), and tools that
 * run in their browser. Also Stop, and how long a turn may take.
 */
// An approval card waits this long for an answer (from any device). Keep it under
// the platform's function time limit (vercel.json gives api/agent.js 300s).
export const APPROVAL_TIMEOUT_MS = Number(process.env.AGENT_APPROVAL_TIMEOUT_MS) || 4 * 60_000;
// A turn pauses for a still-open card at this point, leaving time to save before
// the function is stopped at 300s.
export const TURN_BUDGET_MS = Number(process.env.AGENT_TURN_BUDGET_MS) || 270_000;
export const CLIENT_TOOL_TIMEOUT_MS = 45_000;    // the Chrome bridge itself gives up after 12s (+2s page load)
// A live turn quiet for longer than this is dead: Vercel stops api/agent.js
// after 300s (vercel.json), so nothing can still be running after 330s.
export const BUSY_WINDOW_MS = 330_000;
export const POLL_MS = 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const cancelled = () => Object.assign(new Error("cancelled"), { code: "cancelled" });
export const parked = () => Object.assign(new Error("parked"), { code: "parked" });
export const parkId = actId => "park_" + actId;
/* ---------- answers from the browser, shared within one server process ---------- */
const localWaiters = new Map(); // waitId -> resolve(response)
export const running = new Map();      // messageId -> AbortController (turns running in this process)
// POST /api/agent/answer: record the answer; wake the turn if it runs in this process.
export async function answerWait(store, userId, waitId, response) {
  const ok = await store.answerWait(userId, String(waitId), response);
  if (ok) localWaiters.get(String(waitId))?.(response);
  return ok;
}
// POST /api/agent/cancel: the Stop button, from any device.
export async function cancelTurn(store, userId, messageId) {
  const id = String(messageId);
  running.get(id)?.abort();
  const wid = "cancel_" + id;
  try { await store.createWait(userId, { id: wid, messageId: id, kind: "cancel", request: {} }); } catch (_) {}
  await store.answerWait(userId, wid, { cancel: true });
  // A turn the platform already stopped never sees the cancel: close it here so
  // Stop always frees the chat. (A turn that is still running saves its own
  // final state over this when it stops.)
  const m = await store.getMessage(userId, id).catch(() => null);
  if (m?.live) {
    m.live = false; delete m.status;
    for (const a of m.acts || []) if (a.approval === "pending") { a.approval = "expired"; a.label = "No answer: " + (a.card?.summary || "request"); }
    if (!String(m.text || "").trim()) m.text = "Stopped.";
    await store.saveMessage(userId, m).catch(() => {});
  }
  return true;
}
// Wait for an agent_waits row to be answered: in-process fast path + DB polling
// (the answer may arrive at another server instance). Resolves the response, or
// null on timeout / cancel.
export async function waitFor(store, userId, waitId, { timeoutMs, signal, pollMs = POLL_MS }) {
  const deadline = Date.now() + timeoutMs;
  let wake;
  const woken = new Promise(r => { wake = r; localWaiters.set(waitId, r); });
  const onAbort = () => wake(null);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (Date.now() < deadline && !signal?.aborted) {
      const w = await store.getWait(userId, waitId);
      if (w?.status === "answered") return w.response;
      if (w?.status === "expired") return null;
      const fast = await Promise.race([woken, sleep(Math.min(pollMs, Math.max(0, deadline - Date.now()))).then(() => undefined)]);
      if (fast !== undefined) return fast;
    }
    return null;
  } finally {
    localWaiters.delete(waitId);
    signal?.removeEventListener("abort", onAbort);
  }
}

/* ---------- approval cards ---------- */
// ask(tool, card, call) -> true, false, or null when nobody answered. Pauses the
// turn, with the card still open, when the turn runs out of time first.
export function makeAsk({ store, userId, msg, resume, act, audit, phase, show, persist, signal, T, startedAt }) {
  return async function ask(tool, card, call) {
    // The follow-up turn re-runs the tool; its first card was already answered.
    if (resume && !resume.used && resume.tool === tool) {
      resume.used = true;
      act(tool, (resume.answer ? "Approved: " : "Declined: ") + card.summary, { approval: resume.answer ? "approved" : "declined" });
      await audit("approval", { [tool]: card.summary }, resume.answer ? "approved" : "declined", "you");
      return resume.answer;
    }
    phase("waiting"); msg.status = "Waiting for your approval…";
    const until = Date.now() + T.approval;
    const a = act(tool, "", { approval: "pending", card });
    await store.createWait(userId, { id: a.id, messageId: msg.id, kind: "approval", request: { tool, card } });
    await persist();
    const left = startedAt + T.turn - Date.now();
    const res = await waitFor(store, userId, a.id, { timeoutMs: Math.max(0, Math.min(T.approval, left)), signal, pollMs: T.poll });
    if (!res && !signal.aborted && call && Date.now() < until) {
      // The turn is out of time but the card isn't: pause with the card open.
      await store.createWait(userId, { id: parkId(a.id), messageId: msg.id, kind: "park", request: { tool, card, call, until } });
      a.parked = true; a.until = until;
      throw parked();
    }
    if (!res) await store.expireWait(userId, a.id).catch(() => {});
    const ok = res ? res.answer === true : null;
    a.approval = ok === true ? "approved" : ok === null ? "expired" : "declined";
    a.label = (ok === true ? "Approved: " : ok === null ? "No answer: " : "Declined: ") + card.summary;
    await audit("approval", { [tool]: card.summary }, a.approval, "you");
    phase("tool"); msg.status = "Thinking…"; show(); await persist();
    if (signal.aborted) throw cancelled();
    return ok;
  }
}
