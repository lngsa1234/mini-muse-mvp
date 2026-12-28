// Dec 28, 1:05-1:08pm, a SmartRecruiters form: Muse could read one field of it (the
// profile photo), called the application "ready" with nothing filled in, put the
// résumé in the photo field, and opened the posting in a new tab each time.
// The company is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tailorsResume } from "../testkit/agent.js";
import { runApp } from "../evals/engine/run-full-app.mjs";
import { GOLDEN_CASES } from "../evals/engine/collect-cases.js";
import { resumeUpload, unreadableForm, takesResume } from "../server/agent/workflows/apply/form.js";
import { savedForm } from "../server/agent/intent/target.js";

const photo = { label: "Upload profile image", type: "file", accept: ".bmp,.gif,.jpeg,.jpg,.png,.webp", attached: "", required: false, selector: 'input[name="file-upload-1"]' };
const drop = (label, n, attached = "") => ({ label: `${label}: Choose a file or drop it here`, type: "file", accept: ".doc, .docx, .pdf", attached, required: false, selector: `oc-apply-with-resume > x-dropzone >>> #drop-${n}` });
const page = { title: "Easy apply - Technical Product Manager - Harbor Lane Systems", url: "https://jobs.smartrecruiters.com/oneclick-ui/company/HarborLane/publication/1",
  text: "Technical Product Manager\nEasy Apply\nPersonal information\nFields marked with * are required.\nExperience\nEducation\nResume\nMessage to the Hiring Team\nSubmit", buttons: [{ text: "Upload profile image", selector: "#b", submits: false }], links: [] };

test("a form Muse can see but not read is recognised; readable forms and postings aren't", () => {
  assert.equal(unreadableForm(page, { fields: [photo], page: {} }), true);
  assert.equal(unreadableForm(page, { fields: [], page: {} }), true);
  assert.equal(unreadableForm(page, { fields: [{ label: "First name", type: "text" }, { label: "Email", type: "text" }], page: {} }), false);
  assert.equal(unreadableForm(page, { fields: [{ label: "Do you need sponsorship?", type: "text", required: true }], page: {} }), false, "a questions-only page is readable");
  assert.equal(unreadableForm({ ...page, text: "About the role. Send your resume. Requirements: education, experience. Submit your application today." }, { fields: [], page: {} }), false, "a posting");
  assert.equal(unreadableForm(page, { fields: [{ label: "Password", type: "password", sensitive: true }], page: { password_fields: 1 } }), false, "a sign-in");
});

test("résumés never go in an image field; the résumé section beats the autofill box, once", () => {
  assert.equal(takesResume(photo), false);
  assert.equal(takesResume({ label: "Photo", type: "file", accept: "" }), false);
  assert.equal(takesResume({ label: "Resume/CV", type: "file", accept: "" }), true);
  assert.equal(takesResume({ label: "Upload", type: "file", accept: "image/*,.pdf" }), true);
  assert.equal(resumeUpload({ fields: [photo] }), null);
  assert.equal(resumeUpload({ fields: [drop("Easy Apply", 2), photo, drop("Resume", 1)] }).selector.endsWith("#drop-1"), true);
  assert.equal(resumeUpload({ fields: [drop("Easy Apply", 2), drop("Resume", 1, "A.pdf")] }), null);
});

test("browser_attach_resume refuses the photo field, even when it's the only upload", async () => {
  const sent = [];
  const mod = (await import("../server/agent/tools/browser.js")).default;
  const attach = mod.tools.find(t => t.name === "browser_attach_resume");
  const ctx = { docs: async () => [{ id: "cv", title: "Résumé — Avery Quinn", text: "Avery Quinn\nEXPERIENCE\nPM" }], clientTool: async (name, input) => { if (name === "browser_upload") sent.push(input); return name === "browser_snapshot" ? page : { fields: [photo], page: {} }; } };
  await assert.rejects(attach.run({ selector: photo.selector, doc_id: "cv" }, ctx, { act() {} }), /image|photo/i);
  assert.deepEqual(sent, []);
});

test("the form this chat already opened is used, not its posting", () => {
  const posting = "https://jobs.smartrecruiters.com/HarborLane/1-tpm";
  const job = { company: "HarborLane", role: "TPM", url: posting };
  const prev = { company: "HarborLane", role: "TPM", url: page.url, progress: { step: "form_open" } };
  assert.equal(savedForm(job, prev, "can you fill out the application"), page.url);
  assert.equal(savedForm(job, prev, `apply to ${posting}`), "", "the user gave a link");
  assert.equal(savedForm({ ...job, company: "Other" }, prev, "apply"), "");
  assert.equal(savedForm({ ...job, role: "Designer", url: "https://x.example/2" }, prev, "apply"), "", "another job there");
  assert.equal(savedForm(job, { ...prev, submitted_at: "2026-12-28" }, "apply"), "", "already sent");
  assert.equal(savedForm(job, { ...prev, progress: { step: "picked" } }, "apply"), "", "no form opened yet");
});

// The whole turn, on simulated Chrome.
const base = GOLDEN_CASES.find(c => c.id === "golden-apply-estimates-what-it-can");
const llm = json => ({ async chat() { return { text: "MODEL", toolUses: [], stopReason: "stop", assistantMessage: { role: "assistant", content: "MODEL" } }; }, json });
const turn = (app, chat) => runApp(llm(tailorsResume), { ...base, chat, user: "Please proceed with 1", app: { ...base.app, ...app } });
const chat = [{ role: "assistant", text: `1. [Technical Product Manager at HarborLane](${page.url})\n2. [PM at Beta](https://beta.example/jobs/2)` }];

test("replay, Dec 28: an unreadable form gets a plain answer, no résumé in the photo, no Submit", async () => {
  const out = await turn({ page, form: { title: page.title, url: page.url, page: {}, fields: [photo] } }, chat);
  assert.match(out.text, /can't read its form/); assert.match(out.text, /haven't filled in or attached anything/);
  assert.doesNotMatch(out.text, /MODEL|Submit now/);
  assert.equal(out.form[0].attached, "");
  assert.ok(!out.calls.some(c => ["browser_attach_resume", "browser_fill"].includes(c.name)), JSON.stringify(out.calls.map(c => c.name)));
});

test("the same form, read by the new extension: filled in, résumé in its own section", async () => {
  const at = (id, label, type = "text", more = {}) => ({ selector: `#${id} >>> #${id}`, label, type, required: false, value: "", ...more });
  const fields = [drop("Easy Apply", 2), photo, at("first-name-input", "First name", "text", { required: true }), at("last-name-input", "Last name", "text", { required: true }),
    at("email-input", "Email", "email", { required: true }), at("confirm-email-input", "Confirm your email", "email", { required: true }), at("phone", "Phone number", "tel"), at("linkedin-input", "LinkedIn"),
    drop("Resume", 1), { selector: "#noPolicy >>> #noPolicy", label: "Your application will trigger some processing of your personal data. See the privacy notice.", type: "checkbox", required: true, checked: false }];
  const out = await turn({ approve: false, page: { ...page, buttons: [{ text: "Submit", selector: "#send >>> button", submits: true }] }, form: { title: page.title, url: page.url, page: {}, fields } }, chat);
  const got = l => out.form.find(f => f.label.startsWith(l));
  for (const l of ["First name", "Last name", "Email", "Confirm your email", "Phone number"]) assert.ok(got(l).value, l);
  assert.equal(got("Email").value, got("Confirm").value);
  assert.ok(got("Resume").attached); assert.ok(!got("Easy Apply").attached && !got("Upload profile").attached);
  assert.equal(got("Your application").checked, true);
  assert.equal(out.submitted, false);
  assert.doesNotMatch(out.text, /MODEL/);
});

test("replay, Dec 28 1:07pm: “fill out the application” goes back to the open form, not to the posting", async () => {
  const posting = "https://jobs.smartrecruiters.com/HarborLane/1-technical-product-manager", role = "Technical Product Manager";
  const said = [{ role: "assistant", text: `You can apply here: [Application Page](${posting}).`, applyingTo: { company: "HarborLane", role, url: page.url, progress: { step: "ready" } } }];
  const { runTurn } = await import("../server/agent/orchestrator/turn.js");
  const { answerWait } = await import("../server/agent/orchestrator/waits.js");
  const { setup, U } = await import("../testkit/agent.js");
  const t = setup({ script: [{ text: "MODEL" }], repoSeed: { docs: base.app.docs, goals: [{ id: "g1", goal: "Land a PM interview", steps: [], applications: [{ company: "HarborLane", role, url: posting, status: "drafted" }] }] }, llm: llm(tailorsResume) });
  await t.store.saveMessage(U, { id: "a1", acts: [], t: 1, ...said[0] });
  const went = [];
  const emit = (n, d) => { if (n !== "client_tool") return;
    if (["browser_open", "browser_focus"].includes(d.name)) went.push(d.input.url);
    const result = { browser_snapshot: page, browser_fields: { title: page.title, url: page.url, page: {}, fields: [photo] }, browser_open: { opened: d.input.url, reused: true }, browser_focus: { focused: d.input.url } }[d.name] || {};
    setTimeout(() => answerWait(t.store, U, d.waitId, { result }), 20); };
  await runTurn({ userId: U, input: { tz: "America/Detroit", text: "I click on it and it now goes to the application page. can you fill out the application" }, deps: t.deps, emit });
  assert.ok(went.length > 0);
  assert.deepEqual([...new Set(went)], [page.url]);
});
