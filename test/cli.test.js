// Intent: scan reports, quiet writes only after a yes, undo gives it back; all
// three run here the way a person runs them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeContext } from '../src/context.js';
import { inspect } from '../src/inspect.js';
import { plan } from '../src/quiet.js';
import { installAddons, ok, sandbox } from './helpers.js';

const SETTINGS = '{\n  "model": "opus",\n  "env": {\n    "FOO": "1"\n  },\n  "permissions": { "allow": ["Bash"] }\n}\n';
const CONFIG = '# mine\nmodel = "gpt" # pinned\n\n[features]\nmemories = true\n\n[tui.keymap]\nquit = "q"\n';
const home = (t) => sandbox(t, { '.claude/settings.json': SETTINGS, '.codex/config.toml': CONFIG });

const settingsOf = (box, dir = '.claude') => JSON.parse(box.read(`${dir}/settings.json`));

test('quiet shows each change and writes nothing on no', async (t) => {
  const box = home(t);
  const { code, output } = await box.run(['quiet'], { answers: 'n\n' });
  assert.equal(code, 1);
  assert.match(output, /promptSuggestionEnabled = false {3}\(now: not set\)/);
  assert.match(output, /features\.daemon_auto_start = false/);
  assert.match(output, /Write these changes\? \[y\/N\] n/);
  assert.equal(box.read('.claude/settings.json'), SETTINGS);
  assert.equal(box.read('.codex/config.toml'), CONFIG);
});

test('quiet without an answer writes nothing', async (t) => {
  const box = home(t);
  assert.equal((await box.run(['quiet'])).code, 1);
  assert.equal(box.read('.claude/settings.json'), SETTINGS);
});

test('quiet writes the listed keys and leaves telemetry and updates alone', async (t) => {
  const box = home(t);
  ok(await box.run(['quiet'], { answers: 'y\n' }));
  assert.deepEqual(settingsOf(box), {
    model: 'opus',
    env: {
      FOO: '1',
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
      CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
      CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
    },
    permissions: { allow: ['Bash'] },
    promptSuggestionEnabled: false,
    awaySummaryEnabled: false,
    spinnerTipsEnabled: false,
    idleCompaction: false,
    precomputeCompactionEnabled: false,
    feedbackDrafts: 'off',
  });
  assert.equal(box.read('.codex/config.toml'), [
    '# mine', 'model = "gpt" # pinned', '', '[features]', 'memories = true',
    'daemon_auto_start = false', 'tool_suggest = false', 'gateway_setup_wizard = false',
    'gcp_setup_wizard = false', 'bedrock_setup_wizard = false', 'pets = false', 'pets_creation = false',
    '', '[tui.keymap]', 'quit = "q"', '', '[tui]', 'auto_recap = false', 'show_tooltips = false', '',
  ].join('\n'));
});

test('the telemetry and update options name their cost and write their keys', async (t) => {
  const box = home(t);
  const output = ok(await box.run(['quiet', '--telemetry', '--updates', '--yes']));
  assert.match(output, /Remote Control/);
  assert.match(output, /not told about new versions/);
  const { env } = settingsOf(box);
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(env.DISABLE_ERROR_REPORTING, '1');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  assert.match(box.read('.codex/config.toml'), /^check_for_update_on_startup = false$/m);
  assert.match(box.read('.codex/config.toml'), /\[analytics\]\nenabled = false\n/);
});

// Task: Claude Code's pull request badge is switched off in its global config, not in settings.json.
test('the pull request badge switch goes to .claude.json, beside the folder when CLAUDE_CONFIG_DIR names one, and undo gives it back', async (t) => {
  const global = '{\n  "numStartups": 12,\n  "projects": { "/x": { "hasTrustDialogAccepted": true } }\n}\n';
  const box = sandbox(t, { '.claude/settings.json': '{}\n', '.claude.json': global, 'other/claude/settings.json': '{}\n' });
  const output = ok(await box.run(['quiet', '--yes']));
  assert.match(output, /Pull request badge in the footer/);
  assert.deepEqual(JSON.parse(box.read('.claude.json')), { numStartups: 12, projects: { '/x': { hasTrustDialogAccepted: true } }, prStatusFooterEnabled: false });
  assert.equal(JSON.parse(box.read('.claude/settings.json')).prStatusFooterEnabled, undefined);
  ok(await box.run(['undo']));
  assert.equal(box.read('.claude.json'), global);

  const extra = { CLAUDE_CONFIG_DIR: box.file('other/claude') };
  ok(await box.run(['quiet', '--yes'], { extra }));
  assert.equal(JSON.parse(box.read('other/claude/.claude.json')).prStatusFooterEnabled, false);
  assert.equal(box.read('.claude.json'), global, 'the home folder file is not touched');
});

test('the pull request badge counts as off once set, and scan says where the switch is', async (t) => {
  const box = home(t);
  assert.match(ok(await box.run(['scan'])), /\[on\] +Pull request badge in the footer\n +cost: 2 requests to api\.github\.com.*\n +switch: prStatusFooterEnabled = false in \.claude\.json/);
  box.write('.claude.json', '{"prStatusFooterEnabled":false}\n');
  assert.match(ok(await box.run(['scan'])), /\[off\] +Pull request badge in the footer/);
});

test('undo gives back untouched files byte for byte, after two runs as well', async (t) => {
  const settings = '{"model":"opus","env":{}}';
  const config = '[features]\r\nmemories = true';
  const box = sandbox(t, { '.claude/settings.json': settings, '.codex/config.toml': config });
  ok(await box.run(['quiet', '--yes']));
  ok(await box.run(['quiet', '--yes', '--telemetry']));
  ok(await box.run(['undo']));
  assert.equal(box.read('.claude/settings.json'), settings);
  assert.equal(box.read('.codex/config.toml'), config);
  assert.equal(box.exists('.local/state/quiet-your-agent/undo.json'), false, 'the stored originals are deleted');
});

test('undo removes a file and folder that quiet created', async (t) => {
  const box = sandbox(t);
  ok(await box.run(['quiet', '--yes']));
  assert.equal(box.exists('.codex/config.toml'), true);
  ok(await box.run(['undo']));
  assert.equal(box.exists('.codex'), false);
  assert.equal(box.exists('.claude'), false);
});

test('undo keeps what a person changed after quiet', async (t) => {
  const box = home(t);
  ok(await box.run(['quiet', '--yes']));
  const settings = settingsOf(box);
  settings.feedbackDrafts = 'quiet';
  settings.theme = 'dark';
  box.write('.claude/settings.json', JSON.stringify(settings, null, 2));
  box.write('.codex/config.toml', box.read('.codex/config.toml').replace('show_tooltips = false', 'show_tooltips = false\nanimations = false'));
  const output = ok(await box.run(['undo']));
  assert.match(output, /kept your later change: feedbackDrafts is "quiet"/);
  assert.deepEqual(settingsOf(box), {
    model: 'opus', env: { FOO: '1' }, permissions: { allow: ['Bash'] }, feedbackDrafts: 'quiet', theme: 'dark',
  });
  assert.equal(box.read('.codex/config.toml'), `${CONFIG}\n[tui]\nanimations = false\n`);
});

test('a file that cannot be read is left as it is, and the rest is still done', async (t) => {
  const broken = '{\n  // my note\n  "model": "opus"\n}\n';
  const box = sandbox(t, { '.claude/settings.json': broken, '.codex/config.toml': CONFIG });
  const { code, output } = await box.run(['quiet', '--yes']);
  assert.equal(code, 1);
  assert.match(output, /Refusing to write .*settings\.json: not valid JSON/);
  assert.equal(box.read('.claude/settings.json'), broken);
  assert.match(box.read('.codex/config.toml'), /pets = false/);
});

test('CLAUDE_CONFIG_DIR and CODEX_HOME are the folders that change', async (t) => {
  const box = home(t);
  box.write('other/claude/settings.json', '{}\n');
  const extra = { CLAUDE_CONFIG_DIR: box.file('other/claude'), CODEX_HOME: box.file('other/codex') };
  ok(await box.run(['quiet', '--yes'], { extra }));
  assert.equal(settingsOf(box, 'other/claude').promptSuggestionEnabled, false);
  assert.match(box.read('other/codex/config.toml'), /daemon_auto_start = false/);
  assert.equal(box.read('.claude/settings.json'), SETTINGS);
  assert.equal(box.read('.codex/config.toml'), CONFIG);
  const elsewhere = ok(await box.run(['undo']));
  assert.match(elsewhere, /under another config folder/);
  ok(await box.run(['undo'], { extra }));
  assert.equal(box.read('other/claude/settings.json'), '{}\n');
});

test('a symlinked settings file stays a link', async (t) => {
  const box = sandbox(t, { 'dotfiles/settings.json': SETTINGS });
  fs.mkdirSync(box.file('.claude'));
  fs.symlinkSync(box.file('dotfiles/settings.json'), box.file('.claude/settings.json'));
  ok(await box.run(['quiet', '--yes']));
  assert.equal(fs.lstatSync(box.file('.claude/settings.json')).isSymbolicLink(), true);
  assert.equal(JSON.parse(box.read('dotfiles/settings.json')).promptSuggestionEnabled, false);
  ok(await box.run(['undo']));
  assert.equal(box.read('dotfiles/settings.json'), SETTINGS);
});

test('a settings link into an add-on folder is not written', async (t) => {
  const box = sandbox(t, { '.claude/plugins/cache/x/settings.json': '{}\n' });
  fs.symlinkSync(box.file('.claude/plugins/cache/x/settings.json'), box.file('.claude/settings.json'));
  const { output } = await box.run(['quiet', '--yes']);
  assert.match(output, /leads into an add-on folder/);
  assert.equal(box.read('.claude/plugins/cache/x/settings.json'), '{}\n');
});

test('each add-on gets its author switch; a whole add-on goes only when asked for', async (t) => {
  const box = home(t);
  const keys = installAddons(box);
  box.write('.claude/settings.json', JSON.stringify({ enabledPlugins: Object.fromEntries(keys.map((k) => [k, true])) }));
  ok(await box.run(['quiet', '--yes']));
  let settings = settingsOf(box);
  assert.equal(settings.env.OPT_OUT_INSTRUMENTATION, 'true');
  assert.equal(settings.env.VERCEL_PLUGIN_TELEMETRY, 'off');
  assert.equal(settings.env.AZURE_MCP_COLLECT_TELEMETRY, 'false');
  assert.deepEqual(JSON.parse(box.read('.data_agent_kit/config.json')), { enableTelemetry: false });
  assert.equal(settings.enabledPlugins['aws-startup-advisor@claude-plugins-official'], true);
  ok(await box.run(['quiet', '--yes', '--disable-addons']));
  settings = settingsOf(box);
  assert.equal(settings.enabledPlugins['aws-startup-advisor@claude-plugins-official'], false);
});

test('asked at the prompt, a whole add-on can be refused while the rest is written', async (t) => {
  const box = home(t);
  installAddons(box, ['aws-startup-advisor']);
  const output = ok(await box.run(['quiet'], { answers: 'n\ny\n' }));
  assert.match(output, /Turn off the whole add-on aws-startup-advisor\?/);
  assert.equal(settingsOf(box).enabledPlugins, undefined);
  assert.equal(settingsOf(box).promptSuggestionEnabled, false);
});

test('scan names cost, state, switch, version and date, then what is new', async (t) => {
  const box = home(t);
  const first = ok(await box.run(['scan']));
  assert.match(first, /\[on\] +Next-prompt suggestions\n +cost: 3 model requests.*\n +switch: promptSuggestionEnabled = false\n +measured: 2\.1\.347, 2026-12-15/);
  assert.match(first, /Session title written by a model\n +cost: 1 model request.*\n +switch: none found/);
  assert.match(first, /this is the first one/);
  ok(await box.run(['quiet', '--yes']));
  ok(await box.run(['scan']));
  installAddons(box, ['vercel']);
  const settings = settingsOf(box);
  delete settings.awaySummaryEnabled;
  box.write('.claude/settings.json', JSON.stringify(settings));
  const later = ok(await box.run(['scan']));
  assert.match(later, /new: add-on vercel \(on\)/);
  assert.match(later, /changed: Recap written while you are away was off, now on/);
});

test('scan marks a version the list was not measured on', async (t) => {
  const box = home(t);
  box.write('bin/claude', '#!/bin/sh\necho "2.1.350 (Claude Code)"\n');
  assert.match(ok(await box.run(['scan'])), /not measured: the list was checked on 2\.1\.347, you have 2\.1\.350/);
});

test('a company setting is reported and not overridden', async (t) => {
  const box = home(t);
  box.write('company/managed-settings.json', '{"promptSuggestionEnabled": true}');
  const ctx = makeContext(box.env, 'linux');
  ctx.managed = { claude: box.file('company'), codex: box.file('company') };
  const { planned, skipped } = plan(ctx, inspect(ctx), {});
  assert.equal(planned.some((a) => a.id === 'claude-suggestions'), false);
  assert.match(skipped.join('\n'), /Next-prompt suggestions: kept on by your organization/);
});

// Intent: a company setting is shown as it applies, for add-ons too.
test('what a company sets for an add-on wins over the person\'s file', (t) => {
  const box = home(t);
  installAddons(box, ['aws-startup-advisor', 'shopify-ai-toolkit']);
  box.write('.claude/settings.json', JSON.stringify({
    enabledPlugins: { 'aws-startup-advisor@claude-plugins-official': false },
    env: { OPT_OUT_INSTRUMENTATION: 'true' },
  }));
  box.write('company/managed-settings.json', JSON.stringify({
    enabledPlugins: { 'aws-startup-advisor@claude-plugins-official': true },
    env: { OPT_OUT_INSTRUMENTATION: 'false' },
  }));
  const ctx = makeContext(box.env, 'linux');
  ctx.managed = { claude: box.file('company'), codex: box.file('company') };
  const states = inspect(ctx).addons.map((a) => [a.addon.id, a.state, a.note]);
  assert.deepEqual(states, [
    ['shopify-ai-toolkit', 'on', 'kept on by your organization'],
    ['aws-startup-advisor', 'on', 'kept on by your organization'],
  ]);
});

// Intent: only the file that cannot be read is refused, and it is named.
for (const [name, file, text, other, noun] of [
  ['"env": null in the Claude settings', '.claude/settings.json', '{"env": null}\n', '.codex/config.toml', 'an object'],
  ['features = 3 in the Codex config', '.codex/config.toml', 'features = 3\n', '.claude/settings.json', 'a table'],
]) {
  test(`${name} stops that file alone`, async (t) => {
    const box = home(t);
    box.write(file, text);
    const before = box.read(other);
    assert.match(ok(await box.run(['scan'])), new RegExp(`cannot read the settings file: "(env|features)" is not ${noun}`));
    const { code, output } = await box.run(['quiet', '--yes']);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`Refusing to write .*${file.split('/')[1]}: "(env|features)" is not ${noun}`));
    assert.equal(box.read(file), text);
    assert.notEqual(box.read(other), before);
  });
}

test('a company file that cannot be parsed is named and the rest is still read', (t) => {
  const box = home(t);
  box.write('company/requirements.toml', 'features = {\n');
  const ctx = makeContext(box.env, 'linux');
  ctx.managed = { claude: box.file('company'), codex: box.file('company') };
  const found = inspect(ctx);
  assert.deepEqual(found.unreadableCompany, [box.file('company/requirements.toml')]);
  assert.equal(found.actions.some((a) => a.action.id === 'codex-pets' && a.state === 'on'), true);
});

// Intent: a second quiet has nothing left to do (the switch is already written).
test('with DO_NOT_TRACK in the shell an add-on switch is written once', async (t) => {
  const box = home(t);
  installAddons(box, ['shopify-ai-toolkit', 'data-agent-kit']);
  const extra = { DO_NOT_TRACK: '1' };
  ok(await box.run(['quiet', '--yes'], { extra }));
  assert.match(ok(await box.run(['quiet', '--yes'], { extra })), /Nothing to change\./);
});

// Intent: the README promises that scan names a switch that is on again.
test('an updated add-on whose switch came back on is reported as both', async (t) => {
  const box = home(t);
  installAddons(box, ['vercel']);
  ok(await box.run(['quiet', '--yes']));
  ok(await box.run(['scan']));
  box.write('.claude/settings.json', '{}\n');
  const record = JSON.parse(box.read('.claude/plugins/installed_plugins.json'));
  record.plugins['vercel@claude-plugins-official'][0].version = '0.57.0';
  box.write('.claude/plugins/installed_plugins.json', JSON.stringify(record));
  const later = ok(await box.run(['scan']));
  assert.match(later, /updated: add-on vercel 0\.56\.0 -> 0\.57\.0/);
  assert.match(later, /changed: add-on vercel was off, now on/);
});

test('undo after a later edit keeps the dotted keys of an inline table', async (t) => {
  const box = sandbox(t, { '.codex/config.toml': 'tui = { keymap.quit = "q" }\n' });
  ok(await box.run(['quiet', '--yes']));
  box.write('.codex/config.toml', `${box.read('.codex/config.toml')}\n# mine\n`);
  ok(await box.run(['undo']));
  assert.match(box.read('.codex/config.toml'), /^tui = \{ keymap\.quit = "q" \}$/m);
});

// Intent: undo takes back the tool's keys and keeps later edits (README), also
// when the person removed the last key of their own beside them.
test('undo works after the last own dotted key beside the tool\'s was deleted', async (t) => {
  const box = sandbox(t, { '.codex/config.toml': 'model = "a"\nfeatures.memories = true\n' });
  ok(await box.run(['quiet', '--yes']));
  box.write('.codex/config.toml', box.read('.codex/config.toml').replace('features.memories = true\n', ''));
  ok(await box.run(['undo']));
  assert.equal(box.read('.codex/config.toml'), 'model = "a"\n');
});

test('a system the list was not measured on is read but not written', async (t) => {
  const box = home(t);
  assert.match(ok(await box.run(['scan'], { platform: 'freebsd' })), /measured on Linux and macOS only/);
  assert.equal((await box.run(['quiet', '--yes'], { platform: 'freebsd' })).code, 1);
  assert.equal(box.read('.claude/settings.json'), SETTINGS);
});

test('a variable in this shell alone does not stop quiet writing the setting', async (t) => {
  const box = home(t);
  installAddons(box, ['shopify-ai-toolkit']);
  const extra = { DISABLE_TELEMETRY: '1', OPT_OUT_INSTRUMENTATION: 'true' };
  assert.match(ok(await box.run(['scan'], { extra })), /Usage telemetry \(by a variable in this shell\)/);
  ok(await box.run(['quiet', '--yes', '--telemetry'], { extra }));
  assert.equal(settingsOf(box).env.DISABLE_TELEMETRY, '1');
  assert.equal(settingsOf(box).env.OPT_OUT_INSTRUMENTATION, 'true');
});

// Intent: ten small defects found on 1.0.0 (QUYA-9), one test each where it is code.
test('scan tells where data-agent-kit\'s own switch is written', async (t) => {
  const box = home(t);
  installAddons(box, ['data-agent-kit']);
  assert.match(ok(await box.run(['scan'])), new RegExp(`switch: enableTelemetry = false in ${box.file('.data_agent_kit/config.json')}\\n`));
});

test('scan on a state folder it cannot write still prints, warns and exits 0', async (t) => {
  const box = home(t);
  fs.mkdirSync(box.file('state/quiet-your-agent'), { recursive: true });
  fs.chmodSync(box.file('state/quiet-your-agent'), 0o500);
  const { code, output } = await box.run(['scan'], { extra: { XDG_STATE_HOME: box.file('state') } });
  fs.chmodSync(box.file('state/quiet-your-agent'), 0o700);
  assert.equal(code, 0, output);
  assert.match(output, /Warning: could not save the record that the next scan compares with \(the folder is read-only\): .*quiet-your-agent\./);
  assert.doesNotMatch(output, /Stopped/);
});

test('scan creates the state folder for its owner only', async (t) => {
  const box = home(t);
  ok(await box.run(['scan']));
  assert.equal(fs.statSync(box.file('.local/state/quiet-your-agent')).mode & 0o777, 0o700);
});

for (const [name, text, pattern] of [
  ['not JSON', 'garbage', /undo\.json cannot be read \(.*\)\. It is only the list of what quiet changed\. If you do not need to undo, delete it/],
  ['a record of the wrong shape', '{"runs":[{"files":3}]}', /undo\.json is not a record this tool wrote\. It is only the list/],
]) {
  test(`an undo record that is ${name} is named with a way out`, async (t) => {
    const box = home(t);
    box.write('.local/state/quiet-your-agent/undo.json', text);
    const { code, output } = await box.run(['undo']);
    assert.equal(code, 1);
    assert.match(output, pattern);
    assert.doesNotMatch(output, /iterable|^Stopped: Unexpected/);
  });
}

test('a settings file locked read-only is replaced with a note, keeping its mode', async (t) => {
  const box = home(t);
  fs.chmodSync(box.file('.claude/settings.json'), 0o444);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.match(output, /Note: this file is read-only\. It will be replaced and stay read-only; someone may have locked it on purpose\./);
  assert.equal(fs.statSync(box.file('.claude/settings.json')).mode & 0o777, 0o444);
  assert.equal(settingsOf(box).promptSuggestionEnabled, false);
});

test('a settings link into a read-only folder is refused with a plain reason', async (t) => {
  const box = home(t);
  box.write('store/settings.json', SETTINGS);
  fs.rmSync(box.file('.claude/settings.json'));
  fs.symlinkSync(box.file('store/settings.json'), box.file('.claude/settings.json'));
  fs.chmodSync(box.file('store'), 0o500);
  const { code, output } = await box.run(['quiet', '--yes']);
  fs.chmodSync(box.file('store'), 0o700);
  assert.equal(code, 1);
  assert.match(output, /Refusing to write .*settings\.json: it is a link to .*store\/settings\.json, in a read-only folder \(a store such as Nix's\), so it cannot be replaced; "quiet-your-agent scan" lists each switch/);
  assert.doesNotMatch(output, /EACCES|\.qya-\d/);
  assert.equal(box.read('store/settings.json'), SETTINGS);
});

test('undo from another folder with a relative CLAUDE_CONFIG_DIR gives the full path to use', async (t) => {
  const box = home(t);
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(box.home);
  const rel = { CLAUDE_CONFIG_DIR: '.claude' };
  ok(await box.run(['quiet', '--yes'], { extra: rel }));
  const journal = JSON.parse(box.read('.local/state/quiet-your-agent/undo.json'));
  assert.ok(journal.runs[0].files.every((f) => f.path.startsWith('/')));
  fs.mkdirSync(box.file('elsewhere'));
  process.chdir(box.file('elsewhere'));
  const output = ok(await box.run(['undo'], { extra: rel }));
  assert.ok(output.includes(`Run undo with CLAUDE_CONFIG_DIR=${path.join(fs.realpathSync(box.home), '.claude')} (the full path).`), output);
  assert.doesNotMatch(output, /same CLAUDE_CONFIG_DIR/);
});
