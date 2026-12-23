/*
 * Observability env flags, on their own with no imports.
 * ---------------------------------------------------------------------------
 * api/llm.js runs on Vercel's Edge runtime, which can't bundle Node built-ins.
 * It needs only these flags, so it imports this file rather than trace.js
 * (whose handlers reach userdata.js -> db.js -> node:crypto). Vercel follows
 * dynamic import() too, so keep this file free of imports.
 * test/edge-imports.test.js guards it.
 */
// Env flags (read per-call so tests/deploys can flip them without a restart).
const bool = (v, dflt) => (v == null || v === "" ? dflt : !/^(0|false|no|off)$/i.test(String(v)));
const num = (v, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
};

export function obsConfig(env = {}) {
  return {
    enabled: bool(env.OBS_ENABLED, true),
    captureContent: bool(env.OBS_CAPTURE_CONTENT, true),
    sampleRate: Math.min(1, Math.max(0, num(env.OBS_SAMPLE_RATE, 1))),
    retentionDays: Math.max(0, num(env.OBS_RETENTION_DAYS, 7))
  };
}
