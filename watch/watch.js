#!/usr/bin/env node
// Keeps the list of switches current. For a new version of Claude Code, Codex or Gemini CLI it
// reads what the vendor says about defaults, runs the trial with factory settings
// and after `quiet`, and either records the version as checked or proposes a change.
//
//   node watch/watch.js run <claude|codex|gemini> [--from V] [--to V] [--from-program P] [--to-program P]
//                       [--results DIR] [--publish] [--force] [--channel stable]
//   node watch/watch.js baseline <claude|codex|gemini> --to V [--program P] [--results DIR]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACTIONS } from '../src/catalog.js';
import { costOf, decide, sentence } from './compare.js';
import { channelVersion, install, latestVersion } from './measure.js';
import { publish, openProposal } from './publish.js';
import { summary } from './report.js';
import { LIST, readJson, readState, stateFile, withChecked, writeJson } from './state.js';
import { readSources } from './sources.js';
import { baseline, tryCandidates } from './trial.js';
import { compareVersions, stableToMeasure } from './versions.js';

function options(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const name = argv[i].slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
      out[name] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    } else {
      out._.push(argv[i]);
    }
  }
  return out;
}

const known = () => new Set(ACTIONS.map((a) => `${a.agent}:${a.path.join('.')}`));
const today = () => new Date().toISOString().slice(0, 10);
const slug = (id, agent) => id.replace(new RegExp(`^${agent}-`), '');

async function programFor(agent, version, given, tmp) {
  if (given) return given;
  return install(agent, version, fs.mkdtempSync(path.join(tmp, `${agent}-${version}-`)));
}

/**
 * Measures the version of Claude Code's stable channel (people choose it with autoUpdatesChannel)
 * when the list does not hold it. Only the list of checked versions changes: the record of the
 * newest version and the switches stay with the latest channel.
 */
async function checkStable(agent, opt, tmp) {
  const state = readState(agent);
  if (!state) throw new Error(`no record for ${agent}: run "baseline" first`);
  const to = opt.to ?? channelVersion(agent, 'stable');
  const checked = readJson(LIST).checked[agent] ?? [];
  if (!opt.force && !stableToMeasure(to, { recorded: state.version, checked })) return { agent, channel: 'stable', verdict: 'nothing-new', from: state.version, to };
  if (opt.publish) {
    const open = openProposal(agent, 'stable');
    if (open?.version === to) return { agent, channel: 'stable', verdict: 'already-proposed', from: state.version, to, number: open.number };
  }
  const results = path.resolve(opt.results ?? path.join(tmp, 'results'));
  const program = await programFor(agent, to, opt.toProgram, tmp);
  const sessions = await baseline({ agent, program, results: path.join(results, 'to'), expected: state.measured });
  const verdict = decide({ base: state.measured, now: sessions.measured, candidates: { admitted: [], ineffective: [], broke: [], pending: [] } });
  const lines = [...verdict.diffs.factory.map((d) => `factory: ${sentence(d)}`), ...verdict.diffs.quiet.map((d) => `after quiet: ${sentence(d)}`)];
  const result = {
    agent, channel: 'stable', from: state.version, to, date: today(), ...verdict, verdict: 'unchanged', routine: false, base: state.measured, now: sessions.measured,
    candidates: { admitted: [], ineffective: [], broke: [], pending: [] }, lines, notes: [], noisy: sessions.noisy, switches: [],
  };
  if (!opt.dryRun) {
    const list = readJson(LIST);
    list.checked[agent] = withChecked(list.checked[agent] ?? [], { version: to, date: result.date, summary: summary(result) });
    writeJson(LIST, list);
  }
  return result;
}

async function check(agent, opt, tmp) {
  const state = readState(agent);
  if (!state) throw new Error(`no record for ${agent}: run "baseline" first`);
  const to = opt.to ?? latestVersion(agent);
  const from = opt.from ?? state.version;
  if (compareVersions(to, from) <= 0 && !opt.force) return { agent, verdict: 'nothing-new', from, to };
  const results = path.resolve(opt.results ?? path.join(tmp, 'results'));
  if (opt.publish) {
    const open = openProposal(agent);
    if (open?.version === to) return { agent, verdict: 'already-proposed', from, to, number: open.number };
  }

  const toProgram = await programFor(agent, to, opt.toProgram, tmp);
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const seen = await readSources(agent, to, { program: toProgram, home, from });
  let base = state;
  if (opt.from) {
    // An older version named by hand has no record: measure it the way the record was made.
    const fromProgram = await programFor(agent, from, opt.fromProgram, tmp);
    const earlier = await readSources(agent, from, { program: fromProgram, home });
    const measured = (await baseline({ agent, program: fromProgram, results: path.join(results, 'from') })).measured;
    base = { version: from, sources: earlier.switches.map((s) => s.id), measured };
  }

  const sessions = await baseline({ agent, program: toProgram, results: path.join(results, 'to'), expected: base.measured });
  const have = known();
  const fresh = seen.switches.filter((s) => !base.sources.includes(s.id) && !have.has(`${agent}:${s.key}`));
  const pending = fresh.filter((s) => s.needsPerson);
  const tried = await tryCandidates({ agent, program: toProgram, results: path.join(results, 'switches'), quiet: sessions.measured.quiet, candidates: fresh.filter((s) => !s.needsPerson) });
  const now = { factory: sessions.measured.factory, quiet: tried.final };
  const admitted = tried.admitted.map((a) => ({ ...a, cost: costOf(a.diff) }));
  const candidates = { admitted, ineffective: tried.ineffective, broke: tried.broke, pending };
  const verdict = decide({ base: base.measured, now, candidates });
  const noisy = [...sessions.noisy, ...(tried.noisy ? ['a repeat without the new switches'] : [])];
  const lines = [...verdict.diffs.factory.map((d) => `factory: ${sentence(d)}`), ...verdict.diffs.quiet.map((d) => `after quiet: ${sentence(d)}`)];
  const result = {
    agent, from, to, date: today(), ...verdict, base: base.measured, now, candidates, lines, notes: seen.notes, noisy,
    switches: admitted.map((a) => a.candidate),
  };

  if (!opt.dryRun) record(agent, result, seen, now, admitted);
  return result;
}

/** Writes the list and the record of what was seen. */
function record(agent, result, seen, now, admitted) {
  const list = readJson(LIST);
  list.checked[agent] = withChecked((list.checked[agent] ?? []), { version: result.to, date: result.date, summary: summary(result) });
  for (const { candidate, cost } of admitted) {
    list.switches.push({
      id: slug(candidate.id, agent), agent, title: candidate.title.replace(/\.$/, ''), key: candidate.key, value: candidate.value,
      source: candidate.source, cost, version: result.to, date: result.date,
    });
  }
  writeJson(LIST, list);
  writeJson(stateFile(agent), {
    agent,
    version: result.to,
    date: result.date,
    sources: seen.switches.map((s) => s.id),
    measured: now,
    notAdmitted: result.candidates.pending.map((p) => ({ id: p.id, title: p.title, why: 'usage data or updates need a person' })),
  });
}

async function startBaseline(agent, opt, tmp) {
  const to = opt.to;
  const program = await programFor(agent, to, opt.program, tmp);
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const seen = await readSources(agent, to, { program, home });
  const { measured } = await baseline({ agent, program, results: path.resolve(opt.results ?? path.join(tmp, 'results')) });
  if (measured.quiet.file !== 'ok' || measured.factory.file !== 'ok') throw new Error('the agent did not do the ordered task');
  const result = { agent, from: to, to, date: today(), lines: [], candidates: { admitted: [] } };
  const list = readJson(LIST);
  list.checked[agent] = [{ version: to, date: result.date, summary: 'the version the list was measured on' }];
  writeJson(LIST, list);
  writeJson(stateFile(agent), { agent, version: to, date: result.date, sources: seen.switches.map((s) => s.id), measured, notAdmitted: [] });
  return result;
}

const [command, agent] = process.argv.slice(2);
const opt = options(process.argv.slice(4));
if (!['run', 'baseline'].includes(command) || !['claude', 'codex', 'gemini'].includes(agent)) {
  console.error('usage: watch.js run|baseline <claude|codex|gemini> [options]');
  process.exit(2);
}
// Codex refuses a home under the system temporary folder, so work under the user's cache.
const cache = process.env.QYA_TRIAL_WORK || path.join(os.homedir(), '.cache');
fs.mkdirSync(cache, { recursive: true });
const tmp = fs.mkdtempSync(path.join(cache, 'qya-watch-'));
try {
  if (opt.channel && (opt.channel !== 'stable' || agent !== 'claude' || command !== 'run')) throw new Error('--channel stable is only for "run claude"');
  const run = opt.channel === 'stable' ? checkStable : check;
  const result = command === 'run' ? await run(agent, opt, tmp) : await startBaseline(agent, opt, tmp);
  const { base, now, candidates, ...short } = result;
  console.log(JSON.stringify({ ...short, candidates: candidates && Object.fromEntries(Object.entries(candidates).map(([k, v]) => [k, v.map?.((x) => x.candidate?.key ?? x.key ?? x)])) }, null, 2));
  if (opt.results) writeJson(path.join(path.resolve(opt.results), 'result.json'), result);
  if (opt.publish && ['unchanged', 'proposal'].includes(result.verdict)) console.log(JSON.stringify(publish(result)));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
