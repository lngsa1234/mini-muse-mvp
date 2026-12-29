/*
 * Vercel Node function: list and create ideas.
 *   GET  /api/ideas  -> { ideas: [...] }
 *   POST /api/ideas  -> { idea }
 * Shares server/platform/data/ideas.js with the local Express server.
 */
import { currentUserId } from "../../server/api/auth.js";
import { handleList, handleCreate } from "../../server/platform/data/ideas.js";
import { readJson, send } from "../../server/api/http.js";
import { withTrace } from "../../server/observe/trace-node.js";

export const config = { runtime: "nodejs" };

export default async function handler(req, res) {
  try {
    const userId = currentUserId(req);
    if (req.method === "GET") {
      return send(res, await withTrace("GET /api/ideas", () => handleList(userId))(req));
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      return send(res, await withTrace("POST /api/ideas", () => handleCreate(userId, body))(req));
    }
    return send(res, { status: 405, json: { error: "method not allowed" } });
  } catch (e) {
    return send(res, { status: 500, json: { error: e?.message || "server error" } });
  }
}
