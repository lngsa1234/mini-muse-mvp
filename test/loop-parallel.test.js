import { test } from "node:test";
import assert from "node:assert/strict";
import { runToolCalls } from "../server/agent/orchestrator/loop.js";
import { allTools, activeTools } from "../server/agent/tools/index.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));

test("read-only tool calls run at the same time; writes run alone, in order; results keep the model's order", async () => {
  const log = [];
  const tool = (name, parallel, ms, fail) => ({ name, parallel, execute: async () => { log.push("start " + name); await sleep(ms); log.push("end " + name); if (fail) throw new Error(name + " broke"); return { name }; } });
  const tools = [tool("score_a", true, 60), tool("score_b", true, 30), tool("save", false, 5), tool("score_c", true, 10, true)];
  const t0 = Date.now();
  const out = await runToolCalls(tools, [{ name: "score_a" }, { name: "score_b" }, { name: "save" }, { name: "score_c" }, { name: "nope" }]);
  const took = Date.now() - t0;
  assert.ok(took < 60 + 30 + 5 + 10, `parallel batch should overlap (took ${took}ms)`);
  assert.deepEqual(log.slice(0, 2), ["start score_a", "start score_b"], "both scores start before either ends");
  assert.ok(log.indexOf("start save") > log.indexOf("end score_a"), "the write waits for the reads before it");
  assert.deepEqual(out.map(r => [r.isError, r.content]), [[false, '{"name":"score_a"}'], [false, '{"name":"score_b"}'], [false, '{"name":"save"}'], [true, "score_c broke"], [true, "unknown tool nope"]]);
});

test("a cancel inside a parallel batch still stops the turn", async () => {
  const tools = [{ name: "a", parallel: true, execute: async () => { throw Object.assign(new Error("cancelled"), { code: "cancelled" }); } }, { name: "b", parallel: true, execute: async () => "ok" }];
  await assert.rejects(runToolCalls(tools, [{ name: "a" }, { name: "b" }]), /cancelled/);
});

test("only read-only tools are marked parallel", () => {
  const ctx = { data: { connectors: { contacts: { on: true } } }, googleConnected: true, services: {} };
  const marked = activeTools(ctx).filter(t => t.parallel).map(t => t.name).sort();
  assert.deepEqual(marked, ["calendar_list", "contacts_lookup", "docs_read", "docs_search", "jobs_search", "mail_read", "mail_search", "plan_context", "score_fit", "web_open", "web_search"]);
  assert.ok(allTools().length > marked.length);
});

test("plan_context and docs_read run first in a step, whatever order the model asked for them", async () => {
  const log = [];
  const tool = (name, flags = {}) => ({ name, ...flags, execute: async () => { log.push(name); return name; } });
  const tools = [tool("create_goal"), tool("plan_context", { parallel: true, early: true }), tool("docs_read", { parallel: true, early: true }), tool("find_jobs")];
  const out = await runToolCalls(tools, [{ name: "create_goal" }, { name: "plan_context" }, { name: "docs_read" }, { name: "find_jobs" }]);
  assert.deepEqual(log.slice(0, 2).sort(), ["docs_read", "plan_context"]);
  assert.deepEqual(log.slice(2), ["create_goal", "find_jobs"]);
  assert.deepEqual(out.map(r => r.content), ["create_goal", "plan_context", "docs_read", "find_jobs"], "results stay in the model's order");
});
