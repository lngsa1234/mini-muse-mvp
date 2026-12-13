import { test } from "node:test";
import assert from "node:assert/strict";
import { toTurn, claimsAction } from "../server/trace-turns.js";
import { handleListTurns } from "../server/trace.js";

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
