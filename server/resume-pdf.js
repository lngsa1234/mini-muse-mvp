/*
 * A tailored résumé (plain text: a contact header, simple headings and "- "
 * bullets, as tailor_resume writes it) -> a one-column US Letter PDF, so the
 * Browser Bridge can attach it to an application's upload field.
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const PAGE = { w: 612, h: 792, margin: 54 };
const SIZE = { name: 17, heading: 11.5, body: 10.2 };
const LEAD = 1.32;

// Standard fonts only cover Windows-1252. Map common typography to it and drop
// anything else (a CJK name on a header line, an emoji) rather than failing.
const SWAP = { "‐": "-", "‑": "-", "−": "-", " ": " ", " ": " ", " ": " ", "●": "•", "▪": "•", "‣": "•", "⁃": "-" };
function encodable(font) {
  return text => [...String(text)].map(ch => SWAP[ch] ?? ch).filter(ch => { try { font.encodeText(ch); return true; } catch { return false; } }).join("");
}

// A heading: "# Experience", "EXPERIENCE", or a short line ending in ":".
export const isHeading = line => /^#{1,3}\s+\S/.test(line)
  || (/^[A-Z][A-Z &/,'()-]{2,40}:?$/.test(line) && /[A-Z]{3}/.test(line))
  || (/^[A-Z][\w &/,'()-]{2,30}:$/.test(line));

export async function resumePdf({ text, title = "Résumé" }) {
  const doc = await PDFDocument.create();
  doc.setTitle(String(title)); doc.setCreator("Mini Muse"); doc.setProducer("Mini Muse");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const clean = encodable(regular);
  const width = PAGE.w - PAGE.margin * 2;

  let page = doc.addPage([PAGE.w, PAGE.h]), y = PAGE.h - PAGE.margin;
  const room = need => { if (y - need < PAGE.margin) { page = doc.addPage([PAGE.w, PAGE.h]); y = PAGE.h - PAGE.margin; } };

  // Word-wrap `words` to `max` points; a word longer than a line is split.
  const wrap = (str, font, size, max) => {
    const lines = []; let cur = "";
    for (let word of str.split(/\s+/).filter(Boolean)) {
      while (font.widthOfTextAtSize(word, size) > max) {
        let n = word.length; while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > max) n--;
        if (cur) { lines.push(cur); cur = ""; }
        lines.push(word.slice(0, n)); word = word.slice(n);
      }
      const next = cur ? cur + " " + word : word;
      if (font.widthOfTextAtSize(next, size) <= max) cur = next; else { lines.push(cur); cur = word; }
    }
    if (cur) lines.push(cur);
    return lines;
  };
  const write = (str, { font = regular, size = SIZE.body, x = 0, indent = 0, color = rgb(0.1, 0.1, 0.12) } = {}) => {
    for (const [i, line] of wrap(str, font, size, width - x - indent).entries()) {
      room(size * LEAD);
      y -= size * LEAD;
      page.drawText(line, { x: PAGE.margin + x + (i ? indent : 0), y, size, font, color });
    }
  };

  const lines = String(text || "").replace(/\r/g, "").split("\n").map(l => clean(l.replace(/\s+$/, "")));
  let first = true;
  for (const raw of lines) {
    const line = raw.trim().replace(/\*\*(.+?)\*\*/g, "$1");
    if (!line) { y -= SIZE.body * 0.55; continue; }
    if (first) { write(line.replace(/^#+\s*/, ""), { font: bold, size: SIZE.name }); y -= 3; first = false; continue; }
    if (isHeading(line)) {
      y -= 6; room(SIZE.heading * LEAD + 6);
      write(line.replace(/^#+\s*/, "").replace(/:$/, "").toUpperCase(), { font: bold, size: SIZE.heading, color: rgb(0.12, 0.2, 0.35) });
      page.drawLine({ start: { x: PAGE.margin, y: y - 3 }, end: { x: PAGE.w - PAGE.margin, y: y - 3 }, thickness: 0.6, color: rgb(0.75, 0.78, 0.82) });
      y -= 5; continue;
    }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      room(SIZE.body * LEAD);
      page.drawText("•", { x: PAGE.margin + 4, y: y - SIZE.body * LEAD, size: SIZE.body, font: regular });
      write(bullet[1], { x: 14 });
      continue;
    }
    write(line);
  }
  return doc.save();
}

// "Ling Wang Resume - ParallelPartners.pdf": the résumé's first line when it
// looks like a name, plus the company from the document title.
export function resumeFileName({ text, title = "" }) {
  const name = String(text || "").split("\n").map(l => l.replace(/^#+\s*/, "").trim()).find(Boolean) || "";
  const who = /^[\p{L}][\p{L} .'-]{1,40}$/u.test(name) && !isHeading(name) ? name : "";
  // Tailored titles read "Résumé — Toast · Senior Principal PM - Vision AI": the
  // company sits between the dash and the "·" (older ones end with the company).
  const t = String(title);
  const company = (t.includes("·") ? t.match(/[—–]\s*([^·—–]+?)\s*·/)?.[1] : t.match(/[—–-]\s*([^—–-]+?)\s*$/)?.[1] || "")
    ?.replace(/\b(?:senior|staff|principal|lead)?\s*(?:technical\s+)?(?:product\s+manager|pm|tpm)\b.*$/i, "").trim() || "";
  const base = [who ? `${who} Resume` : "Resume", company].filter(Boolean).join(" - ");
  return base.replace(/[^\p{L}\p{N} ._-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) + ".pdf";
}
