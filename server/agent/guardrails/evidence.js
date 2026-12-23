/*
 * Proof that something happened this turn. A step or an application changes
 * status only when a tool really did it, never because the model says so.
 */

export const MAIL_TOOLS = new Set(["mail_search", "mail_read"]);
export const ranThisTurn = (h, names) => h.turnActions().find(a => names.has(a.tool)) || null;
export const approvedSubmit = h => h.turnActions().find(a => a.tool === "browser_click" && a.approval === "approved" && /submit|apply|send/i.test(a.card?.summary || "")) || null;
// Every job scored this turn: score_fit calls and the jobs find_jobs scored.
// rank_jobs and track_application (the save rule) read this.
export const scoredThisTurn = acts => acts.flatMap(a =>
  a.tool === "score_fit" && a.verdict ? [a] : a.tool === "find_jobs" && Array.isArray(a.scored) ? a.scored.map(s => ({ tool: "score_fit", ...s })) : []);
