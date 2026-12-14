// Vercel's Hobby plan allows at most 12 serverless functions per deployment,
// and Routing Middleware (middleware.js) counts as one. ea20709 added the
// middleware on top of 12 functions and the build failed. Edge functions
// (runtime: "edge") weren't counted before, so this counts the Node ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = dir => readdirSync(dir).flatMap(f => { const p = path.join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".js") ? [p] : []; });

test("the deployment stays within the Hobby plan's 12 serverless functions", () => {
  const node = files(path.join(root, "api")).filter(f => !/runtime:\s*["']edge["']/.test(readFileSync(f, "utf8")));
  const total = node.length + (existsSync(path.join(root, "middleware.js")) ? 1 : 0);
  assert.ok(total <= 12, `${total} functions: ${node.map(f => path.relative(root, f)).join(", ")} + middleware.js`);
});

test("/api/web/search and /api/web/open still reach the merged web function", () => {
  const rewrites = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")).rewrites;
  assert.ok(rewrites.some(r => r.source === "/api/web/:action" && r.destination === "/api/web?action=:action"));
});
