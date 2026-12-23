/*
 * Vercel Node function: list and create goals.
 *   GET  /api/goals  -> { goals: [...] }
 *   POST /api/goals  -> { goal }
 * Shares server/platform/data/goals.js with the local Express server.
 */
import { currentUserId } from "../../server/api/auth.js";
import { handleList, handleCreate } from "../../server/platform/data/goals.js";
import { withTrace } from "../../server/observe/trace-node.js";

export const config = { runtime: "nodejs" };

export default async function handler(req, res) {
  try {
    const userId = currentUserId(req);
    if (req.method === "GET") {
      return send(res, await withTrace("GET /api/goals", () => handleList(userId))(req));
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      return send(res, await withTrace("POST /api/goals", () => handleCreate(userId, body))(req));
    }
    return send(res, { status: 405, json: { error: "method not allowed" } });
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
