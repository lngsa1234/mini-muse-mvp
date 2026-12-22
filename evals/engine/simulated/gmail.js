// A Gmail inbox that searches the way Gmail does, so a vague search finds the
// wrong mail: quoted names joined with OR match any of them, plain words must
// all appear, newest first. Reading and sending aren't needed here.
// mail: [{ id, from, subject, preview, date }], or a function returning them
// (for dates relative to the run).
const body = m => `${m.from} ${m.subject} ${m.preview}`.toLowerCase();
export function searchMail(mail, query) {
  const q = String(query || "").toLowerCase().replace(/\b(?:newer_than|older_than|after|before|in|is):\S+/g, " ").replace(/\b(?:from|subject):/g, "");
  const names = [...q.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  const plain = q.replace(/"[^"]*"/g, " ").split(/[^a-z0-9@.]+/).filter(w => w && w !== "or" && w !== "and");
  const any = /\bor\b/.test(q);
  const hit = m => (!names.length || (any ? names.some(n => body(m).includes(n)) : names.every(n => body(m).includes(n))))
    && (names.length && any ? plain.every(w => body(m).includes(w)) : any ? plain.some(w => body(m).includes(w)) : plain.every(w => body(m).includes(w)));
  return mail.filter(hit).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 10);
}
export const gmailWith = mail => async (path, input) => {
  const all = typeof mail === "function" ? mail() : mail;
  if (path === "mail/search") return { messages: searchMail(all, input?.query) };
  if (path === "mail/read") { const m = all.find(x => x.id === input?.id); if (!m) throw new Error("no such message"); return { ...m, body: m.preview }; }
  if (path === "calendar/list") return { events: [] };
  throw new Error("not in this eval: " + path);
};
