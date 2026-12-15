// Intent (task "Add Gemini CLI as a third agent"): scan, quiet and undo cover Gemini CLI
// as they cover Claude Code and Codex, and a settings file with comments is refused untouched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ACTIONS } from '../src/catalog.js';
import { withoutComments } from '../src/json-doc.js';
import { ok, sandbox, withGemini } from './helpers.js';

const SETTINGS = '{\n  "theme": "Dracula",\n  "general": {\n    "vimMode": true\n  },\n  "security": { "auth": { "selectedType": "gemini-api-key" } }\n}\n';
const gemini = (t, files = { '.gemini/settings.json': SETTINGS }) => {
  const box = sandbox(t, files);
  withGemini(box);
  return box;
};
const settingsOf = (box, name = '.gemini/settings.json') => JSON.parse(box.read(name));

test('every Gemini CLI switch in the list carries the measurement that put it there', () => {
  const listed = ACTIONS.filter((a) => a.agent === 'gemini');
  assert.ok(listed.length > 0);
  for (const action of listed) assert.match(action.measured?.version ?? '', /^\d+\.\d+\.\d+$/, action.id);
  assert.equal(listed.some((a) => a.path.join('.') === 'model.disableLoopDetection'), false, 'it showed no effect in the trial');
});

test('scan lists Gemini CLI, its switches and where it reads them', async (t) => {
  const box = gemini(t);
  const output = ok(await box.run(['scan']));
  assert.match(output, new RegExp(`Gemini CLI 0\\.73\\.0 {2}- {2}${box.file('.gemini/settings.json')}`));
  assert.match(output, /\[on\] +Usage statistics sent to Google\n {12}cost: an upload of about 4 KB to play\.googleapis\.com/);
  assert.match(output, /switch: privacy\.usageStatisticsEnabled = false {2}\[only with --telemetry\]/);
  assert.match(output, /switch: general\.enableAutoUpdate = false {2}\[only with --updates\]/);
  assert.doesNotMatch(output, /the list was checked on 0/);
});

test('scan marks a Gemini CLI version the list was not measured on', async (t) => {
  const box = gemini(t);
  withGemini(box, '0.74.1');
  assert.match(ok(await box.run(['scan'])), /not measured: the list was checked on 0\.73\.0, you have 0\.74\.1/);
});

test('quiet alone leaves Gemini CLI as it is, because all its measured switches are opt-in', async (t) => {
  const box = gemini(t);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.doesNotMatch(output, /gemini/);
  assert.equal(box.read('.gemini/settings.json'), SETTINGS);
});

test('quiet --telemetry --updates writes the three keys and keeps the rest, undo gives the bytes back', async (t) => {
  const box = gemini(t);
  ok(await box.run(['quiet', '--yes', '--telemetry', '--updates']));
  assert.deepEqual(settingsOf(box), {
    theme: 'Dracula',
    general: { vimMode: true, enableAutoUpdateNotification: false, enableAutoUpdate: false },
    security: { auth: { selectedType: 'gemini-api-key' } },
    privacy: { usageStatisticsEnabled: false },
  });
  assert.match(ok(await box.run(['scan'])), /\[off\] +Usage statistics sent to Google/);
  ok(await box.run(['undo']));
  assert.equal(box.read('.gemini/settings.json'), SETTINGS);
});

test('undo removes the settings file and folder that quiet created for Gemini CLI', async (t) => {
  const box = gemini(t, {});
  ok(await box.run(['quiet', '--yes', '--telemetry']));
  assert.deepEqual(settingsOf(box), { privacy: { usageStatisticsEnabled: false } });
  ok(await box.run(['undo']));
  assert.equal(box.exists('.gemini'), false);
});

test('undo keeps what a person changed in the Gemini CLI file after quiet', async (t) => {
  const box = gemini(t);
  ok(await box.run(['quiet', '--yes', '--telemetry']));
  const now = settingsOf(box);
  now.privacy.usageStatisticsEnabled = true;
  now.theme = 'Ayu';
  box.write('.gemini/settings.json', JSON.stringify(now));
  assert.match(ok(await box.run(['undo'])), /kept your later change: privacy\.usageStatisticsEnabled is true/);
  assert.deepEqual(settingsOf(box), { theme: 'Ayu', general: { vimMode: true }, security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: true } });
});

test('a settings file with comments is refused and left untouched, as the other agents are not blocked', async (t) => {
  const commented = '{\n  // my theme\n  "theme": "Dracula" /* keep */\n}\n';
  const box = gemini(t, { '.gemini/settings.json': commented, '.claude/settings.json': '{}\n' });
  assert.match(ok(await box.run(['scan'])), /cannot read the settings file: not valid JSON \(.*; it has comments/);
  const { code, output } = await box.run(['quiet', '--yes', '--telemetry', '--updates']);
  assert.equal(code, 1);
  assert.match(output, /Refusing to write .*\.gemini\/settings\.json: not valid JSON/);
  assert.equal(box.read('.gemini/settings.json'), commented);
  assert.equal(settingsOf(box, '.claude/settings.json').env.DISABLE_TELEMETRY, '1');
});

test('GEMINI_CLI_HOME replaces the home folder under which .gemini sits', async (t) => {
  const box = gemini(t, { 'elsewhere/.gemini/settings.json': '{}\n' });
  const extra = { GEMINI_CLI_HOME: box.file('elsewhere') };
  ok(await box.run(['quiet', '--yes', '--telemetry'], { extra }));
  assert.deepEqual(settingsOf(box, 'elsewhere/.gemini/settings.json'), { privacy: { usageStatisticsEnabled: false } });
  assert.equal(box.exists('.gemini'), false);
});

// Gemini CLI strips comments before it reads the system file, so a commented one still counts.
test('the system settings file is read as organization settings, comments included', async (t) => {
  const box = gemini(t, {
    '.gemini/settings.json': SETTINGS,
    'company/settings.json': '{\n  // set by IT\n  "privacy": { "usageStatisticsEnabled": true },\n  "general": { "enableAutoUpdate": false, "url": "http://x/*y" }\n}\n',
  });
  const extra = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  const scan = ok(await box.run(['scan'], { extra }));
  assert.match(scan, /\[on\] +Usage statistics sent to Google \(kept on by your organization\)/);
  assert.match(scan, /\[off\] +Installs a new version of itself \(set by your organization\)/);
  const output = ok(await box.run(['quiet', '--yes', '--telemetry', '--updates'], { extra }));
  assert.match(output, /Usage statistics sent to Google: kept on by your organization/);
  assert.deepEqual(settingsOf(box).general, { vimMode: true, enableAutoUpdateNotification: false });
  assert.equal(settingsOf(box).privacy, undefined);
});

test('the system settings file is read from /etc/gemini-cli on Linux and the Application Support folder on macOS', async (t) => {
  const { makeContext } = await import('../src/context.js');
  assert.equal(makeContext({ HOME: '/h' }, 'linux').managed.gemini, '/etc/gemini-cli/settings.json');
  assert.equal(makeContext({ HOME: '/h' }, 'darwin').managed.gemini, '/Library/Application Support/GeminiCli/settings.json');
  assert.equal(makeContext({ HOME: '/h', GEMINI_CLI_SYSTEM_SETTINGS_PATH: '/x/s.json' }, 'linux').managed.gemini, '/x/s.json');
});

test('a Gemini CLI settings file that links to the system file is never written', async (t) => {
  const box = gemini(t, { 'company/settings.json': '{}\n' });
  fs.rmSync(box.file('.gemini'), { recursive: true, force: true });
  fs.mkdirSync(box.file('.gemini'));
  fs.symlinkSync(box.file('company/settings.json'), box.file('.gemini/settings.json'));
  const extra = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  const { code, output } = await box.run(['quiet', '--yes', '--telemetry'], { extra });
  assert.equal(code, 1);
  assert.match(output, /it leads to company settings/);
  assert.equal(box.read('company/settings.json'), '{}\n');
});

test('comments are taken out the way Gemini CLI does, and text inside strings stays', () => {
  assert.deepEqual(JSON.parse(withoutComments('{\n// a\n"u": "http://x", /* b */ "v": "a\\"//c" // d\n}')), { u: 'http://x', v: 'a"//c' });
});

// Gemini CLI 0.73.0 still honours the older keys as the opposite of the new ones.
test('the older update keys in the system file count as organization settings', async (t) => {
  const box = gemini(t, { '.gemini/settings.json': SETTINGS, 'company/settings.json': '{"general": {"disableAutoUpdate": true, "disableUpdateNag": false}}\n' });
  const extra = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: box.file('company/settings.json') };
  const scan = ok(await box.run(['scan'], { extra }));
  assert.match(scan, /\[off\] +Installs a new version of itself \(set by your organization\)/);
  assert.match(scan, /\[on\] +Update check at startup and the notice about a new version \(kept on by your organization\)/);
});

test('a link to the system defaults file is never written', async (t) => {
  const box = gemini(t, { 'company/system-defaults.json': '{}\n' });
  fs.rmSync(box.file('.gemini'), { recursive: true, force: true });
  fs.mkdirSync(box.file('.gemini'));
  fs.symlinkSync(box.file('company/system-defaults.json'), box.file('.gemini/settings.json'));
  const extra = { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: box.file('company/system-defaults.json') };
  const { output } = await box.run(['quiet', '--yes', '--telemetry'], { extra });
  assert.match(output, /it leads to company settings/);
  assert.equal(box.read('company/system-defaults.json'), '{}\n');
});

// On macOS a temporary folder is reached through /var, which is a link to /private/var.
test('a company location given through a link is still recognised', async (t) => {
  const box = gemini(t, { 'company/settings.json': '{}\n' });
  fs.symlinkSync(box.file('company'), box.file('via'));
  fs.rmSync(box.file('.gemini'), { recursive: true, force: true });
  fs.mkdirSync(box.file('.gemini'));
  fs.symlinkSync(box.file('company/settings.json'), box.file('.gemini/settings.json'));
  const extra = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: box.file('via/settings.json') };
  const { output } = await box.run(['quiet', '--yes', '--telemetry'], { extra });
  assert.match(output, /it leads to company settings/);
  assert.equal(box.read('company/settings.json'), '{}\n');
});

test('the system defaults file is looked for beside a moved system settings file', async () => {
  const { makeContext } = await import('../src/context.js');
  assert.equal(makeContext({ HOME: '/h', GEMINI_CLI_SYSTEM_SETTINGS_PATH: '/x/s.json' }, 'linux').managed.geminiDefaults, '/x/system-defaults.json');
  assert.equal(makeContext({ HOME: '/h' }, 'darwin').managed.geminiDefaults, '/Library/Application Support/GeminiCli/system-defaults.json');
  assert.equal(makeContext({ HOME: '/h', GEMINI_CLI_SYSTEM_DEFAULTS_PATH: '/y/d.json' }, 'linux').managed.geminiDefaults, '/y/d.json');
});
