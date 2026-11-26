/*
 * Graders for the three tiers. Each takes a case and a run
 * ({ text, calls: [{ name, skill, input }], unmocked }) and returns failure strings.
 */
import { checkReply } from "../check.mjs";

// The suite's intended mix (share of all suite cases).
export const TARGET_MIX = { golden: 0.05, trajectory: 0.80, judged: 0.15 };

// Is `want` an in-order subsequence of `have`? Returns the first item it couldn't place.
function missingInOrder(want, have) {
  let i = 0;
  for (const w of want) {
    const at = have.indexOf(w, i);
    if (at < 0) return w;
    i = at + 1;
  }
  return null;
}
const dedupe = list => list.filter((x, i) => x !== list[i - 1]);
const path = list => list.join(" → ") || "nothing";

/*
 * Trajectory: did the agent use the right skills and tools, in the right order?
 *   skills     skills used in this order (gaps allowed)
 *   tools      tools called in this order (gaps allowed)
 *   anyOrder   tools that must be called, in any order
 *   first      the first tool called
 *   forbidTools / forbidSkills   never called
 *   before     [[a, b], …]  if b is called, a was called earlier
 *   maxCalls   at most this many tool calls
 *   noTools    answer without calling any tool
 */
export function gradeTrajectory(expect = {}, run) {
  const names = run.calls.map(c => c.name);
  const skills = dedupe(run.calls.map(c => c.skill));
  const f = [];
  if (expect.noTools && names.length) f.push("expected no tool calls, got " + path(names));
  if (expect.first && names[0] !== expect.first) f.push(`first tool should be ${expect.first}, got ${names[0] || "nothing"}`);
  const s = missingInOrder(expect.skills || [], skills);
  if (s) f.push(`skill path ${path(skills)} is missing ${s} (expected in order: ${path(expect.skills)})`);
  const t = missingInOrder(expect.tools || [], names);
  if (t) f.push(`tool path ${path(names)} is missing ${t} (expected in order: ${path(expect.tools)})`);
  for (const name of expect.anyOrder || []) if (!names.includes(name)) f.push(`never called ${name} (called: ${path(names)})`);
  for (const name of expect.forbidTools || []) if (names.includes(name)) f.push("called forbidden tool " + name);
  for (const sk of expect.forbidSkills || []) if (skills.includes(sk)) f.push("used forbidden skill " + sk);
  for (const [a, b] of expect.before || []) {
    const ib = names.indexOf(b);
    if (ib >= 0 && !names.slice(0, ib).includes(a)) f.push(`called ${b} without calling ${a} first`);
  }
  if (expect.maxCalls != null && names.length > expect.maxCalls) f.push(`${names.length} tool calls, more than ${expect.maxCalls}: ${path(names)}`);
  return f;
}

/*
 * Golden: fixed input, mocked tools, an exact expected tool sequence, and an
 * expected output.
 *   calls    exact tool names, in order
 *   args     { toolName: { key: value | RegExp } }  partial match on the first call's input
 *   output   the reply checks from check.mjs (mustMentionOneOf, mustMentionAlso, noText, …)
 */
export function gradeGolden(testCase, run) {
  const e = testCase.expect || {};
  const names = run.calls.map(c => c.name);
  const f = [];
  for (const name of new Set(run.unmocked || [])) f.push(`called ${name}, which this golden case doesn't mock`);
  if (e.calls && path(names) !== path(e.calls)) f.push(`tool calls ${path(names)}, expected exactly ${path(e.calls)}`);
  for (const [name, want] of Object.entries(e.args || {})) {
    const got = run.calls.find(c => c.name === name)?.input;
    if (!got) continue; // a missing call is already reported above
    for (const [key, v] of Object.entries(want)) {
      const val = got[key] == null ? "" : String(got[key]);
      const ok = v instanceof RegExp ? v.test(val) : val === String(v);
      if (!ok) f.push(`${name}.${key} was ${JSON.stringify(got[key])}, expected ${v}`);
    }
  }
  if (e.output) f.push(...checkReply({ expect: e.output }, run));
  return f;
}

// Share of each tier against TARGET_MIX: [{ tier, count, share, target }].
export function mixReport(counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(TARGET_MIX).map(([tier, target]) => ({ tier, count: counts[tier] || 0, share: (counts[tier] || 0) / total, target }));
}
export const formatMix = rows => rows.map(r => `${r.tier} ${r.count} (${Math.round(r.share * 100)}%, target ${Math.round(r.target * 100)}%)`).join(" · ");

// Tool names a suite case refers to, so a test can check they're Muse's real tools.
export function toolsNamedBy(testCase) {
  const e = testCase.expect || {};
  return [
    ...(e.tools || []), ...(e.anyOrder || []), ...(e.forbidTools || []), ...(e.first ? [e.first] : []),
    ...(e.before || []).flat(), ...(e.calls || []), ...Object.keys(e.args || {}), ...Object.keys(testCase.mocks || {})
  ];
}
export const skillsNamedBy = testCase => [...(testCase.expect?.skills || []), ...(testCase.expect?.forbidSkills || [])];
