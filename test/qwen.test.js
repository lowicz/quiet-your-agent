// Intent (task "Add Qwen Code as a fourth agent"): scan, quiet and undo cover Qwen Code as they
// cover Gemini CLI, and only the switches the trial measured on the real Qwen Code are listed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ACTIONS } from '../src/catalog.js';
import { ok, sandbox, withQwen } from './helpers.js';

const SETTINGS = '{\n  "ui": {\n    "theme": "Qwen Dark"\n  },\n  "security": { "auth": { "selectedType": "openai" } }\n}\n';
const qwen = (t, files = { '.qwen/settings.json': SETTINGS }) => {
  const box = sandbox(t, files);
  withQwen(box);
  return box;
};
const settingsOf = (box, name = '.qwen/settings.json') => JSON.parse(box.read(name));

test('the Qwen Code list holds the five measured switches, each with the measurement behind it', () => {
  const listed = ACTIONS.filter((a) => a.agent === 'qwen');
  assert.deepEqual(listed.map((a) => a.path.join('.')).sort(), [
    'experimental.emitToolUseSummaries', 'general.enableAutoUpdate', 'model.catalogRefresh',
    'privacy.usageStatisticsEnabled', 'ui.enableFollowupSuggestions',
  ]);
  for (const action of listed) assert.match(action.measured?.version ?? '', /^\d+\.\d+\.\d+$/, action.id);
});

test('scan lists Qwen Code, its switches and where it reads them', async (t) => {
  const box = qwen(t);
  const output = ok(await box.run(['scan']));
  assert.match(output, new RegExp(`Qwen Code 0\\.31\\.0 {2}- {2}${box.file('.qwen/settings.json')}`));
  assert.match(output, /\[on\] +Next-prompt suggestions written by a model\n {12}cost: 3 model requests/);
  assert.match(output, /switch: privacy\.usageStatisticsEnabled = false {2}\[only with --telemetry\]/);
  assert.match(output, /switch: general\.enableAutoUpdate = false {2}\[only with --updates\]/);
});

test('scan marks a Qwen Code version the list was not measured on', async (t) => {
  const box = qwen(t);
  withQwen(box, '0.0.1');
  assert.match(ok(await box.run(['scan'])), /not measured: the list was checked on 0\.31\.0, you have 0\.0\.1/);
});

test('quiet turns off the model-written extras and the catalog download, and leaves usage statistics and updates', async (t) => {
  const box = qwen(t);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.match(output, /Telemetry stays as it is/);
  assert.deepEqual(settingsOf(box), {
    ui: { theme: 'Qwen Dark', enableFollowupSuggestions: false },
    security: { auth: { selectedType: 'openai' } },
    model: { catalogRefresh: false },
    experimental: { emitToolUseSummaries: false },
  });
  ok(await box.run(['undo']));
  assert.equal(box.read('.qwen/settings.json'), SETTINGS);
});

test('quiet --telemetry --updates writes all five keys, and scan then shows them off', async (t) => {
  const box = qwen(t);
  ok(await box.run(['quiet', '--yes', '--telemetry', '--updates']));
  const now = settingsOf(box);
  assert.equal(now.privacy.usageStatisticsEnabled, false);
  assert.equal(now.general.enableAutoUpdate, false);
  assert.equal(now.model.catalogRefresh, false);
  assert.equal(now.ui.enableFollowupSuggestions, false);
  assert.equal(now.experimental.emitToolUseSummaries, false);
  const items = JSON.parse(ok(await box.run(['scan', '--json']))).items.filter((i) => i.agent === 'qwen');
  assert.equal(items.length, 5);
  assert.deepEqual(items.map((i) => i.state), ['off', 'off', 'off', 'off', 'off']);
});

// The trial showed that models.dev is no longer contacted once usage statistics are off.
test('the catalog download counts as off when usage statistics are off, and quiet does not write it again', async (t) => {
  const box = qwen(t, { '.qwen/settings.json': '{"privacy": {"usageStatisticsEnabled": false}}\n' });
  const scan = ok(await box.run(['scan']));
  assert.match(scan, /\[off\] +Daily download of the model catalog from models\.dev \(already off through privacy\.usageStatisticsEnabled\)/);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.match(output, /Daily download of the model catalog from models\.dev: already off through privacy\.usageStatisticsEnabled/);
  assert.equal(settingsOf(box).model, undefined);
});

test('the catalog download stays on when usage statistics are explicitly on', async (t) => {
  const box = qwen(t, { '.qwen/settings.json': '{"privacy": {"usageStatisticsEnabled": true}}\n' });
  assert.match(ok(await box.run(['scan'])), /\[on\] +Daily download of the model catalog from models\.dev\n/);
});

test('undo removes the settings file and folder that quiet created for Qwen Code', async (t) => {
  const box = qwen(t, {});
  ok(await box.run(['quiet', '--yes', '--telemetry']));
  assert.equal(settingsOf(box).privacy.usageStatisticsEnabled, false);
  ok(await box.run(['undo']));
  assert.equal(box.exists('.qwen'), false);
});

test('a settings file with comments is refused and left untouched, and the other agents are not blocked', async (t) => {
  const commented = '{\n  // my theme\n  "ui": {"theme": "Qwen Dark"}\n}\n';
  const box = qwen(t, { '.qwen/settings.json': commented, '.claude/settings.json': '{}\n' });
  const { code, output } = await box.run(['quiet', '--yes', '--telemetry']);
  assert.equal(code, 1);
  assert.match(output, /Refusing to write .*\.qwen\/settings\.json: not valid JSON/);
  assert.equal(box.read('.qwen/settings.json'), commented);
  assert.equal(settingsOf(box, '.claude/settings.json').env.DISABLE_TELEMETRY, '1');
});

test('QWEN_HOME is the settings folder itself', async (t) => {
  const box = qwen(t, { 'elsewhere/settings.json': '{}\n' });
  ok(await box.run(['quiet', '--yes', '--telemetry'], { extra: { QWEN_HOME: box.file('elsewhere') } }));
  assert.equal(settingsOf(box, 'elsewhere/settings.json').privacy.usageStatisticsEnabled, false);
  assert.equal(box.exists('.qwen'), false);
});

test('undo names QWEN_HOME when the file it must restore is not in the default folder', async (t) => {
  const box = qwen(t, { 'elsewhere/settings.json': '{}\n' });
  ok(await box.run(['quiet', '--yes', '--telemetry'], { extra: { QWEN_HOME: box.file('elsewhere') } }));
  const { output } = await box.run(['undo']);
  assert.match(output, /Run undo with CLAUDE_CONFIG_DIR=.*elsewhere \(the full path\) if it is Claude Code's file, or with QWEN_HOME=.*elsewhere if it is Qwen Code's/);
});

test('the system settings file is read as organization settings', async (t) => {
  const box = qwen(t, {
    '.qwen/settings.json': SETTINGS,
    'company/settings.json': '{\n  // set by IT\n  "privacy": { "usageStatisticsEnabled": true },\n  "general": { "enableAutoUpdate": false }\n}\n',
  });
  const extra = { QWEN_CODE_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  const scan = ok(await box.run(['scan'], { extra }));
  assert.match(scan, /\[on\] +Usage statistics sent to Alibaba Cloud \(kept on by your organization\)/);
  assert.match(scan, /\[off\] +Update check at startup and installing a new version of itself \(set by your organization\)/);
  const output = ok(await box.run(['quiet', '--yes', '--telemetry', '--updates'], { extra }));
  assert.match(output, /Usage statistics sent to Alibaba Cloud: kept on by your organization/);
  assert.equal(settingsOf(box).privacy, undefined);
  assert.equal(settingsOf(box).general, undefined);
});

test('the organization turning usage statistics off covers the catalog download too', async (t) => {
  const box = qwen(t, { 'company/settings.json': '{"privacy": {"usageStatisticsEnabled": false}}\n' });
  const extra = { QWEN_CODE_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  assert.match(ok(await box.run(['scan'], { extra })), /\[off\] +Daily download of the model catalog from models\.dev \(set by your organization, through privacy\.usageStatisticsEnabled\)/);
});

test('the system settings file is read from /etc/qwen-code on Linux and the Application Support folder on macOS', async () => {
  const { makeContext } = await import('../src/context.js');
  assert.equal(makeContext({ HOME: '/h' }, 'linux').managed.qwen, '/etc/qwen-code/settings.json');
  assert.equal(makeContext({ HOME: '/h' }, 'darwin').managed.qwen, '/Library/Application Support/QwenCode/settings.json');
  assert.equal(makeContext({ HOME: '/h', QWEN_CODE_SYSTEM_SETTINGS_PATH: '/x/s.json' }, 'linux').managed.qwen, '/x/s.json');
  assert.equal(makeContext({ HOME: '/h', QWEN_CODE_SYSTEM_SETTINGS_PATH: '/x/s.json' }, 'linux').managed.qwenDefaults, '/x/system-defaults.json');
  assert.equal(makeContext({ HOME: '/h', QWEN_CODE_SYSTEM_DEFAULTS_PATH: '/y/d.json' }, 'linux').managed.qwenDefaults, '/y/d.json');
});

test('a Qwen Code settings file that links to the system file is never written', async (t) => {
  const box = qwen(t, { 'company/settings.json': '{}\n' });
  fs.rmSync(box.file('.qwen'), { recursive: true, force: true });
  fs.mkdirSync(box.file('.qwen'));
  fs.symlinkSync(box.file('company/settings.json'), box.file('.qwen/settings.json'));
  const extra = { QWEN_CODE_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  const { code, output } = await box.run(['quiet', '--yes', '--telemetry'], { extra });
  assert.equal(code, 1);
  assert.match(output, /it leads to company settings/);
  assert.equal(box.read('company/settings.json'), '{}\n');
});

test('quiet --print=managed puts the Qwen Code keys in the system settings file', async (t) => {
  const box = qwen(t);
  const output = ok(await box.run(['quiet', '--print=managed', '--telemetry', '--updates']));
  assert.match(output, /# \/etc\/qwen-code\/settings\.json/);
  assert.match(output, /"usageStatisticsEnabled": false/);
});
