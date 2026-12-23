// One message, one result (server/agent/intent/route.js): what they want, which
// job, and what runs. No browser, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, intentLine, makeIntents } from "../server/agent/intent/route.js";

const K = "https://job-boards.greenhouse.io/tekmetric/jobs/1", S = "https://job-boards.greenhouse.io/samsara/jobs/3";
const SENT = { company: "Tekmetric", role: "Senior PM, AI", url: K, submitted_at: "2026-12-23T21:13:33Z", progress: { step: "confirmed" } };
const CHAT = [{ role: "assistant", text: `1. [Senior PM, AI at Tekmetric](${K})\n2. [PM at Via](https://via.example/jobs/2)\n3. [Applied PM at Samsara](${S})` }, { role: "assistant", text: "Submitted.", applyingTo: SENT }];
const read = (text, { chat = CHAT, goals = [], docs = [], applyingTo = SENT } = {}) => {
  const d = decide({ text, chatBefore: chat, goals, docs, applyingTo, resume: null, intents: makeIntents(chat, goals) });
  return [d.request, d.target?.company || null, d.route];
};

test("each message gets one request, one job and one route", () => {
  const A = "workflows/apply";
  for (const [text, want] of [
    ["please submit application to Samsara", ["apply", "Samsara", A]],
    ["Please proceed with 3", ["apply", "Samsara", A]],
    ["submit application to Foobar", ["apply", null, "ask"]],
    ["did you submit the application to Samsara", ["status", "Samsara", A]],
    ["did you submit the application to Foobar", ["status", "Foobar", A]],
    ["I just submitted to Samsara not Tekmetric", ["sent_wrong_company", "Samsara", A]],
    ["I applied to Samsara", ["said_applied", "Samsara", A]],
    ["submit another application", ["another_job", null, A]],
    ["create a goal: run a 10k", ["plan_goal", null, "workflows/plan-goal"]],
    ["what's a good interview tip", ["other", null, "model"]],
    ["2", ["other", null, "model"]]
  ]) assert.deepEqual(read(text), want, text);
});

test("a tracked job named after another was suggested is the one that's marked (Toast was, for Tekmetric)", () => {
  const goals = [{ id: "g", goal: "Land a job", steps: [], applications: [{ company: "Toast", role: "PM", status: "saved", url: "" }] }];
  const docs = [{ id: "d", title: "Résumé — Tekmetric · Senior PM, AI", text: "x" }];
  assert.deepEqual(read("I applied to Tekmetric", { chat: [{ role: "assistant", text: "Next up: **Toast — PM**. Want me to apply to it?" }], goals, docs, applyingTo: null }), ["said_applied", "Tekmetric", "workflows/apply"]);
});

test("the trace line says what Muse understood", () => {
  assert.equal(intentLine({ request: "apply", target: null, route: "ask", unknown: "Foobar" }), '{"request":"apply","target":null,"route":"ask","unknown":"Foobar"}');
});
