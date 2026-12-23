import { test } from "node:test";
import assert from "node:assert/strict";
import { gate, allowed, accessToken, COOKIE, UNLOCK_PATH, LOCK_PATH } from "../server/api/access.js";

const KEY = "correct horse battery staple";
const req = (path, init = {}) => new Request("https://mini-muse.test" + path, init);
const noDelay = { delay: async () => {} };

test("with no key set, everything goes through (deploying changes nothing)", async () => {
  assert.equal(await gate(req("/api/docs"), undefined), null);
  assert.equal(await gate(req("/"), ""), null);
});

test("without the key, pages show the private page and the API answers 401 — the résumé never leaves", async () => {
  const page = await gate(req("/"), KEY);
  assert.equal(page.status, 401);
  assert.match(await page.text(), /Mini Muse is private/);
  for (const path of ["/api/docs", "/api/goals", "/api/trace?view=turns", "/api/agent/turn", "/api/llm", "/js/main.js"]) {
    const r = await gate(req(path), KEY);
    assert.equal(r?.status, 401, path);
  }
  assert.equal(await gate(req("/api/healthz"), KEY), null, "health check stays open");
});

test("unlocking with the right key sets a year-long HttpOnly cookie holding a hash, then every request goes through", async () => {
  const wrong = await gate(req(UNLOCK_PATH, { method: "POST", body: new URLSearchParams({ key: "guess" }) }), KEY, noDelay);
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /That key isn't right/);
  const ok = await gate(req(UNLOCK_PATH, { method: "POST", body: new URLSearchParams({ key: KEY }) }), KEY, noDelay);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/");
  const set = ok.headers.get("set-cookie");
  assert.match(set, new RegExp(`^${COOKIE}=[0-9a-f]{64}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000$`));
  assert.ok(!set.includes(KEY), "the cookie never holds the key itself");
  const cookie = set.split(";")[0];
  assert.equal(await gate(req("/api/docs", { headers: { cookie } }), KEY), null);
  assert.equal(await gate(req("/", { headers: { cookie: "other=1; " + cookie } }), KEY), null);
});

test("a script can send the key in a header; a stale or forged cookie doesn't work; /__lock forgets this browser", async () => {
  assert.equal(await allowed(req("/api/docs", { headers: { "x-muse-key": KEY } }), KEY), true);
  assert.equal(await allowed(req("/api/docs", { headers: { "x-muse-key": "nope" } }), KEY), false);
  assert.equal(await allowed(req("/api/docs", { headers: { cookie: `${COOKIE}=${await accessToken("old key")}` } }), KEY), false);
  const lock = await gate(req(LOCK_PATH), KEY);
  assert.match(lock.headers.get("set-cookie"), new RegExp(`^${COOKIE}=; .*Max-Age=0$`));
});

test("middleware.js: passes requests on with no key, blocks them with one", async () => {
  const { default: middleware } = await import("../middleware.js");
  const before = process.env.APP_ACCESS_KEY;
  try {
    delete process.env.APP_ACCESS_KEY;
    const through = await middleware(req("/api/docs"));
    assert.equal(through.headers.get("x-middleware-next"), "1");
    process.env.APP_ACCESS_KEY = KEY;
    assert.equal((await middleware(req("/api/docs"))).status, 401);
    assert.equal((await middleware(req("/api/docs", { headers: { "x-muse-key": KEY } }))).headers.get("x-middleware-next"), "1");
  } finally {
    if (before === undefined) delete process.env.APP_ACCESS_KEY; else process.env.APP_ACCESS_KEY = before;
  }
});
