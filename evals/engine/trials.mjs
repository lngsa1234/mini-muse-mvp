/*
 * Run a case until its verdict is clear. The model's answers vary, so one try
 * says little: with 3 trials a case passes on 2 passes and fails on 2 failures,
 * so most cases take two runs, and only a split takes the third. A case that
 * needed it is reported as flaky, so it's visible while the check stays green.
 *
 * once() -> { failures: [...], ... }. A thrown error (rate limit, network) isn't
 * a verdict: that run is retried, and the error is rethrown if it keeps failing.
 */
// retry: one try, and a second only after a failure; either pass counts, and a
// case that needed it is reported as flaky.
export async function settle(once, trials = 1, { retry: again = false, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (again) trials = 2;
  const need = again ? 1 : Math.floor(trials / 2) + 1, runs = [];
  const count = ok => runs.filter(r => !r.failures.length === ok).length;
  while (runs.length < trials && count(true) < need && (again || count(false) < need)) runs.push(await retry(once, wait));
  const passes = count(true), pass = passes >= need;
  return { pass, passes, runs, flaky: passes > 0 && passes < runs.length, shown: runs.find(r => !r.failures.length === pass),
    failures: [...new Set(runs.flatMap(r => r.failures))] };
}

async function retry(once, wait) {
  for (let i = 0; ; i++) {
    try { return await once(); }
    catch (e) { if (i >= 3) throw e; await wait(5000 * 2 ** i); }
  }
}
