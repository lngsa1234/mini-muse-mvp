// No duplicates in the Library (Dec 30: two "Résumé — Samsara" documents, and
// nothing stopped the same file from being added twice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { textKey, tailoredKey, keyFor } from "../server/platform/data/doc-key.js";
import { makeMemoryRepo } from "../server/platform/data/repo.js";
import library from "../server/agent/tools/library.js";

const title = "Résumé — Samsara · Applied Product Manager, AI Agents";

test("the text key ignores spacing, capitals and encoding, and nothing else", () => {
  assert.equal(textKey("Résumé\n\nPM"), textKey(" re\u0301sume\u0301 pm "));
  assert.notEqual(textKey("PM, 6 years"), textKey("PM, 7 years"));
});

test("a tailored résumé is keyed by its job, everything else by its text", () => {
  assert.equal(keyFor({ title, text: "a" }), keyFor({ title: title.normalize("NFD"), text: "b" }));
  assert.notEqual(tailoredKey(title), tailoredKey("Résumé — Samsara · Senior PM"));
  assert.equal(keyFor({ title: "Résumé — 2026", text: "a" }), textKey("a"));
});

test("writing a job's résumé again replaces it and counts the rewrite", async () => {
  const repo = makeMemoryRepo();
  const a = await repo.saveTailoredDoc(title, "first"), b = await repo.saveTailoredDoc(title, "second");
  await repo.saveTailoredDoc("Résumé — Toast · Senior PM", "second");
  const docs = await repo.listDocs();
  assert.deepEqual([a.id === b.id, a.rewrites, b.rewrites, docs.length], [true, 0, 1, 2]);
  assert.equal(docs.find(d => d.id === a.id).text, "second");
});

test("docs_add doesn't save the same text twice, and says where it is", async () => {
  const repo = makeMemoryRepo(), acts = [], changed = [];
  const run = library.tools.find(t => t.name === "docs_add").run;
  const ctx = { repo, changed: x => changed.push(x) }, h = { act: x => acts.push(x) };
  const a = await run({ title: "Trip", text: "Five days in New York" }, ctx, h);
  const b = await run({ title: "NY notes", text: "five days in  New York" }, ctx, h);
  assert.deepEqual([b.doc_id, b.already_saved, b.title], [a.doc_id, true, "Trip"]);
  assert.equal((await repo.listDocs()).length, 1);
  assert.equal(changed.length, 1);
});
