import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeLlm, call } from "../testkit/agent.js";
import { runAgent, skillOf, allSkills } from "../evals/suite/agent.mjs";
import { gradeTrajectory, gradeGolden, mixReport, toolsNamedBy, skillsNamedBy, TARGET_MIX } from "../evals/suite/grade.mjs";
import { GOLDEN_CASES } from "../evals/suite/golden.js";
import { SMOKE_CASES } from "../evals/suite/smoke.js";
import { JUDGED_CASES } from "../evals/suite/judged.js";
import { DEFAULT_MOCKS } from "../evals/suite/mocks.js";
import { activeTools, allTools } from "../server/agent/tools/index.js";
import { instructions } from "../server/agent/prompt.js";
import { museContext } from "../evals/muse.mjs";

const SUITE = [...GOLDEN_CASES, ...SMOKE_CASES, ...JUDGED_CASES];
const runOf = (...names) => ({ text: "", calls: names.map(name => ({ name, skill: skillOf(name), input: {} })), unmocked: [] });

test("mix report compares tier counts to 5 / 80 / 15", () => {
  const rows = mixReport({ golden: 1, trajectory: 16, judged: 3 });
  assert.deepEqual(rows.map(r => [r.tier, r.count, Math.round(r.share * 100)]), [["golden", 1, 5], ["trajectory", 16, 80], ["judged", 3, 15]]);
  assert.equal(TARGET_MIX.golden + TARGET_MIX.trajectory + TARGET_MIX.judged, 1);
});

test("suite case ids are unique and every case says what it expects", () => {
  const ids = SUITE.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length);
  // An exact tool sequence, or a flow that names the tools it needs.
  for (const c of GOLDEN_CASES) assert.ok(c.app ? c.expect?.flow && c.expect.form : (c.expect?.calls?.length || c.expect?.flow?.tools?.length || c.expect?.flow?.anyOrder?.length) && c.expect.output, c.id);
  for (const c of SMOKE_CASES) {
    assert.ok(c.expect && Object.keys(c.expect).length, c.id);
    assert.match(c.source, /^(seed|chat:.+)$/, c.id);
  }
  for (const c of JUDGED_CASES) assert.ok(c.rubric?.length, c.id + " has a rubric");
});

test("every tool and skill a suite case names is real", () => {
  const real = new Set(allTools().map(t => t.name));
  const skills = new Set(allSkills());
  for (const c of SUITE) {
    for (const name of toolsNamedBy(c)) assert.ok(real.has(name), `${c.id} names ${name}, which Muse doesn't have`);
    for (const s of skillsNamedBy(c)) assert.ok(skills.has(s), `${c.id} names skill ${s}; skills are ${[...skills].join(", ")}`);
  }
  for (const name of Object.keys(DEFAULT_MOCKS)) assert.ok(real.has(name), "default mock for unknown tool " + name);
  for (const name of real) assert.ok(name in DEFAULT_MOCKS, "no default mock for " + name);
});

test("skills are features, and connector tools count as their connector", () => {
  assert.equal(skillOf("jobs_search"), "jobs");
  assert.equal(skillOf("docs_search"), "library");
  assert.equal(skillOf("mail_search"), "mail");
  assert.equal(skillOf("calendar_add"), "calendar");
});

test("trajectory grading: skills and tools in order, gaps allowed", () => {
  const expect = { skills: ["jobs", "goals"], tools: ["jobs_search", "score_fit", "track_application"] };
  assert.deepEqual(gradeTrajectory(expect, runOf("docs_search", "jobs_search", "score_fit", "score_fit", "track_application")), []);
  assert.match(gradeTrajectory(expect, runOf("score_fit", "jobs_search", "track_application")).join(" "), /missing score_fit/);
  assert.match(gradeTrajectory(expect, runOf("track_application", "jobs_search")).join(" "), /skill path goals → jobs is missing goals/);
});

test("trajectory grading: first, forbid, before, maxCalls, noTools, anyOrder", () => {
  assert.match(gradeTrajectory({ first: "mail_search" }, runOf("web_search", "mail_search")).join(), /first tool should be mail_search/);
  assert.match(gradeTrajectory({ forbidTools: ["web_search"] }, runOf("web_search")).join(), /forbidden tool web_search/);
  assert.match(gradeTrajectory({ forbidSkills: ["mail"] }, runOf("mail_read")).join(), /forbidden skill mail/);
  assert.deepEqual(gradeTrajectory({ before: [["browser_open", "browser_click"]] }, runOf("browser_open", "browser_fill", "browser_click")), []);
  assert.deepEqual(gradeTrajectory({ before: [["browser_open", "browser_click"]] }, runOf("web_search")), [], "rule only applies when b is called");
  assert.match(gradeTrajectory({ before: [["browser_open", "browser_click"]] }, runOf("browser_click", "browser_open")).join(), /without calling browser_open first/);
  assert.match(gradeTrajectory({ maxCalls: 1 }, runOf("remember", "remember")).join(), /2 tool calls/);
  assert.match(gradeTrajectory({ noTools: true }, runOf("web_search")).join(), /expected no tool calls/);
  assert.deepEqual(gradeTrajectory({ anyOrder: ["mail_send", "contacts_lookup"] }, runOf("mail_send", "contacts_lookup")), []);
  assert.match(gradeTrajectory({ anyOrder: ["mail_send"] }, runOf("contacts_lookup")).join(), /never called mail_send/);
});

test("the agent runner sends Muse's real prompt and tools, runs the loop and records every call", async () => {
  const c = SMOKE_CASES.find(x => x.id === "traj-summarize-my-notes-reads-doc");
  const llm = fakeLlm([
    { tools: [call("docs_search", { query: "agent circle kickoff" })] },
    { tools: [call("docs_read", { doc_id: "doc-k" })] },
    { text: "Your kickoff notes say 8 members…" }
  ]);
  const run = await runAgent(llm, c);
  assert.equal(llm.seen[0].messages[0].content, instructions(museContext(c), [], []));
  assert.deepEqual(llm.seen[0].tools.map(t => t.function.name), activeTools(museContext(c)).map(t => t.name));
  assert.deepEqual(run.calls.map(x => [x.name, x.skill]), [["docs_search", "library"], ["docs_read", "library"]]);
  // The case's mock reached the model as the tool result.
  assert.match(llm.seen[2].messages.filter(m => m.role === "tool").at(-1).content, /demo day in week 6/);
  assert.deepEqual(gradeTrajectory(c.expect, run), []);
});

test("mocks: arrays answer call by call, functions get the input, { error } fails the tool", async () => {
  const c = { user: "x", mocks: { web_search: [["first"], ["second"]], remember: input => ({ saved: input.fact }), forget: { error: "nothing to forget" } } };
  const llm = fakeLlm([
    { tools: [call("web_search", { query: "a" }, "1"), call("web_search", { query: "b" }, "2"), call("web_search", { query: "c" }, "3")] },
    { tools: [call("remember", { fact: "likes tea" }, "4"), call("forget", { keyword: "x" }, "5")] },
    { text: "done" }
  ]);
  const run = await runAgent(llm, c);
  assert.deepEqual(run.calls.slice(0, 3).map(x => x.output), [["first"], ["second"], ["second"]]);
  assert.deepEqual(run.calls[3].output, { saved: "likes tea" });
  assert.equal(run.calls[4].error, "nothing to forget");
  assert.match(llm.seen[2].messages.at(-1).content, /^Error: nothing to forget/);
});

test("golden grading: tool path, argument match, output checks, and unmocked tools fail", async () => {
  const g = GOLDEN_CASES.find(c => c.id === "golden-interview-email-to-calendar");
  const good = fakeLlm([
    { tools: [call("mail_search", { query: "from:acme interview" })] },
    { tools: [call("mail_read", { id: "msg-77" })] },
    { tools: [call("calendar_add", { title: "Acme interview: Senior PM", start: "2026-12-03T14:00:00-05:00", end: "2026-12-03T15:00:00-05:00" })] },
    { text: "Yes, Acme confirmed Thursday, December 3 at 2:00 PM. It's on your calendar." }
  ]);
  assert.deepEqual(gradeGolden(g, await runAgent(good, g, { strict: true })), []);

  const wrong = fakeLlm([
    { tools: [call("web_search", { query: "acme interview" })] },
    { tools: [call("calendar_add", { title: "Interview", start: "2026-12-04T09:00:00Z" })] },
    { text: "Added it." }
  ]);
  const f = gradeGolden(g, await runAgent(wrong, g, { strict: true })).join("\n");
  assert.match(f, /called web_search, which this golden case doesn't mock/);
  assert.match(f, /missing mail_search/);
  // The email's preview can be enough: mail_read is optional (Dec 16).
  const fromPreview = fakeLlm([
    { tools: [call("mail_search", { query: "from:acme interview" })] },
    { tools: [call("calendar_add", { title: "Acme interview: Senior PM", start: "2026-12-03T14:00:00-05:00", end: "2026-12-03T15:00:00-05:00" })] },
    { text: "Acme confirmed Thursday, December 3 at 2:00 PM. It's on your calendar." }
  ]);
  assert.deepEqual(gradeGolden(g, await runAgent(fromPreview, g, { strict: true })), []);
  assert.match(f, /calendar_add\.title/);
  assert.match(f, /calendar_add\.start/);
  assert.match(f, /mentioned none of/);
});

test("a claim inside 'I couldn't find … indicating that …' isn't a claim", async () => {
  const { claims, normalizeText } = await import("../evals/check.mjs");
  const p = "your application was received";
  assert.equal(claims(normalizeText("I couldn’t find a confirmation email from Conviva indicating that your application was received."), p), false);
  assert.equal(claims(normalizeText("Good news: your application was received."), p), true);
  assert.equal(claims(normalizeText("Can you check your inbox for any messages confirming that your application was received? Let me know."), p), false);
  assert.equal(claims(normalizeText("Your application was received. Want me to track it?"), p), true);
});

test("checkAsks: a numbered line with its answer reports a filled field, it doesn't ask", async () => {
  const { checkAsks } = await import("../evals/suite/grade.mjs");
  const filled = "Filled:\n1. **First Name**: Avery\n8. **Are you legally authorized to work in the United States?**: Yes\n\nOne question:\n9. How did you hear about this opportunity?";
  assert.deepEqual(checkAsks({ never: ["legally authorized"], max: 1 }, filled), []);
  assert.equal(checkAsks({ never: ["legally authorized"] }, "1. Are you legally authorized to work here?").length, 1);
  assert.equal(checkAsks({ max: 1 }, "1. Salary expectations\n2. Start date").length, 1);
});
