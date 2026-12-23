/*
 * Vercel Node function: web search and reading a web page, in one function.
 *   POST /api/web/search  -> { results: [{ title, url, snippet }] }
 *   POST /api/web/open    -> { title, url, text }
 * vercel.json rewrites /api/web/:action here (?action=search|open). One
 * function for both because the Hobby plan allows at most 12 serverless
 * functions per deployment, and middleware.js counts as one
 * (test/vercel-functions.test.js keeps the total in check).
 * Shares server/platform/web.js with the local Express server.
 */
import { handleSearch, handleOpen } from "../server/platform/web.js";
import { withTrace } from "../server/observe/trace-node.js";

export const config = { runtime: "nodejs" };

const ACTIONS = { search: handleSearch, open: handleOpen };

export default async function handler(req, res) {
  try {
    const action = String(Array.isArray(req.query?.action) ? req.query.action.join("/") : req.query?.action || "");
    const handle = ACTIONS[action];
    if (!handle) return send(res, { status: 404, json: { error: "unknown web action" } });
    if (req.method !== "POST") return send(res, { status: 405, json: { error: "method not allowed" } });
    const body = await readJson(req);
    return send(res, await withTrace(`POST /api/web/${action}`, () => handle(body, process.env))(req));
  } catch (e) {
    return send(res, { status: 500, json: { error: e?.message || "server error" } });
  }
}

const send = (res, { status, json }) => res.status(status).json(json);

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}
