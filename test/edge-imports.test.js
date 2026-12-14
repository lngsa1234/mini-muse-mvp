// Vercel Edge functions can't bundle Node built-ins (node:crypto, node:fs, ...).
// Walk each Edge function's static imports and fail on any node: module, so a
// change like "trace.js imports userdata.js" fails here, not in the Vercel build.
// Dynamic import() counts too: Vercel's bundler follows it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiFiles = dir => readdirSync(dir).flatMap(f => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? apiFiles(p) : p.endsWith(".js") ? [p] : [];
});
// Edge functions, plus middleware.js (Vercel's middleware runs on Edge by default).
const edgeFunctions = [...apiFiles(path.join(root, "api")).filter(f => /runtime:\s*["']edge["']/.test(readFileSync(f, "utf8"))), path.join(root, "middleware.js")];

function nodeImports(file, chain = [], seen = new Set(), found = []) {
  if (seen.has(file)) return found;
  seen.add(file);
  const rel = path.relative(root, file);
  const src = readFileSync(file, "utf8");
  const specs = [
    ...[...src.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/gm)].map(m => m[1]),
    ...[...src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map(m => m[1])
  ];
  for (const spec of specs) {
    if (spec.startsWith("node:")) found.push([...chain, rel, spec].join(" -> "));
    else if (spec.startsWith(".")) nodeImports(path.resolve(path.dirname(file), spec), [...chain, rel], seen, found);
  }
  return found;
}

test("there are Edge functions to check", () => assert.ok(edgeFunctions.length >= 1));

for (const f of edgeFunctions) {
  test(`Edge function ${path.relative(root, f)} imports no Node built-ins`, () => {
    assert.deepEqual(nodeImports(f), []);
  });
}
