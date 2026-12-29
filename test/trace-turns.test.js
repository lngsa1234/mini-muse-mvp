import { test } from "node:test";
import assert from "node:assert/strict";
import { toTurn, llmSummary, claimsAction, fromChat, claimsGoalCreated } from "../server/observe/trace-turns.js";
import { handleListTurns } from "../server/observe/trace.js";

const row = (attrs, tools = [], extra = {}) => ({ traceId: "t1", name: "agent.turn", rootKind: "turn", startedAt: 1, durationMs: 900, status: "ok", rootAttributes: attrs, tools, ...extra });

test("a turn row reads as prompt, tools in order, reply", () => {
  const t = toTurn(row({ "agent.input.kind": "user", "agent.input.text": "any replies from recruiters?", "agent.output.text": "One: Interview?" },
    [{ name: "mail_search", status: "ok" }, { name: "mail_read", status: "ok" }]));
  assert.equal(t.prompt, "any replies from recruiters?");
  assert.deepEqual(t.tools, [{ name: "mail_search", ok: true }, { name: "mail_read", ok: true }]);
  assert.equal(t.reply, "One: Interview?");
  assert.deepEqual(t.flags, []);
});

test("a reply that claims an action with no tool behind it is flagged", () => {
  const t = toTurn(row({ "agent.input.text": "update my résumé", "agent.output.text": "Done! I've updated your résumé." }));
  assert.deepEqual(t.flags.map(f => f.label), ["claims an action, no tool ran"]);
  const backed = toTurn(row({ "agent.output.text": "I've added it to your calendar." }, [{ name: "calendar_add", status: "ok" }]));
  assert.deepEqual(backed.flags, []);
  assert.equal(claimsAction("Here are three roles I found."), false);
  assert.equal(claimsAction("It's on your calendar for Thursday."), true);
});

test("a tool refused and then fixed on retry is flagged as retried, not failed", () => {
  const t = toTurn(row({ "agent.output.text": "Created your goal." }, [{ name: "create_goal", status: "error" }, { name: "create_goal", status: "ok" }, { name: "save_job", status: "error" }]));
  assert.deepEqual(t.flags.map(f => [f.kind, f.label]), [["error", "tool failed: save_job"], ["info", "retried: create_goal"]]);
});

test("errors and failed tools are flagged; non-turn traces have no prompt", () => {
  const t = toTurn(row({ "agent.output.error": "rate_limit" }, [{ name: "save_job", status: "error" }], { status: "error" }));
  assert.deepEqual(t.flags.map(f => f.kind), ["error", "error"]);
  assert.match(t.flags[1].label, /save_job/);
  const api = toTurn({ traceId: "t2", name: "GET /api/docs", rootKind: "api", rootAttributes: {}, tools: [] });
  assert.equal(api.prompt, null);
  assert.equal(api.kind, "api");
});

test("the turns endpoint adds eval grades and still answers when the scoreboard is missing", async () => {
  const rows = [row({ "agent.input.text": "hi" })];
  const ok = await handleListTurns("u", {}, { listTurnRows: async () => rows, gradesForTraces: async () => ({ t1: { verdict: "fail", summary: "x" } }) });
  assert.equal(ok.json.turns[0].grade.verdict, "fail");
  const noBoard = await handleListTurns("u", {}, { listTurnRows: async () => rows, gradesForTraces: async () => { throw new Error("no table"); } });
  assert.equal(noBoard.status, 200);
  assert.equal(noBoard.json.turns[0].grade, null);
});

test("older turns without a recorded prompt get it, and the reply, from chat history", async () => {
  const start = Date.parse("2026-11-20T15:00:00Z");
  const chat = [
    { role: "user", text: "an older message", t: start - 120000 },
    { role: "assistant", text: "old reply", t: start - 110000 },
    { role: "user", text: "find PM roles in Detroit", t: start + 40 },
    { role: "assistant", text: "Here are 4 roles.", t: start + 5000 }
  ];
  const old = { traceId: "o1", name: "agent.turn", startedAt: start, durationMs: 4000, status: "ok", rootAttributes: { "app.mode": "quick" }, tools: [{ name: "jobs_search", status: "ok" }], lastModelText: null };
  const out = await handleListTurns("u", {}, { listTurnRows: async () => [old], gradesForTraces: async () => ({}), listChat: async () => chat });
  const t = out.json.turns[0];
  assert.equal(t.prompt, "find PM roles in Detroit");
  assert.equal(t.reply, "Here are 4 roles.");
  assert.equal(t.recovered, "chat");

  const fromModel = toTurn({ ...old, lastModelText: "From the model span." });
  assert.equal(fromModel.reply, "From the model span.");
  assert.equal(fromModel.prompt, null);
  assert.equal(fromModel.recovered, "none");

  const checkin = toTurn({ ...old, ...fromChat(old, [{ role: "checkin", text: "", t: start + 10 }]) });
  assert.equal(checkin.prompt, "Daily check-in");
  assert.equal(checkin.kind, "checkin");
});

test("a reply that says a goal was created when create_goal didn't succeed is flagged", () => {
  const dec13 = "The goal to Land at least one interview within 30 days has been successfully created, and I've tracked relevant job openings for you.";
  const t = toTurn(row({ "agent.output.text": dec13 }, [{ name: "plan_context", status: "ok" }, { name: "jobs_search", status: "ok" }]));
  assert.ok(t.flags.some(f => f.label === "says a goal was created; create_goal didn't succeed"));
  const honest = toTurn(row({ "agent.output.text": dec13 }, [{ name: "plan_context", status: "ok" }, { name: "create_goal", status: "ok" }]));
  assert.ok(!honest.flags.some(f => /goal was created/.test(f.label)));
  const refused = toTurn(row({ "agent.output.text": "I've created your goal." }, [{ name: "create_goal", status: "error" }]));
  assert.ok(refused.flags.some(f => /goal was created/.test(f.label)));
  assert.equal(claimsGoalCreated("You already have this goal; it's 2/6 steps done."), false);
});

test("a turn counts every model call by what it was for, auto memory included", () => {
  const t = toTurn(row({}, [], { llmCalls: [{ status: "ok", in: 100, out: 5 }, { purpose: "Score fit", status: "error", in: 50, out: null }, { status: "ok", in: 120, out: 9 }, { purpose: "Find facts to remember", status: "ok", in: 30, out: 4 }] }));
  assert.deepEqual(t.llm, { count: 4, failed: 1, input: 300, output: 18, by: [{ label: "Muse", n: 2 }, { label: "Score fit", n: 1 }, { label: "Auto memory", n: 1 }] });
  assert.equal(llmSummary(undefined).count, 0);
});
