// Intent: the daily watch notices a new unasked action in a new agent version, and
// stays quiet when nothing changed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeContext } from '../src/context.js';
import { scan } from '../src/scan.js';
import { sandbox } from './helpers.js';
import { decide, differences, removed, costOf, sentence } from '../watch/compare.js';
import { body, summary, title } from '../watch/report.js';
import {
  claudeChangelogNotes, claudeSettings, claudeVariables, codexFeatureSwitches, codexFeatures, codexSchemaSwitches,
} from '../watch/sources.js';
import { baseline, consensus, tryCandidates } from '../watch/trial.js';
import { withChecked } from '../watch/state.js';
import { compareVersions, stableToMeasure } from '../watch/versions.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/watch/${name}`, import.meta.url), 'utf8');
const session = (over = {}) => ({ requests: 5, processes: 0, diskMb: 0, endpoints: ['GET raw.githubusercontent.com/openai/codex/main/announcement_tip.toml'], file: 'ok', ...over });

test('Claude Code settings: only keys that are on by default and boolean are switches', () => {
  const found = claudeSettings(fixture('claude-settings.md'));
  assert.deepEqual(found.map((c) => [c.key, c.value]), [['promptSuggestionEnabled', false], ['respectGitignore', false], ['spinnerTipsEnabled', false]]);
  assert.match(found[0].title, /^Show or hide prompt suggestions/);
});

test('Claude Code variables: DISABLE_ variables, with telemetry marked as needing a person', () => {
  const found = claudeVariables(fixture('claude-env.md'));
  assert.deepEqual(found.map((c) => [c.key, c.value, c.needsPerson]), [
    ['env.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', '1', true],
    ['env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE', '1', false],
    ['env.DISABLE_AUTOUPDATER', '1', true],
    ['env.DISABLE_TELEMETRY', '1', true],
  ]);
});

test('Codex: features that are on and not removed, and schema booleans that default to true', () => {
  const features = codexFeatures(fixture('codex-features.txt'));
  assert.equal(features.length, 8);
  assert.deepEqual(codexFeatureSwitches(features, '0.177.4').map((c) => c.key), [
    'features.bedrock_setup_wizard', 'features.daemon_auto_start', 'features.daemon_updates', 'features.pets', 'features.tool_suggest',
  ]);
  const keys = codexSchemaSwitches(JSON.parse(fixture('codex-schema.json')), '0.177.4').map((c) => c.key);
  assert.ok(keys.includes('tui.auto_recap') && keys.includes('tui.show_tooltips'));
  assert.ok(!keys.includes('analytics.enabled'), 'a boolean with no default is not known to be on');
  assert.ok(!keys.some((k) => k.startsWith('features.')), 'features come from the features list');
});

test('changelog lines are kept only between the two versions and only when they speak of defaults', () => {
  const markdown = [
    '# Changelog', '## 2.1.348', '- Added a tip that is on by default', '- Fixed a crash', '## 2.1.347',
    '- Turn it off with `CLAUDE_CODE_DISABLE_X=1`', '## 2.1.346', '- Changed the default to on, by default',
  ].join('\n');
  assert.deepEqual(claudeChangelogNotes(markdown, '2.1.346', '2.1.347').map((n) => n.version), ['2.1.347']);
  assert.equal(compareVersions('0.163.0', '0.152.0'), 1);
  assert.equal(compareVersions('2.1.9', '2.1.10'), -1);
});

// Real readings: Codex 0.152.0 and 0.163.0 with factory settings.
const CODEX_152 = { factory: session({ requests: 5, processes: 0, diskMb: 0 }), quiet: session({ requests: 5 }) };
const CODEX_163 = { factory: session({ requests: 7, processes: 2, diskMb: 411 }), quiet: session({ requests: 5 }) };
const none = { admitted: [], ineffective: [], broke: [], pending: [] };

test('a background process and a program copy that appear are reported, and the proposal is routine', () => {
  const diff = differences(CODEX_152.factory, CODEX_163.factory).map(sentence);
  assert.deepEqual(diff, [
    'model requests: 5 -> 7',
    'processes left running after quitting: 0 -> 2',
    'MB of program copies in the home folder: 0 -> 411',
  ]);
  const verdict = decide({ base: CODEX_152, now: CODEX_163, candidates: none });
  assert.equal(verdict.verdict, 'proposal');
  assert.equal(verdict.routine, true, 'quiet still removes it, so nothing is left unasked');
});

test('a version with the same measurement is only recorded', () => {
  const verdict = decide({ base: CODEX_163, now: structuredClone(CODEX_163), candidates: none });
  assert.deepEqual([verdict.verdict, verdict.reasons], ['unchanged', []]);
});

test('a disk size within a quarter is the same, a size that appears is not', () => {
  assert.deepEqual(differences(session({ diskMb: 475 }), session({ diskMb: 480 })), []);
  assert.equal(differences(session({ diskMb: 475 }), session({ diskMb: 0 })).length, 1);
});

test('a quiet agent that does not do the task, or does more unasked, is never a routine proposal', () => {
  const failed = decide({ base: CODEX_163, now: { ...CODEX_163, quiet: session({ file: 'missing' }) }, candidates: none });
  assert.deepEqual([failed.verdict, failed.routine], ['proposal', false]);
  const worse = decide({ base: CODEX_163, now: { ...CODEX_163, quiet: session({ processes: 1 }) }, candidates: none });
  assert.deepEqual([worse.verdict, worse.routine], ['proposal', false]);
  const person = decide({ base: CODEX_163, now: CODEX_163, candidates: { ...none, pending: [{ key: 'env.DISABLE_X_TELEMETRY' }] } });
  assert.deepEqual([person.verdict, person.routine], ['proposal', false]);
});

test('a switch counts as removing something only when it removes and adds nothing', () => {
  assert.equal(removed(session(), session()), null);
  assert.equal(removed(session(), session({ requests: 6 })), null);
  assert.equal(removed(session({ requests: 5 }), session({ requests: 4, endpoints: [] })).length, 1, 'the dropped download does not count');
  const upload = session({ endpoints: ['POST ab.chatgpt.com/otlp/v1/metrics', 'POST 127.0.0.1/mcp'] });
  assert.deepEqual(removed(upload, session({ endpoints: ['POST 127.0.0.1/mcp'] })).map((d) => d.before), ['POST ab.chatgpt.com/otlp/v1/metrics']);
  assert.equal(removed(upload, session({ endpoints: ['POST ab.chatgpt.com/otlp/v1/metrics'] })), null, 'a call to the machine itself does not count');
  assert.equal(costOf(removed(session({ requests: 5, processes: 3, diskMb: 475 }), session({ requests: 4, processes: 0, diskMb: 0 }))),
    '1 model request, 3 processes left running, a 475 MB copy of the program in a session of 3 prompts and a pause');
});

// A stand-in for the sessions: what a set of switches does to a quiet session is decided here.
function fakeSessions(effects) {
  const calls = [];
  const run = async ({ jobs }) => {
    calls.push(jobs.length);
    return Object.fromEntries(jobs.map((job) => {
      const on = job.extra.map((c) => c.path.join('.'));
      const m = session();
      for (const key of on) {
        const e = effects[key] ?? {};
        m.requests -= e.requests ?? 0;
        if (e.breaks) m.file = 'missing';
      }
      return [job.name, m];
    }));
  };
  return { run, calls };
}

test('new switches are halved until the one that removes a request and the one that breaks the task are found', async () => {
  const candidates = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ id: `codex-${n}`, key: `features.${n}`, value: false }));
  const { run, calls } = fakeSessions({ 'features.b': { requests: 1 }, 'features.d': { breaks: true } });
  const out = await tryCandidates({ agent: 'codex', program: 'x', results: os.tmpdir(), quiet: session(), candidates, runSessions: run });
  assert.deepEqual(out.admitted.map((x) => x.candidate.key), ['features.b']);
  assert.deepEqual(out.broke.map((x) => x.candidate.key), ['features.d']);
  assert.deepEqual(out.ineffective.map((c) => c.key), ['features.a', 'features.c', 'features.e']);
  assert.equal(out.final.requests, 4, 'the admitted switch together still removes its request');
  assert.ok(calls.length < 7, `halving, not one session per switch twice over: ${calls}`);
});

test('switches that change nothing cost one session and are recorded as seen', async () => {
  const candidates = ['a', 'b', 'c'].map((n) => ({ id: `codex-${n}`, key: `features.${n}`, value: false }));
  const { run, calls } = fakeSessions({});
  const out = await tryCandidates({ agent: 'codex', program: 'x', results: os.tmpdir(), quiet: session(), candidates, runSessions: run });
  assert.deepEqual([out.admitted.length, out.broke.length, out.ineffective.length, calls.length], [0, 0, 3, 1]);
});

test('a difference is kept only where a second run agrees; the rest is noise and keeps the recorded value', async () => {
  const expected = { factory: session(), quiet: session() };
  const args = { agent: 'codex', program: 'x', results: os.tmpdir(), expected };
  const run = (factoryProcesses) => { let n = 0; return async () => ({ factory: session({ processes: factoryProcesses[n++] }), quiet: session() }); };
  const holds = await baseline({ ...args, runSessions: run([2, 2]) });
  assert.deepEqual([holds.measured.factory.processes, holds.noisy], [2, []]);
  const flips = await baseline({ ...args, runSessions: run([2, 3]) });
  assert.deepEqual([flips.measured.factory.processes, flips.noisy], [0, ['factory processes']]);
  let calls = 0;
  await baseline({ ...args, runSessions: async () => { calls++; return expected; } });
  assert.equal(calls, 1, 'nothing differs, so one pair of sessions is enough');
});

test('a contact is new only when both runs made it', () => {
  const base = session({ endpoints: ['a', 'b'] });
  const { measured } = consensus(base, session({ endpoints: ['a', 'x', 'y'] }), session({ endpoints: ['a', 'x'] }));
  assert.deepEqual(measured.endpoints, ['a', 'b', 'x'].filter((e) => e !== 'b'), 'x is new; b made in neither run is gone');
});

test('a switch whose effect does not come back on a repeat is not added', async () => {
  const candidates = [{ id: 'codex-a', key: 'features.a', value: false }];
  let withSwitch = 0;
  const run = async ({ jobs }) => Object.fromEntries(jobs.map((job) => {
    const on = job.extra.length > 0;
    // The switch removes a request the first time only.
    return [job.name, session({ requests: on && withSwitch++ === 0 ? 4 : 5 })];
  }));
  const out = await tryCandidates({ agent: 'codex', program: 'x', results: os.tmpdir(), quiet: session(), candidates, runSessions: run });
  assert.deepEqual([out.admitted.length, out.ineffective.length], [0, 1]);
});

test('the pull request and commit say what changed in plain words', () => {
  const verdict = decide({ base: CODEX_152, now: CODEX_163, candidates: none });
  const result = {
    agent: 'codex', from: '0.152.0', to: '0.163.0', ...verdict, base: CODEX_152, now: CODEX_163, candidates: none, switches: [], notes: [], noisy: [],
    lines: verdict.diffs.factory.map((d) => `factory: ${sentence(d)}`),
  };
  assert.equal(title(result), 'fix(list): Codex 0.163.0 behaves differently, measurement updated');
  assert.match(body(result), /<!-- watch:codex:0\.163\.0 -->/);
  assert.match(body(result), /\| processes left after quitting \| 0 \| 2 \|/);
  assert.match(body(result), /needs no decision: merge it once its checks pass/);
  assert.equal(summary(result), 'factory: model requests: 5 -> 7; factory: processes left running after quitting: 0 -> 2; factory: MB of program copies in the home folder: 0 -> 411');
  assert.equal(title({ ...result, verdict: 'unchanged' }), 'chore(watch): Codex 0.163.0 checked, nothing new');
  const checked = body({ ...result, ...decide({ base: CODEX_163, now: CODEX_163, candidates: none }), base: CODEX_163, lines: [] });
  assert.match(checked, /<!-- watch:codex:0\.163\.0 -->/, 'the next run finds the open pull request and does not measure this version again');
  assert.match(checked, /Merging this records the version as checked/);
  assert.doesNotMatch(checked, /Why this is open/);
  const stable = body({ ...result, agent: 'claude', channel: 'stable', from: '2.1.347', to: '2.1.345', verdict: 'unchanged' });
  assert.match(stable, /the version of Claude Code's stable channel/);
  assert.doesNotMatch(stable, /Nothing measured changed/, 'a stable version can differ from the recorded one');
});

// Intent: main takes changes only through a pull request whose test checks passed, so the
// watch never pushes there or merges. GitHub starts no pull_request workflow for a pull
// request made with the workflow token, so the watch starts test.yml, which main requires.
// The same run checks Claude Code's latest and stable versions; neither replaces the other.
test('publishing: every result is a pull request from the agent branch with its checks started, never a push to main or a merge', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-publish-'));
  try {
    const remote = path.join(root, 'remote.git');
    const work = path.join(root, 'work');
    const bin = path.join(root, 'bin');
    const log = path.join(root, 'gh.log');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x' };
    const sh = (cwd, ...args) => execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8', env }).trim();
    fs.mkdirSync(bin);
    // Stands in for the GitHub CLI: records each call up to its body, a started workflow with the
    // commit its branch holds on the remote, and says a branch has a pull request once one was created.
    fs.writeFileSync(path.join(bin, 'gh'), [
      '#!/bin/sh',
      'line=""',
      'for a in "$@"; do [ "$a" = --body ] && break; line="$line $a"; done',
      `[ "$1 $2" = "workflow run" ] && line="$line $(git ls-remote origin "refs/heads/$5" | cut -f1)"`,
      `echo "\${line# }" >> ${log}`,
      `case "$1 $2" in`,
      `"pr create") touch "${root}/open-$(echo "$4" | tr / _)";;`,
      `"pr list") if [ -e "${root}/open-$(echo "$4" | tr / _)" ]; then echo '[{"number":7,"body":"<!-- watch:codex:0.163.0 -->"}]'; else echo '[]'; fi;;`,
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    sh(root, 'git', 'init', '--bare', '-b', 'main', remote);
    sh(root, 'git', 'clone', remote, work);
    fs.mkdirSync(path.join(work, 'src'));
    fs.mkdirSync(path.join(work, 'watch/state'), { recursive: true });
    fs.writeFileSync(path.join(work, 'src/list.json'), '{}\n');
    fs.writeFileSync(path.join(work, 'watch/state/codex.json'), '{}\n');
    sh(work, 'git', 'add', '.');
    sh(work, 'git', 'commit', '-m', 'start');
    sh(work, 'git', 'push', 'origin', 'HEAD:main');
    // Stands in for main's protection: the remote refuses every push to main.
    fs.writeFileSync(path.join(remote, 'hooks/pre-receive'), '#!/bin/sh\nwhile read old new ref; do if [ "$ref" = refs/heads/main ]; then echo "main is protected" >&2; exit 1; fi; done\n', { mode: 0o755 });
    const start = sh(root, 'git', '--git-dir', remote, 'rev-parse', 'main');

    const publishAs = (i, over) => {
      sh(work, 'git', 'checkout', '-q', 'main');
      fs.writeFileSync(path.join(work, 'src/list.json'), `{"n":${i}}\n`);
      fs.writeFileSync(log, '');
      const result = {
        agent: 'codex', from: '0.152.0', to: '0.163.0', reasons: [], routine: false, lines: [],
        base: CODEX_152, now: CODEX_163, candidates: none, switches: [], notes: [], noisy: [], ...over,
      };
      fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(result));
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', `import { publish } from ${JSON.stringify(new URL('../watch/publish.js', import.meta.url).href)}; import fs from 'node:fs'; console.log(JSON.stringify(publish(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'result.json'))}, 'utf8')))));`],
        { cwd: work, encoding: 'utf8', env });
      const calls = fs.readFileSync(log, 'utf8').split('\n').map((l) => l.trimEnd()).filter(Boolean);
      const branch = `watch/${result.agent}${result.channel ? `-${result.channel}` : ''}`;
      const head = sh(root, 'git', '--git-dir', remote, 'rev-parse', branch);
      return { published: JSON.parse(out).published, calls, head, subject: sh(root, 'git', '--git-dir', remote, 'log', '-1', '--format=%s', branch) };
    };

    const checked = publishAs(1, { verdict: 'unchanged' });
    assert.equal(checked.published, 'opened');
    assert.equal(checked.subject, 'chore(watch): Codex 0.163.0 checked, nothing new');
    assert.ok(checked.calls.includes('pr create --head watch/codex --base main --title chore(watch): Codex 0.163.0 checked, nothing new'), checked.calls.join('\n'));
    assert.ok(checked.calls.includes(`workflow run test.yml --ref watch/codex ${checked.head}`), 'the required tests run on the commit the pull request shows');

    // A routine proposal needs no decision, yet it still waits for a person to merge it.
    const routine = publishAs(2, { verdict: 'proposal', reasons: ['the measurement changed'], routine: true });
    assert.equal(routine.published, 'updated');
    assert.equal(routine.subject, 'fix(list): Codex 0.163.0 behaves differently, measurement updated');
    assert.ok(routine.calls.includes('pr edit 7 --title fix(list): Codex 0.163.0 behaves differently, measurement updated'), routine.calls.join('\n'));
    assert.ok(!routine.calls.some((c) => c.startsWith('pr create')), 'the open pull request is updated, not a second one opened');
    assert.ok(routine.calls.includes(`workflow run test.yml --ref watch/codex ${routine.head}`), 'the tests run again on the new commit');

    const claude = { agent: 'claude', from: '2.1.347', to: '2.1.348', verdict: 'unchanged' };
    const latest = publishAs(3, claude);
    const stable = publishAs(4, { ...claude, to: '2.1.345', channel: 'stable' });
    assert.deepEqual([latest.published, stable.published], ['opened', 'opened']);
    assert.equal(stable.subject, 'chore(watch): Claude Code 2.1.345 (stable channel) measured');
    assert.ok(stable.calls.includes('pr create --head watch/claude-stable --base main --title chore(watch): Claude Code 2.1.345 (stable channel) measured'), stable.calls.join('\n'));
    assert.ok(stable.calls.includes(`workflow run test.yml --ref watch/claude-stable ${stable.head}`));
    assert.equal(sh(root, 'git', '--git-dir', remote, 'rev-parse', 'watch/claude'), latest.head, 'the latest version keeps its own pull request');

    for (const { calls } of [checked, routine, latest, stable]) {
      assert.ok(!calls.some((c) => c.startsWith('pr merge')), 'the watch never merges its own pull request');
    }
    assert.ok([checked, routine].every(({ calls }) => calls.filter((c) => c.startsWith('workflow run')).every((c) => c.includes(' --ref watch/codex '))), 'checks start only on the pull request branch');
    assert.equal(sh(root, 'git', '--git-dir', remote, 'rev-parse', 'main'), start, 'main is untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scan names a version the watch checked, and still flags one it did not', (t) => {
  const box = sandbox(t, { '.claude/settings.json': '{}\n' });
  fs.writeFileSync(path.join(box.home, 'bin/claude'), '#!/bin/sh\necho "2.1.348 (Claude Code)"\n', { mode: 0o755 });
  const lines = [];
  const ctx = makeContext(box.env, 'linux');
  scan(ctx, (line) => lines.push(line));
  assert.ok(lines.includes('  not measured: the list was checked on 2.1.347, you have 2.1.348'));
  lines.length = 0;
  ctx.checked = () => [{ version: '2.1.348', date: '2026-12-16', summary: 'same result as 2.1.347' }];
  scan(ctx, (line) => lines.push(line));
  assert.ok(lines.includes('  checked on 2026-12-16: same result as 2.1.347'));
  assert.ok(!lines.some((l) => l.startsWith('  not measured')));
});

// Intent: people on Claude Code's stable channel (2.1.345 while latest is 2.1.347) are told
// what was measured on their version, not "not measured".
test('the stable version is measured only when it exists and the list does not hold it', () => {
  const checked = [{ version: '2.1.347' }];
  assert.equal(stableToMeasure('2.1.345', { recorded: '2.1.347', checked }), true);
  assert.equal(stableToMeasure('2.1.345', { recorded: '2.1.347', checked: [...checked, { version: '2.1.345' }] }), false, 'already measured');
  assert.equal(stableToMeasure('2.1.347', { recorded: '2.1.347', checked }), false, 'stable is the newest version');
  assert.equal(stableToMeasure('', { recorded: '2.1.347', checked }), false, 'no stable tag');
  assert.equal(stableToMeasure('2.1.345-beta.1', { recorded: '2.1.347', checked }), false, 'only releases');
});

test('the list keeps the measured versions of both channels, once each, oldest first', () => {
  const latest = { version: '2.1.347', date: '2026-12-15', summary: 'the version the list was measured on' };
  const stable = { version: '2.1.345', date: '2026-12-16', summary: 'same result as 2.1.347 (stable channel)' };
  const both = withChecked([latest], stable);
  assert.deepEqual(both.map((c) => c.version), ['2.1.345', '2.1.347']);
  const next = withChecked(both, { version: '2.1.348', date: '2026-12-17', summary: 'x' });
  assert.deepEqual(next.map((c) => c.version), ['2.1.345', '2.1.347', '2.1.348'], 'a new latest does not push the stable version out');
  assert.equal(withChecked(next, { ...stable, summary: 'again' }).filter((c) => c.version === '2.1.345').length, 1);
});

test('a stable measurement says so in its commit and in what scan prints', (t) => {
  const result = { agent: 'claude', channel: 'stable', from: '2.1.347', to: '2.1.345', verdict: 'unchanged', lines: [] };
  assert.equal(title(result), 'chore(watch): Claude Code 2.1.345 (stable channel) measured');
  assert.equal(summary(result), 'same result as 2.1.347 (stable channel)');
  const box = sandbox(t, { '.claude/settings.json': '{}\n' });
  fs.writeFileSync(path.join(box.home, 'bin/claude'), '#!/bin/sh\necho "2.1.345 (Claude Code)"\n', { mode: 0o755 });
  const ctx = makeContext(box.env, 'linux');
  ctx.checked = () => [{ version: '2.1.345', date: '2026-12-16', summary: summary(result) }];
  const lines = [];
  scan(ctx, (line) => lines.push(line));
  assert.ok(lines.includes('  checked on 2026-12-16: same result as 2.1.347 (stable channel)'));
  assert.ok(!lines.some((l) => l.startsWith('  not measured')));
});

// Intent: a day with no new version passes the daily job. Its "Check each agent" step stopped with
// ENOENT writing result.json, because only a trial makes the results folder.
test('a nothing-new verdict writes its result into a results folder that does not exist yet', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-watch-cli-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const { version } = JSON.parse(fs.readFileSync(new URL('../watch/state/codex.json', import.meta.url), 'utf8'));
  const results = path.join(work, 'watch', 'codex');
  execFileSync(process.execPath, [fileURLToPath(new URL('../watch/watch.js', import.meta.url)), 'run', 'codex', '--to', version, '--dry-run', '--results', results], {
    env: { ...process.env, QYA_TRIAL_WORK: path.join(work, 'cache') }, encoding: 'utf8',
  });
  const written = JSON.parse(fs.readFileSync(path.join(results, 'result.json'), 'utf8'));
  assert.deepEqual(written, { agent: 'codex', verdict: 'nothing-new', from: version, to: version });
});
