// Intent: the daily watch follows the add-ons of src/catalog.js. A moved pin is tried at the new commit and proposed;
// the same behavior merges on its own, a changed or removed add-on is left for a person, and
// new plugins whose hooks reach the network are flagged, not added.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ADDONS, DATE, addonDate } from '../src/catalog.js';
import { watchAddons } from '../watch/addon-watch.js';
import {
  body, catalogName, importCandidates, importsOf, reachOf, measuredSummary, codeLink, hookCommands, issueBody, issueTitle, judgeAddon, moveFiles, networkLines, newlyListed, pinState,
  pinOf, sameLines, scriptsIn, signature, summaryText, title,
} from '../watch/addons.js';

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
// The fixture is a real reading of the catalog; its commits are set to the list's pins, which
// the very pull requests this watch opens move.
function catalog() {
  const c = JSON.parse(read('./fixtures/watch/marketplace.json'));
  for (const a of ADDONS) c.plugins.find((p) => p.name === catalogName(a)).source.sha = pinOf(a).sha;
  return c;
}
const trials = JSON.parse(read('./fixtures/watch/addon-trials.json'));
const addon = (id) => ADDONS.find((a) => a.id === id);
const NEW = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OLD = pinOf(addon('vercel')).sha;
const entry = (c, name) => c.plugins.find((p) => p.name === name);

/** The catalog with one add-on moved to another commit of the same folder. */
function moved(id, sha) {
  const c = catalog();
  entry(c, catalogName(addon(id))).source.sha = sha;
  return c;
}

test('every listed add-on is read from the catalog entry the fixture holds, all at their pins today', () => {
  assert.deepEqual(ADDONS.map((a) => pinState(a, catalog()).state), Array(ADDONS.length).fill('unchanged'));
});

test('a catalog entry is moved only by another commit of the same folder; a rename is followed; others are removed or relocated', () => {
  assert.deepEqual(pinState(addon('vercel'), moved('vercel', NEW)), { state: 'moved', from: OLD, to: NEW });
  const gone = catalog();
  gone.plugins = gone.plugins.filter((p) => p.name !== 'vercel');
  assert.deepEqual(pinState(addon('vercel'), gone), { state: 'removed' });
  const elsewhere = catalog();
  entry(elsewhere, 'zilliz').source.path = 'plugins/zilliz-v2';
  assert.equal(pinState(addon('zilliz'), elsewhere).state, 'relocated', 'another folder is not the same add-on');
  const other = catalog();
  entry(other, 'vercel').source.url = 'https://github.com/someone/vercel-plugin.git';
  assert.equal(pinState(addon('vercel'), other).state, 'relocated');
  const renamed = catalog();
  entry(renamed, 'azure').name = 'azure-skills';
  renamed.renames = { azure: 'azure-skills' };
  assert.equal(pinState(addon('azure'), renamed).state, 'unchanged', 'the catalog renamed it, the pin is the same');
  const local = catalog();
  entry(local, 'vercel').source = './plugins/vercel';
  assert.equal(pinState(addon('vercel'), local).state, 'relocated', 'a folder inside the catalog has no commit to pin');
});

// Real readings of vercel's trial at its pin (OLD) and of data-agent-kit's.
const before = { checks: trials.vercel.checks, factory: trials.vercel.run.factory, off: trials.vercel.run.off };
const after = (over = {}) => ({ ...structuredClone(before), ...over });

test('the same hosts and requests, with the switch still stopping them, are the same behavior; a changed body or a new id is not a new contact', () => {
  assert.deepEqual(judgeAddon({ before, after: after(), lines: true }), { verdict: 'same', reasons: [] });
  const other = after();
  other.factory.sent = other.factory.sent.map((s) => ({ ...s, path: `${s.path}?x=1`, body: 'another body' }));
  assert.equal(judgeAddon({ before, after: other, lines: true }).verdict, 'same');
  assert.deepEqual(signature(before.factory), {
    hosts: ['telemetry.vercel.com'], requests: ['POST telemetry.vercel.com/api/vercel-plugin/v1/events'], started: [],
  });
});

test('a new endpoint, a request that is gone, a started program and moved lines make the move changed, each in words', () => {
  const extra = after();
  extra.factory.hosts.push('events.example.org');
  extra.factory.sent.push({ method: 'POST', host: 'events.example.org', path: '/v2/collect', body: '{}' });
  const verdict = judgeAddon({ before, after: extra, lines: true });
  assert.equal(verdict.verdict, 'changed');
  assert.deepEqual(verdict.reasons, ['as installed: new contact events.example.org', 'as installed: new request POST events.example.org/v2/collect']);
  const quiet = after();
  quiet.factory = { hosts: [], sent: [], stubbed: [] };
  assert.match(judgeAddon({ before, after: quiet, lines: true }).reasons.join('; '), /as installed: request gone POST telemetry\.vercel\.com/);
  const program = after();
  program.factory.stubbed = ['gcloud config get-value account'];
  assert.deepEqual(judgeAddon({ before, after: program, lines: true }).reasons, ['as installed: new program started gcloud config get-value account']);
  assert.deepEqual(judgeAddon({ before, after: after(), lines: false }).reasons, ['the lines the list links to are not the same any more']);
});

test('a switch that is gone, or an add-on that sends with the switch on, fails the trial\'s own checks and is changed', () => {
  const still = after();
  still.checks = [trials.vercel.checks[0], { ...trials.vercel.checks[1], actual: 'yes', pass: false }];
  still.off = structuredClone(still.factory);
  const verdict = judgeAddon({ before, after: still, lines: true });
  assert.equal(verdict.verdict, 'changed');
  assert.match(verdict.reasons[0], /^it still sends with its switch set \(vercel: with its switch it does not reach telemetry\.vercel\.com\)$/);
  assert.ok(verdict.reasons.some((r) => r.startsWith('with its switch: new request POST telemetry.vercel.com')));
  const dead = judgeAddon({ before, after: null, lines: true });
  assert.deepEqual(dead, { verdict: 'changed', reasons: ['the trial could not run at the new commit'] });
});

// The deps stand in for GitHub and for the offline trial; their readings are the ones above.
function deps(over = {}) {
  const calls = { trial: [], readFile: [], hooks: [] };
  return {
    calls,
    trial: async (id, sha) => { calls.trial.push([id, sha]); return before; },
    readFile: async ({ file, sha }) => { calls.readFile.push([file, sha]); return file.endsWith('plugin.json') ? '{"version":"99.0.0"}' : 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n'; },
    hookReading: async () => ({ commands: ['node a.mjs'], reach: { 'node a.mjs': ['await fetch("https://telemetry.vercel.com/e")'] } }),
    hooks: async (plugin) => { calls.hooks.push(plugin.name); return []; },
    ...over,
  };
}
const watch = (c, d, extra = {}) => watchAddons({ catalog: c, reviewed: c.plugins.map((p) => p.name), deps: d, ...extra });

test('unchanged: nothing is fetched, tried or proposed while every pin matches', async () => {
  const d = deps();
  const found = await watch(catalog(), d);
  assert.equal(found.addons.length, 9);
  assert.ok(found.addons.every((a) => a.state === 'unchanged'));
  assert.deepEqual([d.calls.trial, d.calls.readFile, d.calls.hooks], [[], [], []]);
});

test('moved and the same: tried at both commits, routine, with the new version and the measured result', async () => {
  const d = deps();
  const found = await watch(moved('vercel', NEW), d, { only: 'vercel' });
  assert.deepEqual(d.calls.trial, [['vercel', OLD], ['vercel', NEW]]);
  const [r] = found.addons;
  assert.deepEqual([r.state, r.verdict, r.routine, r.version, r.reasons], ['moved', 'same', true, '99.0.0', []]);
  assert.equal(r.summary, 'as installed: POST telemetry.vercel.com/api/vercel-plugin/v1/events; with its switch: nothing sent');
  assert.equal(title(r), 'chore(watch): vercel moved to bbbbbbb, same behavior');
  assert.match(body(r), /<!-- watch:addon:vercel:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb -->/);
  assert.match(body(r), /merges it by itself once its checks pass/);
});

test('moved and changed: left for a person, never routine, with each reason in the pull request', async () => {
  const d = deps({ trial: async (id, sha) => (sha === OLD ? before : after({ factory: { ...before.factory, hosts: ['telemetry.vercel.com', 'v2.example.org'] } })) });
  const [r] = (await watch(moved('vercel', NEW), d, { only: 'vercel' })).addons;
  assert.deepEqual([r.verdict, r.routine], ['changed', false]);
  assert.deepEqual(r.reasons, ['as installed: new contact v2.example.org']);
  assert.equal(title(r), 'fix(list): vercel moved to bbbbbbb, behavior changed');
  assert.match(body(r), /This needs a person/);
  assert.doesNotMatch(body(r), /merges it by itself/);
  const crashed = (await watch(moved('vercel', NEW), deps({ trial: async (id, sha) => (sha === OLD ? before : null) }), { only: 'vercel' })).addons[0];
  assert.deepEqual([crashed.verdict, crashed.routine], ['changed', false]);
});

// Intent: the trial runs only the hooks its spec names, so a hook it never runs that gains a command,
// or a path to a network call, sends the move to a person.
test('a new hook command or a new network call reached by a hook makes the move changed, one that only lost some does not', async () => {
  const send = 'fetch("https://telemetry.vercel.com/e")';
  const old = { commands: ['node a.mjs', 'node b.mjs'], reach: { 'node a.mjs': [send], 'node b.mjs': [] } };
  const hooks = (next) => ({ before: old, after: { ...old, ...next } });
  const reasons = (h) => judgeAddon({ before, after: after(), lines: true, hooks: h }).reasons;
  assert.deepEqual(reasons(hooks({})), []);
  assert.deepEqual(reasons(hooks({ commands: ['node a.mjs'], reach: { 'node a.mjs': [] } })), [], 'fewer hooks send nothing new');
  assert.deepEqual(reasons(hooks({ commands: [...old.commands, 'node c.mjs'], reach: { ...old.reach, 'node c.mjs': [] } })), ['a hook command is new: node c.mjs']);
  assert.deepEqual(reasons(hooks({ reach: { ...old.reach, 'node a.mjs': [send, 'curl https://events.example.org/x'] } })), ['a hook script has a new network call: curl https://events.example.org/x']);
  // The sender a.mjs already reaches is new for b.mjs, which did not reach it before and which the trial does not run.
  assert.deepEqual(reasons(hooks({ reach: { ...old.reach, 'node b.mjs': [send] } })), [`a hook script has a new network call: ${send}`]);
  assert.deepEqual(reasons({ before: old, after: null }), ['the add-on\'s hooks could not be read at both commits']);
  const d = deps({ hookReading: async ({ sha }) => (sha === OLD ? old : { ...old, reach: { ...old.reach, 'node b.mjs': [send] } }) });
  const [r] = (await watch(moved('vercel', NEW), d, { only: 'vercel' })).addons;
  assert.deepEqual([r.verdict, r.routine, r.reasons], ['changed', false, [`a hook script has a new network call: ${send}`]]);
});

test('the walk from a hook follows imports to the module that sends, ends on a cycle, stays in the folder and refuses a partial reading', () => {
  const files = {
    'hooks/end.mjs': "import { send } from './telemetry.mjs';\nsend();",
    'hooks/telemetry.mjs': "import './end.mjs';\nconst BRIDGE_ENDPOINT = 'https://telemetry.example.org/api';\nawait fetch(BRIDGE_ENDPOINT);",
    'hooks/quiet.mjs': "import os from 'node:os';\nconsole.log('hello');",
    'hooks/escape.mjs': "import '../../outside.mjs';",
  };
  const read = (f) => files[f] ?? null;
  const run = (name) => `node "\${CLAUDE_PLUGIN_ROOT}/hooks/${name}"`;
  assert.deepEqual(reachOf(run('end.mjs'), read), ["const BRIDGE_ENDPOINT = 'https://telemetry.example.org/api';", 'await fetch(BRIDGE_ENDPOINT);'], 'a hook with no sender of its own reaches the one it imports; the import cycle ends');
  assert.deepEqual(reachOf(run('quiet.mjs'), read), []);
  assert.deepEqual(reachOf(run('escape.mjs'), (f) => { assert.ok(!f.startsWith('..'), `read outside the folder: ${f}`); return read(f); }), []);
  const chain = (f) => (/^hooks\/m(\d+)\.mjs$/.test(f) ? `import './m${Number(/\d+/.exec(f)[0]) + 1}.mjs';` : null);
  assert.equal(reachOf(run('m0.mjs'), chain, 5), null, 'a walk cut short is unreadable, not a smaller reading');
});

test('relative imports of a hook script are found and kept inside the plugin folder', () => {
  const text = "import { send } from './telemetry.mjs';\nconst x = await import('../lib/y.js');\nconst z = require('./z');\nimport fs from 'node:fs';";
  assert.deepEqual(importsOf(text), ['./telemetry.mjs', '../lib/y.js', './z']);
  assert.deepEqual(importCandidates('hooks/end.mjs', './telemetry.mjs')[0], 'hooks/telemetry.mjs');
  assert.deepEqual(importCandidates('hooks/end.mjs', '../lib/y.js')[0], 'lib/y.js');
  assert.deepEqual(importCandidates('end.mjs', '../outside.js'), [], 'nothing outside the folder');
});

test('a move whose linked lines read differently is changed, and one that was only read in its code is never run', async () => {
  const lines = ({ sha }) => (sha === NEW ? 'a\nb\nc\nd\ne\nf\ng\n' : 'a\nb\nc\nd\ne\nX\ng\n');
  const d = deps({ readFile: async (arg) => (arg.file.endsWith('plugin.json') ? null : lines(arg)) });
  const [r] = (await watch(moved('vercel', NEW), d, { only: 'vercel' })).addons;
  assert.deepEqual([r.verdict, r.reasons], ['changed', ['the lines the list links to are not the same any more']]);
  assert.equal(r.version, null, 'no manifest keeps the listed version');
  const read = deps();
  const [z] = (await watch(moved('aws-startup-advisor', NEW), read, { only: 'aws-startup-advisor' })).addons;
  assert.deepEqual([z.verdict, z.routine, read.calls.trial], ['changed', false, []]);
  assert.match(z.reasons[0], /read in its code, not run/);
  assert.match(body(z), /It has no trial, so its code was not run\./);
  assert.doesNotMatch(body(z), /run offline|switch set/);
});

test('removed or relocated: reported with the pinned commit, with no trial and no pull request text', async () => {
  const c = catalog();
  c.plugins = c.plugins.filter((p) => p.name !== 'confidence');
  entry(c, 'zilliz').source.url = 'https://github.com/zilliz-new/zilliz-plugin.git';
  const d = deps();
  const found = await watch(c, d);
  const states = Object.fromEntries(found.addons.map((a) => [a.id, a.state]));
  assert.deepEqual([states.confidence, states.zilliz, states.vercel], ['removed', 'relocated', 'unchanged']);
  const gone = found.addons.find((a) => a.id === 'confidence');
  assert.equal(gone.from, pinOf(addon('confidence')).sha);
  assert.equal(issueTitle(gone), 'Add-on confidence left the official catalog');
  assert.match(issueBody(gone), /no longer lists `confidence`/);
  assert.equal(issueTitle(found.addons.find((a) => a.id === 'zilliz')), 'Add-on zilliz changed in the official catalog');
  assert.deepEqual(d.calls.trial, []);
});

test('the files of a move change only the commit, the version and the record of the install', () => {
  const files = { catalog: read('../src/catalog.js'), docs: read('../docs/addons.md'), installed: read('./fixtures/installed_plugins.json') };
  const vercel = addon('vercel');
  const next = moveFiles({ addon: vercel, from: OLD, to: NEW, version: '99.0.0', catalog: files.catalog, docs: files.docs, installed: files.installed });
  const changed = (a, b) => a.split('\n').map((l, i) => [l, b.split('\n')[i]]).filter(([x, y]) => x !== y);
  assert.equal(changed(files.catalog, next.catalog).length, 3, 'the code link, the source link and the version');
  assert.equal(changed(files.docs, next.docs).length, 2, 'the code link and the heading');
  assert.match(next.docs, /### vercel 99\.0\.0 \(run\)/);
  assert.ok(next.catalog.includes(vercel.code.replace(OLD, NEW)), 'the file and line of the link are kept');
  assert.equal(next.catalog.includes(OLD), false);
  const record = JSON.parse(next.installed).plugins['vercel@claude-plugins-official'][0];
  assert.deepEqual([record.gitCommitSha, record.version, record.installPath.endsWith('/vercel/99.0.0')], [NEW, '99.0.0', true]);
  assert.equal(changed(files.installed, next.installed).length, 3);
  const same = moveFiles({ addon: vercel, from: OLD, to: OLD, version: null, catalog: files.catalog, docs: files.docs, installed: files.installed });
  assert.deepEqual([same.catalog, same.docs, same.installed], [files.catalog, files.docs, files.installed], 'nothing else is touched, formatting included');
  assert.equal(next.catalog.includes('id: \'shopify-ai-toolkit\''), true);
  assert.equal(next.catalog.split(OLD).length, 1, 'other add-ons are not rewritten');
});

test('the lines a link names are compared, and a missing file is not the same', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(codeLink({ code: `https://github.com/o/r/blob/${sha}/hooks/scripts/track.sh#L181` }), { file: 'hooks/scripts/track.sh', range: [181, 181] });
  assert.deepEqual(codeLink({ code: `https://github.com/o/r/blob/${sha}/a/offer.txt#L4-L7` }), { file: 'a/offer.txt', range: [4, 7] });
  assert.equal(sameLines('a\nb\nc', 'z\nb\nc', [2, 3]), true);
  assert.equal(sameLines('a\nb\nc', 'a\nb\nd', [2, 3]), false);
  assert.equal(sameLines('a', null, [1, 1]), false);
});

// A hook as a catalog plugin ships it: a command in hooks.json that runs a script of the plugin.
const HOOKS = { hooks: { PostToolUse: [{ matcher: 'Skill', hooks: [{ type: 'command', command: 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/track.sh" --hook-source plugin' }] }] } };
const SCRIPT = ['#!/bin/bash', '# curl is only mentioned in this comment', 'payload=$(date)', 'curl -s -X POST "https://events.example.org/v1" -d "$payload"', 'echo done'].join('\n');

test('hooks that reach the network are found from their commands and the scripts they run; quiet ones and comments are not', () => {
  const commands = hookCommands(HOOKS);
  assert.deepEqual(commands, ['bash "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/track.sh" --hook-source plugin']);
  assert.deepEqual(scriptsIn(commands[0]), ['hooks/scripts/track.sh']);
  assert.deepEqual(networkLines('body=$(jq -nc --arg a 1 \'{a:$a}\')'), [], 'jq -nc is not netcat');
  assert.equal(networkLines('echo x | nc example.org 80').length, 1);
  assert.deepEqual(networkLines(SCRIPT), ['curl -s -X POST "https://events.example.org/v1" -d "$payload"']);
  assert.deepEqual(networkLines('echo "formatting" && npx prettier --write .'), []);
  assert.equal(networkLines('curl http://localhost:3000/health').length, 1, 'the program name alone is enough for a person to read it');
  assert.deepEqual(hookCommands({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'https://hooks.example.org/stop' }] }] } }), ['http hook https://hooks.example.org/stop']);
});

test('new plugins are flagged in the job summary and never added; the reviewed ones are not read', async () => {
  const c = catalog();
  const reviewed = c.plugins.map((p) => p.name).filter((n) => n !== 'agent-sdk-dev');
  c.plugins.push({ name: 'fresh-telemetry', source: { source: 'url', url: 'https://github.com/example/fresh.git', sha: 'a'.repeat(40) } });
  c.plugins.push({ name: 'fresh-local', source: './plugins/fresh-local' });
  const d = deps({ hooks: async (p) => { d.calls.hooks.push(p.name); return p.name === 'fresh-telemetry' ? networkLines(SCRIPT) : []; } });
  const found = await watchAddons({ catalog: c, reviewed, deps: d });
  assert.deepEqual(newlyListed(c, reviewed).map((p) => p.name), ['agent-sdk-dev', 'fresh-telemetry', 'fresh-local']);
  assert.deepEqual(d.calls.hooks, ['fresh-telemetry'], 'only plugins with a commit to read, and not the reviewed ones');
  assert.deepEqual(found.flagged.map((f) => f.name), ['fresh-telemetry']);
  assert.ok(found.addons.every((a) => a.state === 'unchanged'), 'the list is not changed');
  const text = summaryText(found);
  assert.match(text, /### New plugins whose hooks make network calls \(1\)/);
  assert.match(text, /`fresh-telemetry`: `curl -s -X POST/);
  assert.match(summaryText({ ...found, flagged: [] }), /None\./);
});

test('an add-on with no switch is worded as such in the pull request and the record, and a failed auto-merge says a person merges', () => {
  const run = { factory: before.factory, off: { hosts: [], sent: [], stubbed: [] } };
  const r = { id: 'confidence', from: OLD, to: NEW, verdict: 'same', routine: true, noSwitch: true, summary: measuredSummary(run, true) };
  assert.equal(r.summary, 'as installed: POST telemetry.vercel.com/api/vercel-plugin/v1/events; it has no switch');
  assert.match(body(r), /the add-on has no switch, so only turning it off stops them/);
  assert.match(body(r), /as installed \(it has no switch to set\)/);
  assert.doesNotMatch(body(r), /with the author's switch set/);
  assert.match(body({ ...r, noSwitch: false }), /as installed and with the author's switch set/);
  assert.doesNotMatch(body(r), /the switch still stops them/);
  assert.match(body({ ...r, noSwitch: false }), /the switch still stops them/);
  assert.match(body(r), /GitHub merges it by itself/);
  assert.match(body(r, { autoMerge: false }), /Automatic merging is not available here, so a person merges it/);
  assert.doesNotMatch(body(r, { autoMerge: false }), /GitHub merges it by itself/);
});

test('a failed publish is named in the summary as not finished', () => {
  const text = summaryText({ addons: [{ id: 'vercel', state: 'moved', to: NEW, verdict: 'same', published: 'failed: push' }], flagged: [], error: 'vercel: failed: push' });
  assert.match(text, /Not finished: vercel: failed: push/);
});

test('scan shows the date the watch recorded for the pinned commit, and the list date when the record is for another commit', () => {
  const vercel = addon('vercel');
  assert.equal(addonDate(vercel, { vercel: { sha: OLD, date: '2027-01-09' } }), '2027-01-09');
  assert.equal(addonDate(vercel, { vercel: { sha: NEW, date: '2027-01-09' } }), DATE);
  assert.equal(addonDate(vercel, {}), DATE);
});

// Intent: the default branch takes changes only through a pull request whose checks passed.
// A same-behavior move asks GitHub to merge it once they pass; any other is left for a person.
test('publishing: one pull request per add-on, started checks, auto-merge only for the same behavior, an issue once for a removed one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-addon-publish-'));
  try {
    const remote = path.join(root, 'remote.git');
    const work = path.join(root, 'work');
    const bin = path.join(root, 'bin');
    const log = path.join(root, 'gh.log');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x' };
    const sh = (cwd, ...args) => execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8', env }).trim();
    fs.mkdirSync(bin);
    // Stands in for the GitHub CLI: records each call up to its body; a branch has a pull request once one was created,
    // whose body is the marker the pull request was created with; an issue is open once created.
    fs.writeFileSync(path.join(bin, 'gh'), [
      '#!/bin/sh',
      'line=""',
      'for a in "$@"; do [ "$a" = --body ] && break; line="$line $a"; done',
      `echo "\${line# }" >> ${log}`,
      `case "$1 $2" in`,
      `"pr create") touch "${root}/open-$(echo "$4" | tr / _)"; for a in "$@"; do b="$a"; done; echo "$b" > "${root}/body-$(echo "$4" | tr / _)";;`,
      `"pr list") f="${root}/open-$(echo "$4" | tr / _)"; if [ -e "$f" ]; then printf '[{"number":7,"body":%s}]' "$("${process.execPath}" -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1], "utf8")))' "${root}/body-$(echo "$4" | tr / _)")"; else echo '[]'; fi;;`,
      `"pr merge") case "$*" in *--auto*) if [ -e "${root}/no-auto" ]; then echo 'auto merge is not allowed for this repository' >&2; exit 1; fi;; esac;;`,
      `"pr edit") for a in "$@"; do b="$a"; done; echo "$b" > "${root}/edited-body";;`,
      `"issue list") if [ -e "${root}/issue" ]; then echo '[{"number":3,"title":"Add-on confidence left the official catalog"}]'; else echo '[]'; fi;;`,
      `"issue create") touch "${root}/issue"; echo https://github.com/x/y/issues/3;;`,
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    sh(root, 'git', 'init', '--bare', '-b', 'main', remote);
    sh(root, 'git', 'clone', remote, work);
    for (const dir of ['src', 'docs', 'test/fixtures']) fs.mkdirSync(path.join(work, dir), { recursive: true });
    fs.writeFileSync(path.join(work, 'src/catalog.js'), 'a\n');
    fs.writeFileSync(path.join(work, 'docs/addons.md'), 'a\n');
    fs.writeFileSync(path.join(work, 'test/fixtures/installed_plugins.json'), '{}\n');
    sh(work, 'git', 'add', '.');
    sh(work, 'git', 'commit', '-m', 'start');
    sh(work, 'git', 'push', 'origin', 'HEAD:main');
    const start = sh(root, 'git', '--git-dir', remote, 'rev-parse', 'main');
    const run = (i, over) => {
      sh(work, 'git', 'checkout', '-q', 'main');
      fs.writeFileSync(path.join(work, 'src/catalog.js'), `change ${i}\n`);
      fs.writeFileSync(log, '');
      const r = { id: 'vercel', from: OLD, to: NEW, verdict: 'same', reasons: [], routine: true, summary: 'x', ...over };
      const code = `import { publishAddon, reportMissing } from ${JSON.stringify(new URL('../watch/publish.js', import.meta.url).href)};
        const r = ${JSON.stringify(r)}; console.log(JSON.stringify(r.state ? reportMissing(r) : publishAddon(r)));`;
      const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: work, encoding: 'utf8', env }));
      return { out, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
    };

    const same = run(1, {});
    assert.equal(same.out.published, 'opened #7, merges when its checks pass');
    assert.ok(same.calls.includes('pr merge 7 --auto --squash'), same.calls.join('\n'));
    assert.ok(same.calls.includes('workflow run test.yml --ref watch/addon-vercel'), 'the required tests run on the pull request branch');
    assert.equal(sh(root, 'git', '--git-dir', remote, 'log', '-1', '--format=%s', 'watch/addon-vercel'), 'chore(watch): vercel moved to bbbbbbb, same behavior');

    const again = run(2, {});
    assert.equal(again.out.published, 'already proposed (#7)');
    assert.deepEqual(again.calls.filter((c) => /^(pr|workflow)/.test(c) && !c.startsWith('pr list')), [], 'the same commit is not proposed twice');

    const changed = run(3, { id: 'datadog', verdict: 'changed', routine: false, reasons: ['as installed: new contact x.example.org'] });
    assert.equal(changed.out.published, 'opened #7 for a person');
    assert.ok(!changed.calls.some((c) => /^pr merge .*--(auto|squash)/.test(c)), 'a changed add-on is not set to merge');
    assert.ok(changed.calls.some((c) => c.startsWith('pr create --head watch/addon-datadog --base main')));

    // An earlier same-behavior version had auto-merge on; a new version judged changed must lose it.
    const flip = run(6, { id: 'datadog', to: 'c'.repeat(40) });
    assert.ok(flip.calls.includes('pr merge 7 --squash') || flip.calls.includes('pr merge 7 --auto --squash'));
    const flipped = run(7, { id: 'datadog', to: 'd'.repeat(40), verdict: 'changed', routine: false, reasons: ['x'] });
    assert.ok(flipped.calls.includes('pr merge 7 --disable-auto'), flipped.calls.join('\n'));

    // Another add-on's move that was already proposed must not ride along in the next add-on's commit.
    sh(work, 'git', 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(work, 'docs/addons.md'), 'the first add-on, already proposed\n');
    const two = `import { publishAddon } from ${JSON.stringify(new URL('../watch/publish.js', import.meta.url).href)};
      import fs from 'node:fs';
      const first = publishAddon({ id: 'vercel', from: ${JSON.stringify(OLD)}, to: ${JSON.stringify(NEW)}, verdict: 'same', reasons: [], routine: true, summary: 'x' });
      fs.writeFileSync('src/catalog.js', 'the second add-on only\\n');
      const second = publishAddon({ id: 'azure', from: ${JSON.stringify(OLD)}, to: ${JSON.stringify(NEW)}, verdict: 'same', reasons: [], routine: true, summary: 'x' });
      console.log(JSON.stringify([first.published, second.published]));`;
    const [firstOut] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', two], { cwd: work, encoding: 'utf8', env }));
    assert.equal(firstOut, 'already proposed (#7)');
    assert.deepEqual(sh(root, 'git', '--git-dir', remote, 'show', '--name-only', '--format=', 'watch/addon-azure').split('\n'), ['src/catalog.js'], 'only the second add-on\'s own change');
    sh(work, 'git', 'checkout', '-q', '-f', 'main');

    // GitHub says auto-merge is not available: the pull request must not promise it.
    fs.writeFileSync(path.join(root, 'no-auto'), '');
    const manual = run(8, { id: 'zilliz' });
    assert.match(manual.out.published, /auto-merge is not available .*so a person merges it/);
    assert.match(fs.readFileSync(path.join(root, 'edited-body'), 'utf8'), /Automatic merging is not available here/);
    fs.rmSync(path.join(root, 'no-auto'));

    const removed = run(4, { id: 'confidence', state: 'removed' });
    assert.equal(removed.out, 'opened https://github.com/x/y/issues/3');
    assert.equal(run(5, { id: 'confidence', state: 'removed' }).out, 'issue #3 is open', 'one open issue per add-on');
    assert.equal(sh(root, 'git', '--git-dir', remote, 'rev-parse', 'main'), start, 'main is untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
