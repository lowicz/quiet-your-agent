// Pure decisions: what changed between two measurements, and what the watch does about it.

const METRICS = [
  ['requests', 'model requests'],
  ['processes', 'processes left running after quitting'],
];

/** A copy of the program counts as changed when it appears, disappears or moves by a quarter. */
export const sizeChanged = (before, after) => (before === 0) !== (after === 0)
  || (before > 0 && Math.abs(after - before) / before >= 0.25);

/** Differences between two sessions of the same kind, as { what, before, after } lines. */
export function differences(before, after) {
  const out = [];
  for (const [key, what] of METRICS) if (before[key] !== after[key]) out.push({ what, before: before[key], after: after[key], more: after[key] > before[key] });
  if (sizeChanged(before.diskMb, after.diskMb)) out.push({ what: 'MB of program copies in the home folder', before: before.diskMb, after: after.diskMb, more: after.diskMb > before.diskMb });
  for (const e of after.endpoints.filter((x) => !before.endpoints.includes(x))) out.push({ what: 'new contact', before: null, after: e, more: true });
  for (const e of before.endpoints.filter((x) => !after.endpoints.includes(x))) out.push({ what: 'contact gone', before: e, after: null, more: false });
  return out;
}

export const sentence = (d) => (d.what === 'new contact' ? `now contacts ${d.after}`
  : d.what === 'contact gone' ? `no longer contacts ${d.before}`
    : `${d.what}: ${d.before} -> ${d.after}`);

/** An upload to another machine is something the agent sends unasked; a download or a call to itself is not. */
const upload = (contact) => /^(POST|PUT|PATCH) (?!127\.0\.0\.1|localhost)/.test(contact ?? '');

/**
 * What a candidate switch removed from a quiet session: requests to the model,
 * processes, program copies and uploads. Null when it removed none of these or
 * added anything. A removed download is not enough to turn a feature off.
 */
export function removed(quiet, withSwitch) {
  const diff = differences(quiet, withSwitch);
  if (diff.some((d) => d.more)) return null;
  const kept = diff.filter((d) => d.what !== 'contact gone' || upload(d.before));
  return kept.length ? kept : null;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What a switch saves in a session, in the words of the list. */
export function costOf(diff) {
  const parts = diff.map((d) => {
    if (d.what === 'model requests') return plural(d.before - d.after, 'model request', 'model requests');
    if (d.what.startsWith('processes')) return plural(d.before - d.after, 'process left running', 'processes left running');
    if (d.what.startsWith('MB')) return `a ${d.before - d.after} MB copy of the program`;
    return d.before ? `a request to ${d.before.split(' ').slice(1).join(' ')}` : null;
  }).filter(Boolean);
  return `${parts.join(', ')} in a session of 3 prompts and a pause`;
}

/**
 * The verdict of one check.
 *   base: the measurement it is compared with; now: this version's measurement
 *   candidates: { admitted, ineffective, broke, pending } after trying the new switches
 */
export function decide({ base, now, candidates }) {
  const reasons = [];
  const diffs = { factory: differences(base.factory, now.factory), quiet: differences(base.quiet, now.quiet) };
  if (now.quiet.file !== 'ok') reasons.push('the quiet agent did not do the task');
  if (diffs.factory.length || diffs.quiet.length) reasons.push('the measurement changed');
  if (candidates.admitted.length) reasons.push('a new switch removes something measured');
  if (candidates.broke.length) reasons.push('a new switch stops the agent doing the task');
  if (candidates.pending.length) reasons.push('a new switch for usage data or updates needs a person');
  const worse = diffs.quiet.some((d) => d.more);
  // A proposal is routine, needing only a merge, when the quiet agent did the task and does not do more unasked than before.
  const routine = now.quiet.file === 'ok' && !worse && !candidates.broke.length && !candidates.pending.length;
  return {
    verdict: reasons.length ? 'proposal' : 'unchanged',
    reasons,
    diffs,
    routine: reasons.length > 0 && routine,
    quietWorse: worse,
  };
}
