// Dec 23: a résumé whose header says "LinkedIn | Github" as links was saved
// without the addresses, so the profile couldn't be filled from it and the PDFs
// Muse attached had two dead words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { extractText, withLinks } from "../server/platform/documents/extract.js";
import { resumePdf, linkedLine } from "../server/platform/documents/resume-pdf.js";
import { contactFromResume, missingContact } from "../public/js/features/jobs/profile.js";
import { applicantFacts } from "../server/agent/context/applicant.js";
import browser from "../server/agent/tools/browser.js";

const LI = "https://www.linkedin.com/in/avery-quinn-48301555", GH = "https://github.com/averyq";
const BODY = "\n\nEXPERIENCE\nSenior Product Manager, Acme, 2019 - 2025\n- Led AI products.\n\nEDUCATION\nMS Computer Science";
const uris = async bytes => (await PDFDocument.load(bytes)).getPages().flatMap(p => (p.node.Annots()?.asArray() || []).map(r => p.doc.context.lookup(r).lookup(PDFName.of("A")).lookup(PDFName.of("URI")).decodeText()));

// A PDF like Word exports: the header is one line, the links are rectangles over its words.
async function wordPdf({ oneRun }) {
  const doc = await PDFDocument.create(), page = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Helvetica);
  const parts = ["Austin, TX|(512) 555-0147|avery@quinnmail.net|", "LinkedIn", "|", "Github"], links = { 1: LI, 3: GH };
  page.drawText("Avery Quinn", { x: 50, y: 740, size: 16, font });
  if (oneRun) page.drawText(parts.join(""), { x: 50, y: 720, size: 10, font });
  let x = 50;
  parts.forEach((s, i) => {
    const w = font.widthOfTextAtSize(s, 10);
    if (!oneRun) page.drawText(s, { x, y: 720, size: 10, font });
    if (links[i]) page.node.addAnnot(doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [x, 718, x + w, 730], A: { S: "URI", URI: PDFString.of(links[i]) } })));
    x += w;
  });
  page.node.addAnnot(doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [100, 718, 200, 730], A: { S: "URI", URI: PDFString.of("mailto:avery@quinnmail.net") } })));
  page.drawText("EXPERIENCE", { x: 50, y: 690, size: 11, font });
  return Buffer.from(await doc.save());
}

test("a PDF's hidden links are kept, whether each word is its own text or the line is one", async () => {
  for (const oneRun of [false, true]) {
    const text = await extractText(await wordPdf({ oneRun }), "application/pdf", "cv.pdf");
    assert.match(text, /Avery Quinn\n/);
    assert.ok(text.includes(`|[LinkedIn](${LI})|[Github](${GH})`), `oneRun ${oneRun}: ${text}`);
    assert.ok(!text.includes("mailto:"));
    const c = contactFromResume(text);
    assert.deepEqual([c.full, c.city, c.email, c.linkedin, c.github, c.postal], ["Avery Quinn", "Austin, TX", "avery@quinnmail.net", LI, GH, undefined]);
  }
});

test("a Word file's links are kept too", async () => {
  const JSZip = createRequire(import.meta.url)("jszip"), zip = new JSZip();
  const run = t => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="l1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${LI}" TargetMode="External"/></Relationships>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Avery Quinn")}</w:p><w:p>${run("Austin, TX | ")}<w:hyperlink r:id="l1">${run("LinkedIn")}</w:hyperlink></w:p></w:body></w:document>`);
  const text = await extractText(await zip.generateAsync({ type: "nodebuffer" }), "", "cv.docx");
  assert.ok(text.includes(`Austin, TX | [LinkedIn](${LI})`), text);
});

test("links go on the right words, once, and never break an address or an email", () => {
  assert.equal(withLinks("LinkedIn | GitHub", [{ label: "", url: GH }, { label: "", url: LI }]), `[LinkedIn](${LI}) | [GitHub](${GH})`);
  assert.equal(withLinks("linkedin.com/in/avery", [{ label: "linkedin.com/in/avery", url: LI }]), "linkedin.com/in/avery");
  assert.equal(withLinks("me@github.com", [{ label: "", url: GH }]), "me@github.com");
  assert.equal(withLinks("see here", [{ label: "here", url: "javascript:alert(1)" }]), "see here");
  assert.equal(withLinks("Demo and Demo", [{ label: "Demo", url: "https://a.co/1" }, { label: "Demo", url: "https://a.co/2" }]), "[Demo](https://a.co/1) and [Demo](https://a.co/2)");
});

test("digits in a link aren't a phone number or a postal code", () => {
  const text = `Avery Quinn\nAustin, TX | [LinkedIn](https://www.linkedin.com/in/avery-48301-5125550199)${BODY}`;
  assert.deepEqual([contactFromResume(text).postal, contactFromResume(text).phone], [undefined, undefined]);
  const f = applicantFacts({ resumes: [text] });
  assert.deepEqual([f.postal, f.phone, f.linkedin], ["", "", "https://www.linkedin.com/in/avery-48301-5125550199"]);
});

test("the PDF Muse sends has working links: kept ones, written-out ones, and the profile's for bare words", async () => {
  assert.deepEqual((await uris(await resumePdf({ text: `Avery Quinn\nAustin, TX|[LinkedIn](${LI})|[Github](${GH})${BODY}` }))), [LI, GH]);
  assert.deepEqual(await uris(await resumePdf({ text: `Avery Quinn\nAustin, TX | github.com/averyq${BODY}` })), [GH]);
  assert.deepEqual(await uris(await resumePdf({ text: `Avery Quinn\nAustin, TX|LinkedIn|Github${BODY}\n- Grew LinkedIn followers.`, links: { linkedin: "linkedin.com/in/averyq", github: GH } })), ["https://linkedin.com/in/averyq", GH], "header only");
  assert.deepEqual(await uris(await resumePdf({ text: `Avery Quinn\nAustin, TX|LinkedIn|Github${BODY}` })), [], "no address known: plain words, as before");
  const back = await extractText(Buffer.from(await resumePdf({ text: `Avery Quinn\nAustin, TX|[LinkedIn](${LI})|[Github](${GH})${BODY}` })), "application/pdf");
  assert.ok(back.includes(`[LinkedIn](${LI})`) && back.includes("Austin, TX|"), back);
  assert.deepEqual(linkedLine("see github.com/averyq/tool.").links, [{ start: 4, end: 26, url: "https://github.com/averyq/tool" }]);
  assert.equal(linkedLine(`[LinkedIn](${LI}) here`).text, "LinkedIn here");
  // A linked word pushed to a wrapped line keeps its link.
  assert.deepEqual(await uris(await resumePdf({ text: `Avery Quinn\n${"many words ".repeat(14)}[LinkedIn](${LI})${BODY}` })), [LI]);
});

test("attaching an old tailored résumé uses the links from the profile", async () => {
  let sent; const ctx = { data: { applicant: { linkedin: LI } }, docs: async () => [{ id: "d1", title: "Résumé — Acme · PM", text: `Avery Quinn\nAustin, TX|LinkedIn|Github${BODY}` }],
    clientTool: async (name, input) => name === "browser_snapshot" ? { title: "Apply", url: "https://jobs.lever.co/acme/1/apply", text: "Apply" } : name === "browser_fields" ? { fields: [{ selector: "#r", label: "Resume", type: "file" }] } : (sent = input, { attached: input.name }) };
  await browser.tools.find(t => t.name === "browser_attach_resume").run({ selector: "#r", doc_id: "d1" }, ctx, { act() {} });
  assert.deepEqual(await uris(Buffer.from(sent.base64, "base64")), [LI]);
});

test("the profile note tells a missing detail from a lost link", () => {
  assert.deepEqual(missingContact(`Avery Quinn\nAustin, TX|(512) 555-0147|avery@quinnmail.net|LinkedIn|Github${BODY}`), { missing: ["Postal code"], lost: ["LinkedIn", "GitHub"] });
  assert.deepEqual(missingContact(`Avery Quinn\nAustin, TX 78701|(512) 555-0147|avery@quinnmail.net|[LinkedIn](${LI})${BODY}`), { missing: ["GitHub"], lost: [] });
});
