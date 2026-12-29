/* Shared by the Vercel functions in api/: read a JSON body, send a JSON reply. */
export const send = (res, { status, json }) => res.status(status).json(json);

// Vercel usually parses the body already; otherwise read it from the stream.
export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}
