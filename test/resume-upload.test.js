// Attaching the tailored résumé to an application's upload field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { resumePdf, resumeFileName, isHeading } from "../server/platform/documents/resume-pdf.js";
import browser from "../server/agent/tools/browser.js";

const RESUME = "Avery Quinn\nAustin, TX · avery@quinnmail.net\n\nEXPERIENCE\nProduct Manager, Acme · 2020–2024\n- Led the payments platform – “zero to one”.\n\nEducation:\nB.S., Example University 東京";
const tool = name => browser.tools.find(t => t.name === name);

test("a tailored résumé becomes a valid PDF; characters the font lacks are dropped, not fatal", async () => {
  const bytes = await resumePdf({ text: RESUME + "\n" + "- long bullet ".repeat(400), title: "Résumé — Acme" });
  const doc = await PDFDocument.load(bytes);
  assert.ok(doc.getPageCount() >= 2, "long résumés flow onto more pages");
  assert.equal(doc.getTitle(), "Résumé — Acme");
});

test("headings and file names", () => {
  for (const h of ["EXPERIENCE", "# Skills", "Education:", "WORK HISTORY"]) assert.ok(isHeading(h), h);
  for (const t of ["Product Manager, Acme · 2020–2024", "- Led it", "Austin, TX"]) assert.ok(!isHeading(t), t);
  assert.equal(resumeFileName({ text: RESUME, title: "Résumé — Acme" }), "Avery Quinn Resume - Acme.pdf");
  assert.equal(resumeFileName({ text: "EXPERIENCE\n…", title: "Résumé" }), "Resume.pdf");
});

test("browser_attach_resume sends the Library résumé as a PDF to the upload field", async () => {
  const sent = [], acts = [];
  const ctx = { docs: async () => [{ id: "d1", title: "Résumé — Acme Senior PM", text: RESUME }], clientTool: async (name, input) => { if (name === "browser_snapshot") return { title: "Senior PM – Acme", url: "https://jobs.lever.co/acme/1/apply", text: "Apply" }; if (name === "browser_fields") return { fields: [{ selector: "frame:3 #resume", label: "Resume/CV", type: "file" }, { selector: "frame:3 #cover", label: "Cover Letter", type: "file" }] }; sent.push([name, input]); return { attached: input.name, bytes: 1 }; } };
  const out = await tool("browser_attach_resume").run({ selector: "frame:3 #resume", doc_id: "d1" }, ctx, { act: a => acts.push(a) });
  assert.equal(sent[0][0], "browser_upload");
  assert.equal(sent[0][1].selector, "frame:3 #resume");
  assert.equal(sent[0][1].mime, "application/pdf");
  assert.equal(Buffer.from(sent[0][1].base64, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.equal(out.from, "Résumé — Acme Senior PM");
  assert.deepEqual(acts, ["attached Avery Quinn Resume - Acme.pdf"]);
});

test("browser_attach_resume refuses a missing doc or one that isn't a résumé", async () => {
  const ctx = { docs: async () => [{ id: "n1", title: "Trip notes", text: "Day 1: museums" }], clientTool: async () => { throw new Error("should not upload"); } };
  await assert.rejects(tool("browser_attach_resume").run({ selector: "#f", doc_id: "zz" }, ctx, { act() {} }), /No document zz/);
  await assert.rejects(tool("browser_attach_resume").run({ selector: "#f", doc_id: "n1" }, ctx, { act() {} }), /doesn't look like a résumé/);
});

test("browser_attach_resume finds the résumé upload when the model's selector is wrong", async () => {
  const sent = [];
  const fieldsWith = files => async (name, input) => { if (name === "browser_snapshot") return { title: "Apply", url: "https://boards.greenhouse.io/acme/jobs/1", text: "" }; if (name === "browser_fields") return { fields: files }; sent.push([name, input.selector]); return { attached: input.name }; };
  const docs = async () => [{ id: "d1", title: "Résumé — Acme", text: RESUME }];
  await tool("browser_attach_resume").run({ selector: "#upload-resume", doc_id: "d1" }, { docs, clientTool: fieldsWith([{ selector: "frame:3 #cover", label: "Cover Letter", type: "file" }, { selector: "frame:3 #resume", label: "Resume/CV", type: "file" }]) }, { act() {} });
  assert.deepEqual(sent, [["browser_upload", "frame:3 #resume"]]);
  await assert.rejects(tool("browser_attach_resume").run({ selector: "#x", doc_id: "d1" }, { docs, clientTool: fieldsWith([{ selector: "#a", label: "Portfolio", type: "file" }, { selector: "#b", label: "Cover Letter", type: "file" }]) }, { act() {} }), /Upload fields on the page: Portfolio \(#a\), Cover Letter \(#b\)/);
});
