// server/README.md's rule: imports go one way. A folder uses only the ones
// after it, so a decision has one home (Dec 23: which company the user meant
// was guessed in two files, and Samsara became Tekmetric).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../server");
const ORDER = ["api", "agent/orchestrator", "agent/context", "agent/tools", "agent/workflows", "agent/guardrails", "agent/intent", "agent/applicant", "agent/memory", "agent/forms", "agent/model", "platform"];
const files = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".js") ? [path.join(dir, e.name)] : []));
const layer = f => ORDER.findIndex(l => path.relative(ROOT, f).startsWith(l + path.sep));

test("server/: imports only go down the layers", () => {
  const wrong = [];
  for (const f of files(ROOT)) {
    const from = layer(f);
    if (from < 0) continue; // index.js and observe/ (traces are used everywhere)
    for (const [, src] of readFileSync(f, "utf8").matchAll(/^import [^;]*?from "(\.{1,2}\/[^"]+)"/gm)) {
      const to = layer(path.resolve(path.dirname(f), src));
      if (to >= 0 && to < from) wrong.push(`${path.relative(ROOT, f)} imports ${ORDER[to]} (${src})`);
    }
  }
  assert.deepEqual(wrong, []);
});
