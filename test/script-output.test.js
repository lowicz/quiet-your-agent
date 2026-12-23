// Intent: people who keep settings as code can read the scan as JSON, fail a CI job
// on it, and print the keys quiet would write, with nothing written to disk.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { tomlDoc } from '../src/toml-doc.js';
import { ADDONS, commitOf } from '../src/catalog.js';
import { installAddons, ok, sandbox, withGemini } from './helpers.js';

const SETTINGS = '{\n  "model": "opus",\n  "env": { "FOO": "1" }\n}\n';
const home = (t) => sandbox(t, { '.claude/settings.json': SETTINGS, '.codex/config.toml': 'model = "gpt"\n' });
const everything = (box) => fs.readdirSync(box.home, { recursive: true }).filter((f) => !f.startsWith('bin')).sort();
const json = (result) => JSON.parse(ok(result));

test('scan --json prints the versioned schema', async (t) => {
  const box = home(t);
  const data = json(await box.run(['scan', '--json']));
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(data.tool, { name: 'quiet-your-agent', version: JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version });
  assert.deepEqual(data.agents.map((a) => [a.id, a.version, a.listCheck]), [['claude', '2.1.347', 'measured'], ['codex', '0.177.4', 'measured'], ['gemini', null, 'measured'], ['qwen', null, 'measured']]);
  const survey = data.items.find((i) => i.id === 'claude-survey');
  assert.equal(survey.state, 'on');
  assert.deepEqual(survey.switch, { file: box.file('.claude/settings.json'), keys: ['env', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY'], value: '1', wholeAddon: false });
  assert.equal(data.items.find((i) => i.id === 'codex-daemon').switch.value, false);
  assert.deepEqual(data.items.filter((i) => !i.switch).map((i) => i.kind), ['no-switch', 'no-switch']);
  assert.equal(data.summary.on + data.summary.off + data.summary.unknown + data.summary.noSwitch, data.items.length);
});

test('scan --json shows add-ons and what a quiet run turned off', async (t) => {
  const box = home(t);
  installAddons(box, ['vercel', 'aws-startup-advisor']);
  ok(await box.run(['quiet', '--yes', '--disable-addons']));
  const data = json(await box.run(['scan', '--json']));
  const vercel = data.items.find((i) => i.id === 'addon-vercel');
  assert.equal(vercel.state, 'off');
  assert.deepEqual(vercel.switch.keys, ['env', 'VERCEL_PLUGIN_TELEMETRY']);
  const aws = data.items.find((i) => i.id === 'addon-aws-startup-advisor');
  assert.equal(aws.state, 'off');
  assert.equal(aws.switch.wholeAddon, true);
  assert.equal(data.items.find((i) => i.id === 'claude-telemetry').state, 'on');
});

test('scan --json and --check write nothing, not even the record of the last scan', async (t) => {
  const box = home(t);
  const before = everything(box);
  await box.run(['scan', '--json']);
  await box.run(['scan', '--check']);
  assert.deepEqual(everything(box), before);
  await box.run(['scan']);
  assert.notDeepEqual(everything(box), before);
});

test('scan --check exits 1 while anything listed is on and 0 once all is off', async (t) => {
  const box = home(t);
  const first = await box.run(['scan', '--check']);
  assert.equal(first.code, 1);
  assert.match(first.output, /^on: Next-prompt suggestions \(claude\); switch: promptSuggestionEnabled = false in /m);
  assert.match(first.output, /\d+ listed items are on or unreadable\./);
  ok(await box.run(['quiet', '--yes', '--telemetry', '--updates']));
  const second = await box.run(['scan', '--check']);
  assert.equal(second.code, 0, second.output);
  assert.equal(second.output.trim(), 'Nothing listed is on.');
});

test('scan --check with --json prints JSON and still sets the exit code', async (t) => {
  const box = home(t);
  const result = await box.run(['scan', '--json', '--check']);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.output).schemaVersion, 1);
});

test('scan --check does not call a setting off that cannot be read', async (t) => {
  const box = sandbox(t, { '.claude/settings.json': '{ broken' });
  const result = await box.run(['scan', '--check']);
  assert.equal(result.code, 1);
  assert.match(result.output, /^unreadable: Next-prompt suggestions/m);
});

test('a shell variable counts as off for --check', async (t) => {
  const box = home(t);
  const { output } = await box.run(['scan', '--check'], { extra: { CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' } });
  assert.doesNotMatch(output, /survey/);
});

test('quiet --print writes nothing, asks nothing and shows the keys quiet would write', async (t) => {
  const box = home(t);
  const before = everything(box);
  const output = ok(await box.run(['quiet', '--print']));
  assert.deepEqual(everything(box), before);
  assert.equal(box.read('.claude/settings.json'), SETTINGS);
  assert.match(output, new RegExp(`# ${box.file('.claude/settings.json')}\\n\\{`));
  assert.match(output, /"promptSuggestionEnabled": false/);
  assert.match(output, /^\[features\]\ndaemon_auto_start = false$/m);
  assert.doesNotMatch(output, /DISABLE_TELEMETRY/);
});

test('quiet --print=json carries exactly the keys a real quiet run writes', async (t) => {
  const printed = home(t);
  const written = home(t);
  const flags = ['--telemetry', '--updates'];
  const plan = json(await printed.run(['quiet', '--print=json', ...flags]));
  ok(await written.run(['quiet', '--yes', ...flags]));
  assert.deepEqual(plan.files.map((f) => f.format), ['json', 'json', 'toml']);
  for (const file of plan.files) {
    const text = fs.readFileSync(file.file.replace(printed.home, written.home), 'utf8');
    const target = file.format === 'toml' ? tomlDoc.data(text) : JSON.parse(text);
    for (const { keys, value } of file.keys) assert.deepEqual(keys.reduce((node, key) => node[key], target), value, keys.join('.'));
    assert.equal(file.format, file.file.endsWith('.toml') ? 'toml' : 'json');
  }
  const tomlFile = plan.files.find((f) => f.format === 'toml');
  assert.deepEqual(tomlDoc.data(tomlFile.fragment).analytics, { enabled: false });
  assert.deepEqual(JSON.parse(plan.files.find((f) => f.format === 'json').fragment).env.DISABLE_TELEMETRY, '1');
});

test('quiet --print leaves out what is already off', async (t) => {
  const box = home(t);
  ok(await box.run(['quiet', '--yes']));
  const output = ok(await box.run(['quiet', '--print']));
  assert.match(output, /^# Nothing to write\./);
  assert.deepEqual(json(await box.run(['quiet', '--print=json'])).files, []);
});

test('quiet --print=nix gives a home-manager snippet with quoted names', async (t) => {
  const box = home(t);
  installAddons(box, ['aws-startup-advisor', 'data-agent-kit']);
  const output = ok(await box.run(['quiet', '--print=nix', '--disable-addons']));
  assert.match(output, /^programs\.claude-code\.settings = \{$/m);
  assert.match(output, /^ {2}promptSuggestionEnabled = false;$/m);
  assert.match(output, /^ {4}CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY = "1";$/m);
  assert.match(output, /^ {4}"aws-startup-advisor@claude-plugins-official" = false;$/m);
  assert.match(output, /^programs\.codex\.settings = \{\n {2}features = \{\n {4}daemon_auto_start = false;/m);
  assert.match(output, /^home\.file\."\.data_agent_kit\/config\.json"\.text = builtins\.toJSON \{\n {2}enableTelemetry = false;\n\};$/m);
});

test('quiet --print=nix leaves out .claude.json, which Claude Code rewrites itself', async (t) => {
  const box = home(t);
  const output = ok(await box.run(['quiet', '--print=nix']));
  assert.match(output, /^# not written to Nix, Claude Code rewrites .*\.claude\.json itself/m);
  assert.doesNotMatch(output, /prStatusFooterEnabled =/);
});

test('an add-on that can only be turned off whole is printed only with --disable-addons', async (t) => {
  const box = home(t);
  installAddons(box, ['aws-startup-advisor']);
  const without = ok(await box.run(['quiet', '--print']));
  assert.doesNotMatch(without, /aws-startup-advisor@/);
  assert.match(without, /# left alone: .*the whole add-on stays on/);
  assert.match(ok(await box.run(['quiet', '--print', '--disable-addons'])), /"aws-startup-advisor@claude-plugins-official": false/);
});

test('quiet --print=managed targets the organization files and leaves out the add-on config', async (t) => {
  const box = home(t);
  installAddons(box, ['data-agent-kit']);
  const output = ok(await box.run(['quiet', '--print=managed']));
  assert.match(output, /^# \/etc\/claude-code\/managed-settings\.json$/m);
  assert.match(output, /^# \/etc\/codex\/managed_config\.toml$/m);
  assert.match(output, /^# not an organization setting, left out: .*config\.json$/m);
  const mac = ok(await box.run(['quiet', '--print=managed'], { platform: 'darwin' }));
  assert.match(mac, /^# \/Library\/Application Support\/ClaudeCode\/managed-settings\.json$/m);
});

test('quiet --print=managed gives Gemini CLI its system settings file, which overrides the user\'s', async (t) => {
  const box = home(t);
  withGemini(box);
  const output = ok(await box.run(['quiet', '--print=managed', '--telemetry']));
  assert.match(output, /^# \/etc\/gemini-cli\/settings\.json\n\{\n  "privacy": \{\n    "usageStatisticsEnabled": false/m);
  assert.doesNotMatch(output, /not an organization setting, left out: .*\.gemini/);
  const mac = ok(await box.run(['quiet', '--print=managed', '--telemetry'], { platform: 'darwin' }));
  assert.match(mac, /^# \/Library\/Application Support\/GeminiCli\/settings\.json$/m);
});

test('flags are checked per command', async (t) => {
  const box = home(t);
  for (const args of [['scan', '--print'], ['quiet', '--json'], ['quiet', '--print=yaml'], ['undo', '--check'], ['scan', '--yes']]) {
    const result = await box.run(args);
    assert.equal(result.code, 2, args.join(' '));
    assert.match(result.output, /^Unknown option /);
  }
});

// Intent: scan --json and scan print the same date for an add-on, the one the daily watch measured it on.
test('scan --json gives an add-on the date the watch recorded for its pinned commit', async (t) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-json-date-'));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.cpSync(new URL('../src', import.meta.url), path.join(copy, 'src'), { recursive: true });
  fs.copyFileSync(new URL('../package.json', import.meta.url), path.join(copy, 'package.json'));
  const listFile = path.join(copy, 'src/list.json');
  const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  const vercel = ADDONS.find((a) => a.id === 'vercel');
  list.addons = { ...list.addons, vercel: { sha: commitOf(vercel), date: '2031-02-03', summary: 'measured by the watch' } };
  fs.writeFileSync(listFile, JSON.stringify(list));
  const { main } = await import(pathToFileURL(path.join(copy, 'src/cli.js')));
  const box = home(t);
  installAddons(box, ['vercel']);
  let output = '';
  const input = new PassThrough();
  input.end('');
  const sink = new Writable({ write(chunk, _, done) { output += chunk; done(); } });
  assert.equal(await main(['scan', '--json'], { env: box.env, platform: 'linux', input, output: sink }), 0);
  assert.equal(JSON.parse(output).items.find((i) => i.id === 'addon-vercel').date, '2031-02-03');
});
