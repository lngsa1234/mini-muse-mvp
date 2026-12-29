/*
 * Server-side model calls for the agent runtime (ADR-0009).
 * ---------------------------------------------------------------------------
 * Same upstream request as the /api/llm proxy (server/agent/model/proxy.js pins the model
 * from the tier), but called from the server, so the browser never sees the
 * conversation-building or the tool loop.
 *
 *   makeLlm({ env, fetchImpl }) -> { chat(body, { signal, onText }), json(prompt, { tier }) }
 *
 * chat() streams one model turn and returns { text, toolUses, assistantMessage,
 * stopReason, usage }. Tests pass a fake in place of makeLlm().
 */
import { buildUpstreamRequest } from "./proxy.js";
import { routeModel } from "./routing.js";
import { startChildSpan } from "../../observe/trace-node.js";
import { SPAN_KIND, capContent, capMessages } from "../../observe/trace-core.js";

export const MAX_TOKENS = 2048;

export class LlmError extends Error {
  constructor(message, code, status) { super(message); this.code = code; this.status = status; }
}

// Map an upstream failure to the codes the browser already knows (public/js/agent/errors.js).
export function errorCode(status, message = "") {
  if (status === 503) return "sampling_disabled";
  if (status === 401) return "session_expired";
  if (status === 403) return "not_granted";
  if (status === 429) return /credit|quota|billing/i.test(message) ? "no_credits" : "rate_limited";
  if (status === 400 && /too long|max.*token|exceed|context length/i.test(message)) return "prompt_too_large";
  if (status === 400) return "refused";
  return "upstream_error";
}

async function upstreamError(res) {
  let payload = null;
  try { payload = await res.json(); } catch (_) {}
  const msg = payload?.error?.message || payload?.message || `OpenAI request failed (${res.status})`;
  return new LlmError(msg, errorCode(res.status, msg), res.status);
}

const cancelled = () => Object.assign(new Error("cancelled"), { code: "cancelled" });

// Parse an OpenAI chat-completions SSE stream into text + tool calls.
export async function readStream(body, onText) {
  const dec = new TextDecoder();
  let buf = "", text = "", stopReason = null, usage = null;
  const calls = [];
  const handle = evt => {
    if (evt.error) throw new LlmError(evt.error.message || "stream error", "upstream_error");
    if (evt.usage) usage = evt.usage;
    const choice = evt.choices && evt.choices[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (delta.content) { text += delta.content; if (onText) try { onText(text); } catch (_) {} }
    for (const call of delta.tool_calls || []) {
      const cur = calls[call.index] ||= { id: "", name: "", arguments: "" };
      if (call.id) cur.id = call.id;
      if (call.function?.name) cur.name = call.function.name;
      if (call.function?.arguments) cur.arguments += call.function.arguments;
    }
    if (choice.finish_reason) stopReason = choice.finish_reason;
  };
  for await (const chunk of body) {
    buf += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
    let sep;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, sep); buf = buf.slice(sep + 2);
      const line = raw.split("\n").find(l => l.startsWith("data:"));
      if (!line) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let evt; try { evt = JSON.parse(data); } catch (_) { continue; }
      handle(evt);
    }
  }
  const ordered = calls.filter(Boolean);
  const toolUses = ordered.map(c => { let input = {}; try { input = c.arguments ? JSON.parse(c.arguments) : {}; } catch (_) {} return { id: c.id, name: c.name, input }; });
  const assistantMessage = {
    role: "assistant",
    content: text || null,
    ...(ordered.length ? { tool_calls: ordered.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {})
  };
  return { text, toolUses, assistantMessage, stopReason, usage };
}

function parseJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  let raw = (fenced ? fenced[1] : text).trim();
  if (raw[0] !== "[" && raw[0] !== "{") { const m = raw.match(/[\[{][\s\S]*[\]}]/); if (m) raw = m[0]; }
  try { return JSON.parse(raw); } catch (_) { throw new LlmError("The model didn't return valid JSON.", "invalid_json"); }
}

export function makeLlm({ env = process.env, fetchImpl = fetch } = {}) {
  async function post(body, signal) {
    const up = buildUpstreamRequest(body, env);
    if (up.error) throw new LlmError(up.error.body.message, up.error.body.code === "no_api_key" ? "sampling_disabled" : "upstream_error", up.error.status);
    try {
      const res = await fetchImpl(up.url, { ...up.init, signal });
      if (!res.ok) throw await upstreamError(res);
      return res;
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) throw cancelled();
      if (e instanceof LlmError) throw e;
      throw new LlmError("Could not reach the OpenAI API.", "upstream_unreachable", 502);
    }
  }

  return {
    // One streamed model turn. body: { tier, messages, tools }.
    async chat(body, { signal, onText, step = 0 } = {}) {
      const span = startChildSpan("gen_ai.chat", { kind: SPAN_KIND.LLM });
      span?.set({
        "gen_ai.system": "openai", "gen_ai.step": step,
        "gen_ai.request.model": routeModel(body, env), "gen_ai.request.tier": body.tier || "quick",
        "gen_ai.request.message_count": body.messages?.length || 0, "gen_ai.request.tool_count": body.tools?.length || 0,
        "gen_ai.prompt": span && capMessages(body.messages)
      });
      try {
        const res = await post({ stream: true, stream_options: { include_usage: true }, max_tokens: MAX_TOKENS, ...body }, signal);
        const out = await readStream(res.body, onText);
        span?.set({
          "gen_ai.response.finish_reason": out.stopReason || null,
          "gen_ai.response.tool_call_count": out.toolUses.length,
          "gen_ai.response.tool_calls": out.toolUses.map(t => t.name),
          "gen_ai.response.content": capContent(out.text),
          ...(out.usage ? { "gen_ai.usage.input_tokens": out.usage.prompt_tokens, "gen_ai.usage.output_tokens": out.usage.completion_tokens, "gen_ai.usage.total_tokens": out.usage.total_tokens } : {})
        }).end("ok");
        return out;
      } catch (e) {
        if (signal?.aborted && e?.code !== "cancelled") { span?.fail(cancelled()); throw cancelled(); }
        span?.fail(e); throw e;
      }
    },

    // One-shot JSON: a single question a tool (or the memory pass) asks, outside
    // the chat. Returns the parsed object. Recorded as a gen_ai.json span under
    // the tool that asked. purpose: what it's for ("Score fit"); about: what it's
    // on ("Acme · Senior PM"); using: the document it read (the résumé's title).
    async json(prompt, { tier = "default", signal, purpose, about, using, maxTokens = 1024 } = {}) {
      const body = { tier, stream: false, max_tokens: maxTokens, messages: [{ role: "user", content: String(prompt) }] };
      const span = startChildSpan("gen_ai.json", { kind: SPAN_KIND.LLM });
      span?.set({
        "gen_ai.system": "openai", "gen_ai.request.model": routeModel(body, env), "gen_ai.request.tier": tier,
        "gen_ai.purpose": purpose || "One-shot question", "gen_ai.about": capContent(about), "gen_ai.using": capContent(using),
        "gen_ai.prompt": capContent(String(prompt))
      });
      try {
        const res = await post(body, signal);
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content || "";
        const u = data.usage;
        // Set before parsing, so an answer that isn't valid JSON can be read too.
        span?.set({
          "gen_ai.response.content": capContent(text), "gen_ai.response.finish_reason": data.choices?.[0]?.finish_reason || null,
          ...(u ? { "gen_ai.usage.input_tokens": u.prompt_tokens, "gen_ai.usage.output_tokens": u.completion_tokens, "gen_ai.usage.total_tokens": u.total_tokens } : {})
        });
        const out = parseJson(text);
        span?.end("ok");
        return out;
      } catch (e) { span?.fail(e); throw e; }
    }
  };
}
