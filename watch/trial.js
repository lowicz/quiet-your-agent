// The trial of one agent version: factory settings, `quiet`, and `quiet` with each new switch.
import path from 'node:path';
import { differences, removed, sizeChanged } from './compare.js';
import { runSessions as runOnDisk } from './measure.js';

const toChange = (c) => ({ path: c.key.split('.'), raw: JSON.stringify(c.value) });
const halves = (list) => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))];
const key = (list) => `quiet+${list.map((c) => c.id).join('+')}`;

/**
 * What a measurement says when two runs agree. A number the two runs disagree on
 * keeps the recorded value, and a contact counts as new only when both runs made
 * it: timing decides whether some requests happen inside a short session.
 */
export function consensus(expected, first, second) {
  const out = { ...first };
  const noisy = [];
  for (const key of ['requests', 'processes', 'diskMb']) {
    if (key === 'diskMb' ? sizeChanged(first[key], second[key]) : first[key] !== second[key]) {
      out[key] = expected[key];
      noisy.push(key);
    }
  }
  const both = first.endpoints.filter((e) => second.endpoints.includes(e));
  const either = new Set([...first.endpoints, ...second.endpoints]);
  out.endpoints = [...new Set([...both, ...expected.endpoints.filter((e) => either.has(e))])].sort();
  if (first.file !== second.file) out.file = 'unsteady';
  return { measured: out, noisy };
}

/** Factory and quiet sessions; when they differ from `expected`, a second pair to see what holds. */
export async function baseline({ agent, program, results, expected, runSessions = runOnDisk }) {
  const jobs = [{ name: 'factory', quiet: false }, { name: 'quiet', quiet: true }];
  const first = await runSessions({ agent, program, results: path.join(results, 'run-1'), jobs });
  if (!expected || !differences(expected.factory, first.factory).length && !differences(expected.quiet, first.quiet).length) {
    return { measured: first, noisy: [] };
  }
  const second = await runSessions({ agent, program, results: path.join(results, 'run-2'), jobs });
  const factory = consensus(expected.factory, first.factory, second.factory);
  const quiet = consensus(expected.quiet, first.quiet, second.quiet);
  return { measured: { factory: factory.measured, quiet: quiet.measured }, noisy: [...factory.noisy.map((k) => `factory ${k}`), ...quiet.noisy.map((k) => `quiet ${k}`)] };
}

/**
 * Tries the new switches on top of `quiet`. A set that removes something, or that
 * stops the task, is halved until single switches are left.
 */
export async function tryCandidates({ agent, program, results, quiet, candidates, runSessions = runOnDisk }) {
  const out = { admitted: [], ineffective: [], broke: [] };
  if (!candidates.length) return { ...out, final: quiet };
  const sessions = new Map();
  const run = async (sets, round) => {
    // Session names become folder names, so a set is named by its place, not its switches.
    const named = sets.map((set, i) => ({ name: `round-${round}-${i}`, quiet: true, extra: set.map(toChange) }));
    const measured = await runSessions({ agent, program, results: path.join(results, `candidates-${round}`), jobs: named, concurrency: 4 });
    sets.forEach((set, i) => sessions.set(key(set), measured[named[i].name]));
  };

  let groups = [candidates];
  for (let round = 1; groups.length; round++) {
    const sets = groups.flatMap((group) => (round === 1 ? [group] : halves(group).filter((h) => h.length)));
    await run(sets, round);
    const next = [];
    for (const set of sets) {
      const session = sessions.get(key(set));
      const effect = removed(quiet, session);
      const task = session.file === 'ok';
      if (!effect && task) continue;
      if (set.length === 1) {
        if (!task) out.broke.push({ candidate: set[0], result: session.file });
        else out.admitted.push({ candidate: set[0], diff: effect, session });
      } else {
        next.push(set);
      }
    }
    groups = next;
  }
  // A switch is believed only when a repeat shows it again and a repeat without it shows no change.
  if (out.admitted.length) {
    const jobs = [{ name: 'control', quiet: true, extra: [] }, ...out.admitted.map((x, i) => ({ name: `again-${i}`, quiet: true, extra: [toChange(x.candidate)] }))];
    const again = await runSessions({ agent, program, results: path.join(results, 'confirm'), jobs, concurrency: 4 });
    const steady = differences(quiet, again.control).length === 0;
    out.admitted = out.admitted.filter((x, i) => steady && JSON.stringify(removed(quiet, again[`again-${i}`])) === JSON.stringify(x.diff));
    out.noisy = !steady;
  }
  const found = new Set([...out.admitted, ...out.broke].map((x) => x.candidate.id));
  out.ineffective = candidates.filter((c) => !found.has(c.id));
  if (!out.admitted.length) return { ...out, final: quiet };
  // The admitted switches together must still do the task.
  const everything = out.admitted.map((x) => x.candidate);
  await run([everything], 'final');
  const final = sessions.get(key(everything));
  return { ...out, final };
}
