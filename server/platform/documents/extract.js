/*
 * Extract searchable plain text from an uploaded file.
 * ---------------------------------------------------------------------------
 * Best-effort: returns "" for unknown/unreadable types. The caller rejects
 * uploads with no extractable text, since only the text is stored.
 *
 * A link hidden behind a word is kept as [LinkedIn](https://…): a résumé's
 * "LinkedIn | GitHub" used to lose both addresses (Dec 23).
 */
import mammoth from "mammoth";
// Import the implementation directly: pdf-parse's package entry runs a debug
// harness that reads a bundled sample PDF when loaded as the main module.
import pdf from "pdf-parse/lib/pdf-parse.js";

// A web link worth keeping, safe inside [label](url); "" for mailto:, tel: and the rest.
const webLink = url => { try { const u = new URL(String(url)); return /^https?:$/.test(u.protocol) ? u.href.replace(/\(/g, "%28").replace(/\)/g, "%29") : ""; } catch { return ""; } };
const SITES = [[/(?:^|\.)linkedin\.com$/, "LinkedIn"], [/(?:^|\.)github\.com$/, "GitHub"]];

// text with each link's label turned into [label](url), the first plain
// mention after the previous link's. links: [{ label, url }] in reading order.
export function withLinks(text, links) {
  let out = String(text || "");
  const at = (label, from) => {
    const re = new RegExp(`(?<![\\w\\[/.@-])${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\w\\]/@-]|\\.\\w)`, "gi");
    re.lastIndex = from; return re.exec(out);
  };
  let from = 0;
  for (const { label, url } of links) {
    const href = webLink(url); if (!href || out.includes(`](${href})`)) continue;
    const host = new URL(href).hostname, site = SITES.find(([re]) => re.test(host))?.[1];
    const word = String(label || "").replace(/\s+/g, " ").trim();
    // A label that already shows the address needs nothing.
    if (word && word.length <= 80 && word.toLowerCase().includes(host.replace(/^www\./, ""))) continue;
    const m = (word && word.length <= 80 && !/[\[\]]/.test(word) && (at(word, from) || at(word, 0))) || (site && at(site, 0));
    if (!m) continue;
    const put = `[${m[0]}](${href})`;
    out = out.slice(0, m.index) + put + out.slice(m.index + m[0].length);
    from = m.index + put.length;
  }
  return out;
}

// One PDF page: pdf-parse's own text, with the page's links put back.
async function pdfPage(page) {
  const { items } = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
  let lastY, end = 0, text = "";
  for (const it of items) {
    // Two pieces of a line set apart ("Iowa State University      2019"): keep them apart.
    const gap = lastY === it.transform[5] ? it.transform[4] - end : 0;
    text += (lastY === it.transform[5] || !lastY ? (gap > 2 && !/\s$/.test(text) && !/^\s/.test(it.str) ? (gap > 14 ? " | " : " ") : "") : "\n") + it.str;
    lastY = it.transform[5]; end = it.transform[4] + it.width;
  }
  try {
    const found = (await page.getAnnotations()).filter(a => a.subtype === "Link" && webLink(a.url || a.unsafeUrl));
    if (!found.length) return text;
    // The words under each link's rectangle (uncombined, so a word is its own item).
    const parts = (await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true })).items;
    const links = found.map(a => {
      const [x1, y1, x2, y2] = [Math.min(a.rect[0], a.rect[2]), Math.min(a.rect[1], a.rect[3]), Math.max(a.rect[0], a.rect[2]), Math.max(a.rect[1], a.rect[3])];
      const under = parts.filter(p => { const x = p.transform[4], y = p.transform[5]; return p.str.trim() && x >= x1 - 2 && x + p.width <= x2 + 2 && y >= y1 - 2 && y <= y2 + 2; });
      return { url: a.url || a.unsafeUrl, label: under.map(p => p.str).join(""), x: x1, y: y2 };
    }).sort((a, b) => b.y - a.y || a.x - b.x);
    return withLinks(text, links);
  } catch { return text; }
}

const plain = html => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " }[k]));
async function docxText(buffer) {
  const text = (await mammoth.extractRawText({ buffer })).value || "";
  try {
    const html = (await mammoth.convertToHtml({ buffer })).value || "";
    return withLinks(text, [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => ({ url: plain(m[1]), label: plain(m[2]) })));
  } catch { return text; }
}

const CAP = 60000; // keep parity with the old 60k-character paste limit

export async function extractText(buffer, contentType = "", filename = "") {
  const ct = String(contentType).toLowerCase();
  const name = String(filename).toLowerCase();
  try {
    if (ct.includes("pdf") || name.endsWith(".pdf")) {
      // A copy: a small Buffer shares its memory with others, and pdf.js reads all of it.
      const r = await pdf(new Uint8Array(buffer), { pagerender: pdfPage });
      return (r.text || "").slice(0, CAP);
    }
    if (ct.includes("wordprocessingml") || name.endsWith(".docx")) {
      return (await docxText(buffer)).slice(0, CAP);
    }
    if (ct.startsWith("text/") || name.endsWith(".txt") || name.endsWith(".md")) {
      return buffer.toString("utf8").slice(0, CAP);
    }
  } catch {
    return "";
  }
  return "";
}
