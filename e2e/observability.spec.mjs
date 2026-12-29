// Acceptance tests: Observability (docs/specs/observability.md), browser criteria.
import { test, expect } from "@playwright/test";
import { open, goTo } from "./helpers.mjs";

const trace = (traceId, spanNames) => ({
  trace: { traceId, name: "agent.turn", rootKind: "turn", status: "ok", startedAt: Date.now(), durationMs: 1200 },
  spans: spanNames.map((name, i) => ({ spanId: traceId + i, parentSpanId: i ? traceId + "0" : null, name, kind: "internal", status: "ok", startedAt: Date.now() + i, durationMs: 100, attributes: {} })),
  logs: []
});

test("observability AC6: an open trace's header says whether any tool ran", async ({ page }) => {
  await open(page, { traces: [trace("t1", ["agent.turn", "openai.chat", "tool.remember"]), trace("t2", ["agent.turn", "openai.chat"])] });
  await goTo(page, "observability");
  await page.locator('[data-obs-trace="t1"]').click();
  await expect(page.locator(".obs-flags")).toContainText("3 spans · ran tools");
  await page.locator('[data-obs-trace="t2"]').click();
  await expect(page.locator(".obs-flags")).toContainText("2 spans · no tool calls");
});

test("observability AC7: with no traces yet, it says to send a chat message and refresh", async ({ page }) => {
  await open(page);
  await goTo(page, "observability");
  await expect(page.locator("#obsList")).toHaveText("No traces yet. Send a chat message, then refresh.");
});

// A readable turn: prompt on the root span, tool spans with input and output, reply.
const turn = (traceId, prompt, tools, reply, { failed = [], grade } = {}) => ({
  trace: { traceId, name: "agent.turn", rootKind: "turn", status: "ok", startedAt: Date.now(), durationMs: 2400 },
  spans: [
    { spanId: traceId + "r", parentSpanId: null, name: "agent.turn", kind: "server", status: "ok", startedAt: Date.now(), durationMs: 2400, attributes: { "agent.input.kind": "user", "agent.input.text": prompt, "agent.output.text": reply } },
    { spanId: traceId + "m", parentSpanId: traceId + "r", name: "gen_ai.chat", kind: "llm", status: "ok", startedAt: Date.now() + 1, durationMs: 600, attributes: { "gen_ai.response.tool_call_count": tools.length } },
    ...tools.map((name, i) => ({ spanId: traceId + i, parentSpanId: traceId + "r", name: "tool." + name, kind: "tool", status: failed.includes(name) ? "error" : "ok", startedAt: Date.now() + 10 + i, durationMs: 300, attributes: { "tool.name": name, "tool.input": `{"q":"${name} input"}`, "tool.output": `{"${name}":"result"}` } }))
  ],
  logs: [],
  grade
});

test("observability: each turn reads as a row of prompt, tools called and reply", async ({ page }) => {
  await open(page, { traces: [
    turn("a", "Any replies from recruiters?", ["mail_search", "mail_read"], "One recruiter wrote back about an interview."),
    turn("b", "Update my résumé", [], "Done! I've updated your résumé.")
  ] });
  await goTo(page, "observability");
  const a = page.locator('tr[data-obs-trace="a"]');
  await expect(a).toContainText("Any replies from recruiters?");
  await expect(a.locator(".obs-tools")).toHaveText(/mail_search\s*→\s*mail_read/);
  await expect(a).toContainText("One recruiter wrote back");
  await expect(page.locator('tr[data-obs-trace="b"] .obs-flag')).toHaveText("claims an action, no tool ran");

  await page.getByRole("button", { name: "Flagged only" }).click();
  await expect(page.locator("tr[data-obs-trace]")).toHaveCount(1);
});

test("observability: opening a turn shows each tool's input and output, and timing on request", async ({ page }) => {
  await open(page, { traces: [turn("a", "Find PM roles and save the good ones", ["jobs_search", "save_job"], "Saved 2 roles.", { failed: ["save_job"] })] });
  await goTo(page, "observability");
  await expect(page.locator('tr[data-obs-trace="a"] .obs-flag')).toContainText("tool failed: save_job");
  await page.locator('tr[data-obs-trace="a"]').click();
  const detail = page.locator("#obsDetail");
  await expect(detail.locator(".obs-bubble.user")).toContainText("Find PM roles");
  await expect(detail.locator(".obs-step.tool").first()).toContainText('{"q":"jobs_search input"}');
  await expect(detail.locator(".obs-step.tool").nth(1)).toContainText("failed");
  await expect(detail.locator(".waterfall")).toHaveCount(0);
  await detail.getByRole("button", { name: "Show timing" }).click();
  await expect(detail.locator(".waterfall .span-row")).toHaveCount(4);
});

test("observability: search narrows the table", async ({ page }) => {
  await open(page, { traces: [turn("a", "Any replies from recruiters?", ["mail_search"], "None yet."), turn("b", "Plan my week", ["create_goal"], "Here's a plan.")] });
  await goTo(page, "observability");
  await page.getByPlaceholder("Search prompts, replies, tools").fill("create_goal");
  await expect(page.locator("tr[data-obs-trace]")).toHaveCount(1);
  await expect(page.locator("tr[data-obs-trace]")).toContainText("Plan my week");
});

test("observability AC9: a tool's own model calls show under it, with the model, tokens, prompt and answer", async ({ page }, info) => {
  const t = turn("a", "Recommend AI startup jobs", ["find_jobs", "mail_search"], "Two good fits.");
  const t0 = Date.now();
  const ask = (id, parent, purpose, about, answer, extra = {}) => ({ spanId: id, parentSpanId: parent, name: "gen_ai.json", kind: "llm", status: "ok", startedAt: t0 + 20 + t.spans.length, durationMs: 2300,
    attributes: { "gen_ai.request.model": "gpt-4o", "gen_ai.purpose": purpose, "gen_ai.about": about, "gen_ai.using": "Avery_General_PM", "gen_ai.prompt": "PROMPT for " + id, "gen_ai.response.content": answer, "gen_ai.usage.input_tokens": 4100, "gen_ai.usage.output_tokens": 310 }, ...extra });
  t.spans.push(ask("j1", "a0", "Choose search themes", "", JSON.stringify({ themes: [{ titles: ["Senior Product Manager"], domains: ["agent platform", "LLM evaluation"] }] })));
  t.spans.push(ask("j2", "a0", "Score fit", "Arize · Senior AI PM, Evals", JSON.stringify({ scores: { role: 4, seniority: 4, skills: 5 }, summary: "Strong evals match." })));
  t.spans.push(ask("j3", "a0", "Score fit", "LiveKit · Staff PM", "not json", { status: "error", statusMessage: "The model didn't return valid JSON." }));
  t.spans.push(ask("j4", "ar", "Find facts to remember", "", '{"facts":[]}', { startedAt: t0 + 3000 }));
  await open(page, { traces: [t] });
  await goTo(page, "observability");
  await expect(page.locator('tr[data-obs-trace="a"] .obs-llm')).toHaveText("+3 LLM");
  await page.locator('tr[data-obs-trace="a"]').click();
  const tools = page.locator("#obsDetail .obs-step.tool");
  await expect(tools.first().locator(".obs-calls > .ak")).toContainText("3 LLM calls inside this tool · 12,300 in / 930 out tokens in total");
  await expect(tools.first().locator(".obs-call")).toHaveCount(3);
  await expect(tools.nth(1).locator(".obs-call")).toHaveCount(0);
  const score = tools.first().locator(".obs-call").nth(1);
  await expect(score).toContainText("Arize · Senior AI PM, Evals");
  await expect(score.locator(".obs-gist")).toHaveText("role 4 · seniority 4 · skills 5 — Strong evals match.");
  await expect(score.getByText("PROMPT for j2")).toBeHidden();
  await score.locator("summary").click();
  await expect(score.getByText("PROMPT for j2")).toBeVisible();
  await expect(score).toContainText("Read: Avery_General_PM");
  await expect(tools.first().locator(".obs-call.bad")).toContainText("failed: The model didn't return valid JSON.");
  await expect(page.locator("#obsDetail .obs-steps > .obs-step").last()).toContainText("Find facts to remember");
  await page.locator("#obsDetail").screenshot({ path: info.outputPath("detail.png") });
});

test("observability AC10: every LLM call a message caused is counted on its row and listed in the turn, auto memory included", async ({ page }, info) => {
  const t = turn("a", "Find AI PM jobs, I'm moving toward applied AI", ["find_jobs"], "One good fit."), t0 = Date.now();
  const llm = (id, parent, name, at, attributes) => ({ spanId: id, parentSpanId: parent, name, kind: "llm", status: "ok", startedAt: t0 + at, durationMs: 700, attributes: { "gen_ai.request.model": "gpt-4o-mini", "gen_ai.usage.input_tokens": 1000, "gen_ai.usage.output_tokens": 50, ...attributes } });
  t.spans = t.spans.filter(s => s.name !== "gen_ai.chat");
  t.spans.push(
    llm("c4", "ar", "gen_ai.json", 4000, { "gen_ai.purpose": "Find facts to remember", "gen_ai.prompt": "MEMORY PROMPT", "gen_ai.response.content": '{"facts":["Moving toward applied AI"]}' }),
    llm("c1", "ar", "gen_ai.chat", 1, { "gen_ai.request.message_count": 41, "gen_ai.prompt": "[system] CHAT PROMPT", "gen_ai.response.tool_call_count": 1, "gen_ai.response.tool_calls": ["find_jobs"], "gen_ai.response.content": "" }),
    llm("c2", "a0", "gen_ai.json", 500, { "gen_ai.purpose": "Score fit", "gen_ai.about": "Arize · AI PM", "gen_ai.prompt": "SCORE PROMPT", "gen_ai.response.content": "{}" }),
    llm("c3", "ar", "gen_ai.chat", 2000, { "gen_ai.response.tool_call_count": 0, "gen_ai.response.content": "One good fit." }));
  await open(page, { traces: [t, { ...turn("b", "yes", [], "Saved."), spans: turn("b", "yes", [], "Saved.").spans.slice(0, 1) }] });
  await goTo(page, "observability");
  const cell = page.locator('tr[data-obs-trace="a"] .obs-llm-col');
  await expect(cell).toContainText("4 4,200 tokens");
  await expect(cell).toContainText("Muse ×2 · Score fit · Auto memory");
  await expect(page.locator('tr[data-obs-trace="b"] .obs-llm-col')).toHaveText("none");

  await page.locator('tr[data-obs-trace="a"]').click();
  const all = page.locator("#obsDetail .obs-all"), rows = all.locator("li");
  await expect(all.locator("h4")).toHaveText("4 LLM calls 4,000 in / 200 out tokens");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Muse calls find_jobs");
  await expect(rows.nth(1).locator(".obs-where")).toHaveText("inside find_jobs");
  await expect(rows.nth(2)).toContainText("Muse answers");
  await expect(rows.nth(3).locator(".obs-where")).toHaveText("auto memory");
  await expect(rows.nth(3)).toContainText("Moving toward applied AI");
  await rows.nth(0).locator("summary").click();
  await expect(rows.nth(0)).toContainText("41 messages sent");
  await expect(rows.nth(0).getByText("CHAT PROMPT")).toBeVisible();
  await page.screenshot({ path: info.outputPath("calls.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath("phone.png") });

  await page.locator('tr[data-obs-trace="b"]').click();
  await expect(page.locator("#obsDetail .obs-all")).toContainText("No LLM calls");
});
