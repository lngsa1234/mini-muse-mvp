// Dec 15 15:21: "can you submit to another application" → the model asked for
// "the company, title, and link". find_jobs had ranked Via (74, strong),
// ParallelPartners (69, possible, résumé already tailored) and Bounteous (55),
// but saving them was left to the model, which never did: only Toast was tracked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, U } from "../testkit/agent.js";
import { answerWait } from "../server/agent/orchestrator/waits.js";
import { ANOTHER_JOB } from "../server/agent/intent/request.js";
import { nextJobs, proposeNext, toSave, saveShortlist, jobGoal } from "../server/agent/workflows/find-jobs/shortlist.js";
import { pickedFromList, proposedIn } from "../server/agent/intent/replies.js";
import { normApplication, upsertApplication } from "../public/js/features/goals/model.js";

const TOAST = "https://careers.toasttab.com/jobs/senior-principal-product-manager-vision-ai-experiences-remote-united-states?gh_jid=8402925";
const VIA = "https://job-boards.greenhouse.io/via/jobs/8951205002";
const PP = "https://jobs.smartrecruiters.com/ParallelPartners1/744000154977955";
const ranked = [
  { rank: 1, company: "toast", role: "Senior Principal Product Manager - Vision AI Experiences", url: "https://job-boards.greenhouse.io/toast/jobs/8402925", overall: 78, verdict: "strong", dealbreakers: 0 },
  { rank: 2, company: "via", role: "Senior Product Manager, AI Labs at Via", url: VIA, overall: 74, verdict: "strong", dealbreakers: 0 },
  { rank: 3, company: "ParallelPartners1", role: "Senior Technical Product Manager - AI Agents", url: PP, overall: 69, verdict: "possible", dealbreakers: 0 },
  { rank: 4, company: "bounteous", role: "Technical AI Product Manager", url: "https://jobs.lever.co/bounteous/1", overall: 55, verdict: "possible", dealbreakers: 0 },
  { rank: 5, company: "workiva", role: "AI Platform Product Manager", url: "https://w/1", overall: 48, verdict: "weak", dealbreakers: 0 },
  { rank: 6, company: "acme", role: "Senior PM", url: "https://a/1", overall: 70, verdict: "possible", dealbreakers: 1 }
];
const goal = apps => ({ id: "g1", goal: "Land at least one interview within 30 days", t: 1, steps: [], applications: apps });
const toast = { company: "Toast", role: "Senior Principal Product Manager - Vision AI Experiences", status: "drafted", url: TOAST };

test("the user's words ask for another job; naming a company doesn't", () => {
  for (const s of ["can you submit to another application", "apply to the next one", "let's do a different job", "submit another one", "apply for another"]) assert.ok(ANOTHER_JOB.test(s), s);
  for (const s of ["submit the Toast application", "please try again", "enter the code"]) assert.ok(!ANOTHER_JOB.test(s), s);
});

test("find_jobs' good fits are what gets saved: strong/possible, no dealbreakers, not already tracked (same link counts)", () => {
  const g = goal([{ ...toast, url: "https://job-boards.greenhouse.io/toast/jobs/8402925" }]);
  const out = toSave(g, ranked);
  assert.deepEqual(out.map(a => a.company), ["via", "ParallelPartners1", "bounteous"]);
  assert.deepEqual([out[0].status, out[0].fit, out[0].url], ["saved", 74, VIA]);
});

test("saveShortlist writes them on the job goal in code", async () => {
  const goals = [goal([toast]), { id: "g0", goal: "Plan a trip", applications: [] }];
  const writes = [];
  const ctx = { goals: async () => goals, repo: { updateGoal: async (id, body) => { writes.push([id, normApplication(body.application)]); } }, changed: () => {} };
  const r = await saveShortlist(ctx, { turnActions: () => [] }, ranked);
  assert.equal(r.goal_id, "g1");
  assert.deepEqual(writes.map(w => [w[0], w[1].company, w[1].fit]), [["g1", "via", 74], ["g1", "ParallelPartners1", 69], ["g1", "bounteous", 55]]);
  assert.equal(jobGoal(goals).id, "g1");
});

test("the fit score survives on the tracker and an update without it keeps it", () => {
  const a = normApplication({ company: "via", role: "PM", status: "saved", fit: 74 });
  assert.equal(a.fit, 74);
  const [b] = upsertApplication([a], normApplication({ company: "via", role: "PM", status: "drafted" }));
  assert.deepEqual([b.status, b.fit], ["drafted", 74]);
});

test("next jobs: tailored first, then by fit; the current application is skipped", () => {
  const goals = [goal([toast,
    { company: "bounteous", role: "Technical AI Product Manager", status: "saved", fit: 55 },
    { company: "via", role: "Senior Product Manager, AI Labs at Via", status: "saved", fit: 74, url: VIA },
    { company: "ParallelPartners1", role: "Senior Technical Product Manager - AI Agents", status: "drafted", fit: 69, url: PP },
    { company: "Old", role: "PM", status: "applied", fit: 99 }])];
  const list = nextJobs(goals, [{ company: "Toast", role: "Senior Principal Product Manager - Vision AI Experiences" }]);
  assert.deepEqual(list.map(a => a.company), ["ParallelPartners1", "via", "bounteous"]);
  const text = proposeNext(list);
  assert.match(text, /^Next up: \*\*ParallelPartners1 — Senior Technical Product Manager - AI Agents \(fit 69\)\*\*, with a tailored résumé ready\. Want me to apply to it\?/);
  assert.match(text, /\n2\. via — Senior Product Manager, AI Labs at Via \(fit 74\)\n3\. bounteous/);
  assert.equal(pickedFromList("2", text), "via");
  assert.equal(pickedFromList("1", text), "ParallelPartners1");
  assert.equal(pickedFromList("21 days", text), null);
  assert.deepEqual(proposedIn(text), { company: "ParallelPartners1", role: "Senior Technical Product Manager - AI Agents" });
  assert.match(proposeNext([]), /no other job on your tracker.*find jobs/);
});

async function drive(t, running, answer) {
  let seen = 0, done = false, out;
  running.then(m => { done = true; out = m; }, e => { done = true; out = e; });
  while (!done) {
    const reqs = t.events.filter(e => e[0] === "client_tool").map(e => e[1]);
    for (; seen < reqs.length; seen++) await answerWait(t.store, U, reqs[seen].waitId, { result: answer(reqs[seen]) });
    await new Promise(r => setTimeout(r, 5));
  }
  return out;
}

test("Dec 15 replay: 'can you submit to another application' is answered by code from the tracker; '2' starts that job", async () => {
  const apps = [toast,
    { company: "via", role: "Senior Product Manager, AI Labs at Via", status: "saved", fit: 74, url: VIA },
    { company: "ParallelPartners1", role: "Senior Technical Product Manager - AI Agents", status: "drafted", fit: 69, url: PP }];
  const t = setup({ repoSeed: { goals: [goal(apps)], docs: [{ id: "d9", title: "Résumé — via · Senior Product Manager, AI Labs at Via", text: "Avery Quinn" }] }, script: [{ text: "MODEL: I'll need the job details (like the company, title, and link)." }, { text: "ok" }] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: "Not finished yet: Toast emailed a verification code…", acts: [], applyingTo: { company: "Toast", role: toast.role, url: TOAST, goal_id: "g1", step: "code", code: "GKB35" }, t: 1 });
  const first = await drive(t, t.turn({ text: "can you submit to another application" }), () => ({}));
  assert.doesNotMatch(first.text, /MODEL/);
  assert.match(first.text, /^Next up: \*\*ParallelPartners1 — Senior Technical Product Manager - AI Agents \(fit 69\)\*\*/);
  assert.match(first.text, /2\. via — Senior Product Manager, AI Labs at Via \(fit 74\)/);
  assert.ok(!first.applyingTo, "still on Toast (waiting for its code) until the user picks");
  assert.ok(!t.events.some(e => e[0] === "client_tool"), "nothing touched in Chrome yet");

  const second = await drive(t, t.turn({ text: "2" }), req => req.name === "browser_focus" ? { focused: VIA, opened: false } : req.name === "browser_snapshot" ? { title: "X / Home", url: "https://x.com/home", text: "home", buttons: [] } : {});
  const focus = t.events.filter(e => e[0] === "client_tool").map(e => e[1]).find(r => r.name === "browser_focus");
  assert.equal(focus.input.company, "via");
  assert.equal(second.applyingTo.company, "via");
});

test("a saved job with no tailored résumé gets one before Chrome is touched", async () => {
  const apps = [toast, { company: "via", role: "Senior Product Manager, AI Labs at Via", status: "saved", fit: 74, url: VIA }];
  const cv = "Avery Quinn\navery@quinnmail.net · Round Rock, TX\n\nExperience\nSenior Product Manager — Acme Robotics, 2019 - 2025\n- Led computer vision and AI agent products end to end.\n\nEducation\nMS Computer Science";
  const t = setup({ repoSeed: { goals: [goal(apps)], docs: [{ id: "d1", title: "Avery resume", text: cv }] }, services: { webOpen: async () => ({ status: 200, json: { text: "posting ".repeat(60) } }) }, script: [{ text: "ok" }] });
  t.llm.json = async () => ({ resume: cv.replace("Led", "Led AI Labs-style"), changes: ["Led with AI"], gaps: [] });
  await t.store.saveMessage(U, { id: "m1", role: "assistant", text: proposeNext(nextJobs([goal(apps)], { company: "Toast" })), acts: [], t: 1 });
  const msg = await drive(t, t.turn({ text: "yes" }), req => req.name === "browser_focus" ? { focused: VIA, opened: false } : req.name === "browser_snapshot" ? { title: "X / Home", url: "https://x.com/home", text: "home", buttons: [] } : {});
  assert.ok(t.repo.data.docs.some(d => /^Résumé — via · Senior Product Manager, AI Labs/.test(d.title)), t.repo.data.docs.map(d => d.title).join(" | "));
  assert.equal(t.repo.data.goals[0].applications.find(a => a.company === "via").status, "drafted");
  assert.equal(t.repo.data.goals[0].applications.find(a => a.company === "via").fit, 74);
  assert.equal(msg.applyingTo.company, "via");
});
