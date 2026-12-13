/*
 * The agent loop (server side): send the conversation + tools, run any tools the
 * model asks for, feed the results back, repeat until the model answers (or
 * MAX_STEPS). Same algorithm the browser used to run (ADR-0001 → ADR-0009).
 */
export const MAX_STEPS = 12; // safety cap on tool-use loop iterations

export const toApiTools = tools => (tools || []).map(t => ({
  type: "function",
  function: { name: t.name, description: t.description, parameters: t.inputSchema || { type: "object", properties: {} } }
}));

const cancelled = () => Object.assign(new Error("cancelled"), { code: "cancelled" });

async function runOne(tools, tu) {
  const tool = tools.find(t => t.name === tu.name);
  if (!tool) return { content: "unknown tool " + tu.name, isError: true };
  try {
    const out = await tool.execute(tu.input);
    return { content: typeof out === "string" ? out : JSON.stringify(out), isError: false };
  } catch (e) {
    if (e?.code === "cancelled" || e?.code === "parked") throw e;
    return { content: e?.message || String(e), isError: true };
  }
}

// The model's tool calls for one step, in order. Consecutive calls to tools
// marked parallel (read-only: searches, reads, scoring — no approvals, no
// writes, nothing in the user's browser) run at the same time; everything else
// runs alone, in order, so a write never races a read. Results keep the
// model's order. Eight score_fit calls take one score's time, not eight.
//
// Tools marked early (plan_context, docs_read) run before the rest of the step:
// a model that asks for plan_context and create_goal together, in either
// order, gets its plan checked against the facts instead of a refusal.
export async function runToolCalls(tools, toolUses) {
  const flag = (tu, k) => !!tools.find(t => t.name === tu.name)?.[k];
  const order = [...toolUses.keys()].sort((a, b) => flag(toolUses[b], "early") - flag(toolUses[a], "early") || a - b);
  const results = new Array(toolUses.length);
  for (let i = 0; i < order.length;) {
    let j = i + 1;
    if (flag(toolUses[order[i]], "parallel")) while (j < order.length && flag(toolUses[order[j]], "parallel") && flag(toolUses[order[j]], "early") === flag(toolUses[order[i]], "early")) j++;
    const batch = order.slice(i, j);
    const out = batch.length > 1 ? await Promise.all(batch.map(k => runOne(tools, toolUses[k]))) : [await runOne(tools, toolUses[batch[0]])];
    batch.forEach((k, n) => { results[k] = out[n]; });
    i = j;
  }
  return results;
}

// messages: OpenAI-format conversation (system first). tools: [{ name, execute(input), parallel? }].
// Returns { text, truncated, steps }.
export async function runLoop({ llm, messages, tools, tier = "quick", signal, onText }) {
  const apiTools = toApiTools(tools);
  let finalText = "", truncated = false, step = 0;
  for (; step < MAX_STEPS; step++) {
    if (signal?.aborted) throw cancelled();
    const turn = await llm.chat({ tier, messages, ...(apiTools.length ? { tools: apiTools } : {}) }, { signal, onText, step });
    finalText = turn.text;
    if (turn.stopReason === "length" || turn.stopReason === "max_tokens") truncated = true;
    if (turn.stopReason !== "tool_calls" || !turn.toolUses.length) break;
    messages.push(turn.assistantMessage);
    const results = await runToolCalls(tools, turn.toolUses);
    turn.toolUses.forEach((tu, i) => messages.push({ role: "tool", tool_call_id: tu.id, content: results[i].isError ? `Error: ${results[i].content}` : results[i].content }));
  }
  return { text: finalText, truncated, steps: step + 1 };
}
