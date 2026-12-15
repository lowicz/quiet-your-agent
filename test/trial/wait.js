// How long the add-on trial waits for what a hook sends from a child that
// outlives it. A fixed sleep fails whenever the hook first runs a slow tool
// (data-agent-kit asks gcloud for the account, and the runner image ships one).
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const DEADLINE_MS = 30000;
export const MARGIN_MS = 4000;

/**
 * Polls `done()` until it is true or `deadlineMs` passes.
 * Returns { ok, ms }: whether it became true, and after how long.
 */
export async function poll(done, { deadlineMs = DEADLINE_MS, intervalMs = 100 } = {}) {
  const start = Date.now();
  for (;;) {
    if (done()) return { ok: true, ms: Date.now() - start };
    if (Date.now() - start >= deadlineMs) return { ok: false, ms: Date.now() - start };
    await sleep(intervalMs);
  }
}

/**
 * How long to wait with the switch set before concluding that nothing is sent:
 * longer than the as-installed run needed for the same requests, so a slow
 * start-up cannot hide a request.
 */
export function quietWaitMs(factoryLatencyMs, floorMs = 4000) {
  return Math.max(floorMs, factoryLatencyMs + MARGIN_MS);
}

/** True once everything the spec expects of an unswitched add-on has been seen. */
export function expectationsMet(spec, seen) {
  const reached = (host) => seen.hosts.includes(host) || seen.sent.some((s) => s.host === host);
  return (spec.hosts ?? []).every(reached)
    && (spec.body ?? []).every((word) => seen.sent.some((s) => s.body.includes(word)))
    && (spec.stubbed ?? []).every((text) => seen.stubbed.some((l) => l.includes(text)));
}
