/*
 * Vercel Node function: update or delete a goal by id.
 *   PATCH  /api/goals/:id -> { goal }   (full patch or { step, status })
 *   DELETE /api/goals/:id -> { removed }
 */
import { currentUserId } from "../../server/api/auth.js";
import { handleUpdate, handleDelete } from "../../server/platform/data/goals.js";
import { withTrace } from "../../server/observe/trace-node.js";

export const config = { runtime: "nodejs" };

export default async function handler(req, res) {
  try {
    const userId = currentUserId(req);
    const id = req.query?.id || req.url.split("?")[0].split("/").pop();
    if (req.method === "PATCH") {
      const body = await readJson(req);
      return send(res, await withTrace("PATCH /api/goals/:id", () => handleUpdate(userId, id, body))(req));
    }
    if (req.method === "DELETE") {
      return send(res, await withTrace("DELETE /api/goals/:id", () => handleDelete(userId, id))(req));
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
