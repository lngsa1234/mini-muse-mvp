import { guidanceRules } from "../tools/index.js";
import { SAFETY_RULES } from "../../../public/js/agent/policy.js";
import { withoutNotConnected } from "../guardrails/claims.js";
import { goalContext } from "../../../public/js/features/goals/model.js";
import { ideaTitle, ideaStatus } from "../../../public/js/features/ideas/model.js";
import { CHECKIN } from "../../../public/js/workflow/checkin-prompt.js";
import { CONNECTORS, isOn, needsAsk } from "../guardrails/permissions.js";

/*
 * The system prompt Muse reads every turn, and the chat history sent with it.
 * Built on the server from the user's saved data (ADR-0009), so every device
 * gets the same Muse. "How you work" is each feature's `guidance`
 * (server/agent/tools/*) followed by the general rules below.
 */

export const HISTORY_TURNS = 18;

const GENERAL_RULES = [
  `Some actions need the user's approval. If they decline, accept it and ask what to change. Never claim something happened unless the tool result says it did. Approved Gmail messages are really sent from the user's account.`,
  ...SAFETY_RULES
];

// The user's local date and time (the server runs in another time zone).
export function localNow(now, tz) {
  const opts = { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" };
  try {
    return { text: now.toLocaleString("en-US", { ...opts, timeZone: tz }), iso: now.toLocaleDateString("en-CA", { timeZone: tz }), tz };
  } catch (_) {
    return { text: now.toLocaleString("en-US", { ...opts, timeZone: "UTC" }), iso: now.toISOString().slice(0, 10), tz: "UTC" };
  }
}

// The rules for this user right now. A rule about what to say when Gmail
// isn't connected is left out while it is connected: with it in the prompt,
// gpt-4o-mini replied "Gmail isn't connected, so I can't check" and searched
// nothing, though the list above said CONNECTED (Dec 15 in the app; Dec 16 in
// all three Gmail golden cases).
export function rulesFor(ctx) {
  const gmailOn = isOn(ctx, "mail");
  return [...guidanceRules(), ...GENERAL_RULES].filter(r => !(gmailOn && /^If Gmail isn't connected\b/i.test(r)));
}

// ctx: { data (user_state), googleConnected, tz, now() } ; ideas, goals: lists from the repo.
export function instructions(ctx, ideas, goals) {
  const now = localNow(ctx.now(), ctx.tz);
  const mem = (ctx.data.memory || []).map(f => "- " + f.fact).join("\n") || "(empty)";
  const ideaLines = ideas.filter(i => ideaStatus(i) !== "dismissed").map(i => `- ${i.id}: ${ideaTitle(i)} [${ideaStatus(i)}]${i.goalId ? " (became goal " + i.goalId + ")" : ""}`).join("\n") || "(none)";
  const goalLines = goals.map(p => goalContext(p, ctx.now())).join("\n") || "(none)";
  const conns = Object.entries(CONNECTORS).map(([k, c]) => `- ${c.name}: ${isOn(ctx, k) ? "CONNECTED" + (needsAsk(ctx, k) ? " (changes need the user's approval)" : " (changes allowed without asking)") : "not connected"}`).join("\n")
    + "\n(This list is how things are right now. If an earlier message in the chat says otherwise, it's out of date. Never say a CONNECTED app isn't connected.)";
  const rules = rulesFor(ctx).map((r, i) => `${i + 1}. ${r}`).join("\n");
  return `You are Mini Muse, a personal AI agent (a classroom replica of Meta's Muse). You don't just answer questions; you get things done using your tools.

Current date and time: ${now.text} (${now.tz}). Today's ISO date: ${now.iso}.

The app has five pages: Main Chat (this conversation), Ideas, Goals, Library, and Connectors.

Connectors (services the user chose to connect; you only have tools for connected ones):
${conns}

How you work:
${rules}

What you remember about the user:
${mem}

Ideas:
${ideaLines}

Goals:
${goalLines}`;
}

// Saved chat -> OpenAI messages. `chat` excludes the assistant message being written.
// opts.gmailOn: Gmail works now, so earlier "Gmail isn't connected" lines are
// stale; they're removed from history so the model can't copy them.
export function buildMessages(system, chat, opts = {}) {
  if (opts.gmailOn) chat = (chat || []).map(m => m.role === "assistant" && /connect/i.test(m.text || "") ? { ...m, text: withoutNotConnected(m.text) } : m);
  const out = [{ role: "system", content: system }];
  let n = 0;
  const push = (role, content) => {
    const last = out[out.length - 1];
    if (last.role === role && out.length > 1 && !last.tool_calls && typeof last.content === "string") last.content += "\n\n" + content; else out.push({ role, content });
  };
  for (const m of chat.slice(-HISTORY_TURNS)) {
    if (m.role === "checkin") { push("user", CHECKIN); continue; }
    if (m.role === "user") { if (m.text) push("user", m.text); continue; }
    if (out.length === 1) continue;  // never lead with an assistant turn
    // Past actions go in as real tool calls and results, not as text. Written as
    // "(Actions taken: tailor_resume: …)" after the reply, the model learned to
    // type that line itself and call nothing ("Please hold on while I prepare
    // the document" with no tool run).
    const acts = (m.acts || []).filter(a => a.tool);
    if (acts.length) {
      const calls = acts.map((a, i) => ({ id: `past_${n}_${i}`, type: "function", function: { name: String(a.tool).replace(/[^\w-]/g, "_").slice(0, 64), arguments: "{}" } }));
      out.push({ role: "assistant", content: null, tool_calls: calls });
      acts.forEach((a, i) => out.push({ role: "tool", tool_call_id: calls[i].id, content: actResult(a) }));
      n++;
    }
    if ((m.text || "").trim()) push("assistant", m.text);
  }
  if (out.length === 1) out.push({ role: "user", content: "Hello" });
  return out;
}

// What a past tool call returned, as far as the saved chat knows.
function actResult(a) {
  if (a.approval === "pending") return "Waiting for the user's approval.";
  if (a.approval === "declined") return "The user declined. " + (a.label || "");
  return (a.label || "Done.") + (a.error ? ` (failed: ${a.error})` : "");
}
