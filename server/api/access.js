/*
 * Private access: one access key for the whole app.
 * ---------------------------------------------------------------------------
 * Mini Muse has no user accounts yet (server/api/auth.js maps every request to one
 * user), so without this anyone with the URL could read the Library (résumés),
 * goals, chats and traces, and use the agent and the OpenAI key.
 *
 * Set APP_ACCESS_KEY in Vercel (Settings → Environment Variables) and redeploy:
 * middleware.js then answers every request without a valid key with a small
 * "Mini Muse is private" page (or a 401 for /api). Enter the key once per
 * browser; it's remembered for a year in an HttpOnly cookie that holds a hash
 * of the key, never the key itself. Scripts can send the key in an
 * x-muse-key header. With APP_ACCESS_KEY unset, nothing changes.
 *
 * Edge-safe: no node: imports (middleware runs on Vercel's Edge runtime;
 * test/edge-imports.test.js checks).
 */
export const COOKIE = "muse_access";
export const UNLOCK_PATH = "/__unlock";
export const LOCK_PATH = "/__lock";
const YEAR = 365 * 24 * 3600;

// Always reachable: the health check (uptime monitors).
const OPEN = new Set(["/api/healthz", "/healthz"]);

export async function accessToken(key) {
  const bytes = new TextEncoder().encode("mini-muse-access:" + key);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Compare without leaking how many characters matched.
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const cookieValue = (header, name) => {
  for (const part of String(header || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
};

// Does this request carry a valid key (cookie or header)?
export async function allowed(request, key) {
  if (!key) return true;
  const path = new URL(request.url).pathname;
  if (OPEN.has(path)) return true;
  const want = await accessToken(key);
  const header = request.headers.get("x-muse-key");
  if (header && same(await accessToken(header), want)) return true;
  return same(cookieValue(request.headers.get("cookie"), COOKIE), want);
}

const page = (error = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mini Muse · Private</title><meta name="robots" content="noindex">
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f3ef;color:#2b2622;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
  form{background:#fff;border:1px solid #e4ddd5;border-radius:14px;padding:28px;width:min(360px,90vw);display:flex;flex-direction:column;gap:12px}
  h1{margin:0;font-size:20px} p{margin:0;color:#6b625a}
  input{font:inherit;padding:10px 12px;border:1px solid #d8cfc6;border-radius:9px}
  button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:9px;background:#2b2622;color:#fff;cursor:pointer}
  .err{color:#b3261e}
</style></head><body>
<form method="post" action="${UNLOCK_PATH}">
  <h1>Mini Muse is private</h1>
  <p>Enter your access key to continue. This browser will remember it.</p>
  ${error ? `<p class="err">${error}</p>` : ""}
  <input type="password" name="key" autocomplete="current-password" aria-label="Access key" autofocus required>
  <button type="submit">Unlock</button>
</form></body></html>`;

const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers } });
const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// The middleware's decision for a request: null to let it through, or the
// Response to send instead. Pure apart from crypto, so it's unit-tested.
export async function gate(request, key, { delay = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!key) return null;
  const url = new URL(request.url);
  if (url.pathname === UNLOCK_PATH && request.method === "POST") {
    const form = await request.formData().catch(() => null);
    const given = String(form?.get("key") || "");
    if (given && same(await accessToken(given), await accessToken(key))) {
      return new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie(await accessToken(key), YEAR), "cache-control": "no-store" } });
    }
    await delay(1000); // slow down guessing
    return html(page("That key isn't right."), 401);
  }
  if (url.pathname === LOCK_PATH) return new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie("", 0) } });
  if (await allowed(request, key)) return null;
  if (url.pathname.startsWith("/api/")) return new Response(JSON.stringify({ error: "Mini Muse is private: missing or wrong access key." }), { status: 401, headers: { "content-type": "application/json" } });
  return html(page(), 401);
}
