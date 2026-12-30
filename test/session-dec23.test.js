// Dec 23, 3:14-3:20pm: Motive recommended the day after it was applied to, "Please
// proceed with 3" and "2" left to the model, Samsara's form given up on, Tekmetric
// stuck on a question already answered, and résumés that lost degrees and years.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, tailorsResume, U } from "../testkit/agent.js";
import { makeIntents } from "../server/agent/intent/route.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { addToLog, keepApplications, withLog, repoWithLog, logGoal } from "../server/platform/data/job-log.js";
import { sentBefore } from "../server/agent/workflows/apply/confirm.js";
import { alreadyDecided, saveShortlist } from "../server/agent/workflows/find-jobs/shortlist.js";
import { nthPosting, waitingAnswer } from "../server/agent/intent/replies.js";
import { sameQuestion, requiredQuestions, isFollowUp } from "../server/agent/forms/fields.js";
import { acceptAnswers, notApplicable } from "../server/agent/workflows/apply/estimates.js";
import { checkTailored, lostFacts } from "../public/js/features/jobs/tailor.js";
import { goalContext } from "../public/js/features/goals/model.js";

const HEARD = "How did you hear about us?", OTHER = 'If you selected "other" above, please share the source here:';
const heard = (value = "") => ({ label: HEARD, required: true, selector: "#q1", type: "text", value, ...(value ? { chosen: true } : {}), options: ["LinkedIn", "Glassdoor", "Indeed", "Other"].map(x => ({ value: x, label: x })) });
const other = () => ({ label: OTHER, required: true, selector: "#q2", type: "text", value: "" });
const MOTIVE = { company: "gomotive", title: "Sr Product Manager - Connected Devices", url: "https://job-boards.greenhouse.io/gomotive/jobs/1" };
const MAIL = { from: "no-reply@gomotive.com", subject: "Thank you for applying to Motive", preview: "We received your application for Sr Product Manager - Connected Devices" };

test("applications are tracked with no goal, and count as decided", async () => {
  const data = {}, repo = repoWithLog({ updateGoal: async () => { throw new Error("no goal"); } }, data, async jobs => { data.jobs = jobs; });
  const ctx = { goals: async () => withLog([], data.jobs), repo };
  const r = await saveShortlist(ctx, {}, [{ company: "Motive", role: MOTIVE.title, url: MOTIVE.url, verdict: "strong", overall: 88 }]);
  assert.deepEqual([r.goal_id, r.saved.length], ["jobs", 1]);
  assert.equal(alreadyDecided(await ctx.goals())(MOTIVE), false, "saved isn't applied");
  await repo.updateGoal("jobs", { application: { company: "Motive", role: MOTIVE.title, status: "applied" } });
  assert.equal(data.jobs.length, 1);
  assert.equal(alreadyDecided(await ctx.goals())(MOTIVE), true);
  await assert.rejects(repo.updateGoal("jobs", { goal: "x" }), /isn't a goal/);
});

test("Gmail's confirmation counts even when nothing was tracked; another role there doesn't", () => {
  assert.equal(sentBefore(MOTIVE, [MAIL]).same, true);
  assert.equal(sentBefore({ ...MOTIVE, title: "Director of Data Science" }, [MAIL]).same, false);
  assert.equal(sentBefore({ company: "Samsara", title: MOTIVE.title, url: "" }, [MAIL]), null);
  assert.equal(sentBefore(MOTIVE, [{ from: "news@gomotive.com", subject: "Fleet tips", preview: "Sr Product Manager Connected Devices" }]), null);
});

test("“Please proceed with 3” opens posting 3; a bare “2” is unchanged", () => {
  const list = "1. [A](https://a.example/1)\n2. [B](https://b.example/2)\n3. [C](https://c.example/3)";
  assert.equal(nthPosting("Please proceed with 3", list), "https://c.example/3");
  assert.equal(nthPosting("continue with the second one", list), "https://b.example/2");
  assert.equal(nthPosting("2", list), null);
});

test("“How did you hear” is one question however it's worded, and the notes can answer it", () => {
  assert.equal(sameQuestion("How did you hear about this opportunity?", HEARD), true);
  assert.equal(sameQuestion("How did you hear about this opportunity?", "Where do you live?"), false);
  const [a] = acceptAnswers({ answers: [{ n: 1, answer: "LinkedIn", basis: "notes" }] }, [heard()]);
  assert.equal(a.value, "LinkedIn"); assert.ok(!a.estimate);
});

test("“If you selected other above” is never asked early, and is skipped when it doesn't apply", () => {
  assert.equal(isFollowUp(other()), true);
  assert.equal(isFollowUp({ label: "If hired, when can you start?" }), false);
  assert.deepEqual(requiredQuestions({ fields: [heard(), other()] }).map(q => q.label), [HEARD]);
  assert.deepEqual(notApplicable({ fields: [heard("LinkedIn"), other()] }), [{ selector: "#q2", value: "Not applicable" }]);
  assert.deepEqual(notApplicable({ fields: [heard("Other"), other()] }), []);
  assert.deepEqual(requiredQuestions({ fields: [heard("Other"), other()] }).map(q => q.label), [OTHER]);
});

test("“linkedin” answers the question Muse is waiting on", () => {
  const prev = { text: `1. ${HEARD}`, applyingTo: { progress: { step: "needs_answers", waiting: [HEARD] } } };
  assert.equal(waitingAnswer("linkedin", prev), "How did you hear about us? linkedin");
  for (const m of ["no", "find me a job", "why do you ask that?"]) assert.equal(waitingAnswer(m, prev), "", m);
});

const base = GOLDEN_CASES.find(c => c.id === "golden-apply-estimates-what-it-can");
const llm = json => ({ async chat() { return { text: "MODEL", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "MODEL" } }; }, json });
const form = () => ({ ...base.app.form, fields: [...base.app.form.fields.filter(f => !["#question_5", "#question_6"].includes(f.selector)), heard(), other()] });

test("Tekmetric's form: a saved answer fills both questions, and nothing is asked", async () => {
  const out = await runApp(llm(tailorsResume), { ...base, memory: [...base.memory, "Application answer — How did you hear about this opportunity?: LinkedIn"], app: { ...base.app, form: form() } });
  assert.equal(out.form.find(f => f.selector === "#q1").value, "LinkedIn");
  assert.equal(out.form.find(f => f.selector === "#q2").value, "Not applicable");
  assert.doesNotMatch(out.text, /MODEL|How did you hear/);
});

test("a résumé whose PDF glued “University2019” keeps its years, and lost education is caught", () => {
  const cv = "Avery Quinn\n\nEDUCATION\nPh.D. Computer Engineering, Iowa State University2019\nM.S. Computer Science, Beijing Institute2008\nB.S. Computer Science, Beijing Institute2006\n";
  const kept = cv.replace(/y2019/, "y, 2019").replace(/e2008/, "e, 2008").replace(/e2006/, "e, 2006");
  assert.ok(!checkTailored(kept, cv).some(p => /2019|2008|2006/.test(p)));
  assert.deepEqual(lostFacts(kept, cv), []);
  const lost = lostFacts("EDUCATION\nPh.D. Computer Engineering, Iowa State University, 2019\nM.S. Computer Science, Beijing Institute", cv);
  assert.match(lost.join("; "), /bachelor's degree is missing/); assert.match(lost.join("; "), /2008, 2006/);
});

const CV = base.app.docs[0].text + "\nB.S. Computer Science, University of Texas, 2008\n";
for (const said of ["Please proceed with 3", "please resubmit to Samsara", "submit to Samsara again", "apply to Samsara"])
test(`Samsara, “${said}”: a bad tailored résumé is redone, Apply is pressed, and the form that loads is filled`, async () => {
  const url = "https://www.samsara.example/company/careers/roles/77";
  const t = setup({ script: [{ text: "MODEL" }], repoSeed: { docs: [{ id: "cv", title: "Avery Quinn résumé", text: CV, t: 1 }, { id: "bad", title: "Résumé — Samsara · Senior PM", text: CV.replace(/\nB\.S.*/, ""), t: 2 }] }, llm: llm(tailorsResume),
    services: { jobPosting: async () => ({ status: 200, json: { closed: false, title: "Senior PM", text: "Own the roadmap for connected products. ".repeat(20), facts: {} } }) } });
  await t.store.saveMessage(U, { id: "a1", role: "assistant", text: `1. [PM at Acme](https://acme.example/jobs/1)\n2. [PM at Beta](https://beta.example/jobs/2)\n3. [Senior PM at Samsara](${url})`, acts: [], t: 1 });
  const { answerWait } = await import("../server/agent/orchestrator/waits.js");
  let open = false; const names = [];
  const emit = (n, d) => { if (n !== "client_tool") return; names.push(d.name);
    const page = { title: "Senior PM at Samsara", url, text: "Senior PM", buttons: open ? [{ text: "Submit application", selector: "#go", submits: true }] : [{ text: "Apply Now", selector: "#apply", submits: false }] };
    const fields = [{ label: "Select region", selector: "#region", type: "select-one", value: "US" }, ...(open ? [{ label: "First Name", required: true, selector: "#f", type: "text", value: "" }, { label: "Email", required: true, selector: "#e", type: "text", value: "" }, { label: "Resume/CV", required: true, selector: "#cv", type: "file", attached: "" }] : [])];
    const result = { browser_open: { opened: url }, browser_focus: { focused: url }, browser_snapshot: page, browser_fields: { title: page.title, url, page: {}, fields }, browser_describe: { text: "Apply Now", submits: false, opensApplication: true }, browser_fill: { filled: ["#f", "#e"], skipped: [], failed: [] } }[d.name] || { clicked: d.input.selector };
    if (d.name === "browser_click") open = true;
    setTimeout(() => answerWait(t.store, U, d.waitId, { result }), 30); };
  const { runTurn } = await import("../server/agent/orchestrator/turn.js");
  await runTurn({ userId: U, input: { tz: "America/Detroit", text: said }, deps: t.deps, emit });
  const tailored = (await t.repo.listDocs()).filter(d => /Samsara/.test(d.title));
  assert.equal(tailored.length, 1, "written again, in place of the old one");
  assert.equal(tailored[0].rewrites, 1);
  assert.ok(tailored.some(d => /B\.S\./.test(d.text)));
  const at = names.indexOf("browser_click");
  assert.ok(at > 0 && names.indexOf("browser_fill") > at, names.join(","));
});

test("a job named from Muse's own list, titled as in the real chat", () => {
  const list = "1. **[Applied Product Manager, AI Agents - Remote - DC; Remote - NYC; Remote - SF Bay Area at Samsara](https://job-boards.greenhouse.io/samsara/jobs/8439071)**  \n   - **Fit Score:** 64/100\n\n2. **[Staff Software Engineer – AI-Native Development at Simspace Corporation](https://jobs.ashbyhq.com/simspace/1)**";
  const it = makeIntents([{ role: "assistant", text: list }, { role: "assistant", text: "You can apply through the [Samsara job posting](https://www.samsara.com/company/careers/roles/8439071)." }]);
  const job = it.trackedJob("please resubmit to Samsara", []);
  assert.deepEqual([job.company, job.role, job.url], ["Samsara", "Applied Product Manager, AI Agents", "https://job-boards.greenhouse.io/samsara/jobs/8439071"]);
  assert.equal(it.wantsToApply("can you resubmit the application to Samsara"), true);
  assert.equal(it.wantsToApply("submit to Samsara"), true);
  assert.equal(it.jobInChat("Simspace Corporation").role, "Staff Software Engineer – AI-Native Development");
  assert.equal(it.jobInChat("tell me a joke"), null);
});

test("the log reads as applications, not as a goal, and deleting a goal keeps what was applied to", async () => {
  assert.match(goalContext(logGoal(addToLog([], [{ company: "Motive", role: "PM", status: "applied" }]))), /tracked without a goal/);
  const kept = keepApplications([{ company: "Motive", role: "PM", status: "applied" }], [{ company: "Toast", role: "PM", status: "applied" }, { company: "Motive", role: "PM", status: "saved" }]);
  assert.deepEqual(kept.map(a => `${a.company} ${a.status}`).sort(), ["Motive applied", "Toast applied"]);
});
