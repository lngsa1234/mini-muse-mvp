/*
 * Harvest real prompts from chat history into smoke-case candidates.
 *
 * Run: npm run evals:harvest                    the dev user, last 200 messages
 *      npm run evals:harvest -- --user <id> --limit 500
 * Needs DATABASE_URL. Writes evals/out/candidates.json: each real user message,
 * with the tools Muse actually used for it (from the reply's action chips) as a
 * starting point. Review each one, write the trajectory it SHOULD have taken in
 * `expect`, and move it into the matching evals/test-situations/ file with type "smoke" and source "chat:<id>".
 * Strip anything private from the prompt before committing it.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeDbStore } from "../server/platform/data/userdata.js";
import { DEV_USER_ID } from "../server/api/auth.js";

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : d; };
const userId = opt("user", DEV_USER_ID);
const limit = parseInt(opt("limit", "200"), 10);

const chat = await makeDbStore().listChat(userId, limit);
const candidates = [];
chat.forEach((m, i) => {
  if (m.role !== "user" || !String(m.text || "").trim()) return;
  const reply = chat.slice(i + 1).find(x => x.role === "assistant");
  const observed = (reply?.acts || []).map(a => a.tool).filter(Boolean);
  candidates.push({
    id: "traj-" + m.id,
    source: "chat:" + m.id,
    user: m.text,
    observedTools: observed,
    expect: { tools: [...new Set(observed)] }
  });
});

mkdirSync(new URL("../evals/out/", import.meta.url), { recursive: true });
const file = new URL("../evals/out/candidates.json", import.meta.url);
writeFileSync(file, JSON.stringify(candidates, null, 2));
console.log(`${candidates.length} real prompts written to evals/out/candidates.json. Fix each expect to the right trajectory before adding it to the suite.`);
