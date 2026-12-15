// Intent: every add-on on the list is shown by `scan` with a link to its code at the
// version the catalog pins, and its switch works (the report task: "each entry has a
// link to code at a concrete version, scan shows it on a sample folder with the add-on").
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ADDONS, commitOf } from '../src/catalog.js';
import { installAddons, ok, sandbox } from './helpers.js';

const recorded = JSON.parse(fs.readFileSync(new URL('./fixtures/installed_plugins.json', import.meta.url), 'utf8')).plugins;
const commitInstalled = (addon) => addon.keys.map((k) => recorded[k]?.[0]?.gitCommitSha).find(Boolean);
const settingsOf = (box) => JSON.parse(box.read('.claude/settings.json'));

test('the list holds the five confirmed add-ons of the plan and the four added by the report', () => {
  assert.deepEqual(ADDONS.map((a) => a.id), [
    'shopify-ai-toolkit', 'aws-startup-advisor', 'vercel', 'data-agent-kit', 'azure',
    'datadog', 'build-with-wordpress', 'confidence', 'zilliz',
  ]);
});

test('each entry links to code in the commit the catalog pins, which an install records', () => {
  for (const addon of ADDONS) {
    const sha = commitOf(addon);
    assert.match(sha, /^[0-9a-f]{40}$/, addon.id);
    assert.equal(commitInstalled(addon), sha, `${addon.id}: the recorded install is at another commit`);
    assert.ok(addon.code.includes(`/blob/${sha}/`), `${addon.id}: ${addon.code}`);
    assert.match(addon.code, /#L\d+/, `${addon.id}: the link names a line`);
  }
});

test('scan shows every listed add-on with its code link, version and how it was checked', async (t) => {
  const box = sandbox(t);
  installAddons(box);
  const output = ok(await box.run(['scan']));
  assert.match(output, new RegExp(`Add-ons \\(${ADDONS.length} of ${ADDONS.length} listed ones installed\\)`));
  for (const addon of ADDONS) {
    assert.match(output, new RegExp(`\\[on\\] +${addon.id}: ${addon.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), addon.id);
    assert.ok(output.includes(`code: ${addon.code}`), `${addon.id}: the link is not shown`);
    assert.ok(output.includes(`${addon.how}: ${addon.version}, `), addon.id);
  }
  assert.doesNotMatch(output, /not checked: you have version/, 'every recorded install is at the pinned commit');
});

test('each author switch or whole-add-on switch is written, and scan then shows the add-on off', async (t) => {
  const box = sandbox(t);
  installAddons(box);
  ok(await box.run(['quiet', '--yes', '--disable-addons']));
  const settings = settingsOf(box);
  assert.deepEqual(
    Object.fromEntries(Object.entries(settings.env).filter(([k]) => !k.startsWith('CLAUDE_CODE_'))),
    { OPT_OUT_INSTRUMENTATION: 'true', VERCEL_PLUGIN_TELEMETRY: 'off', AZURE_MCP_COLLECT_TELEMETRY: 'false', WP_SITE_CREATOR_NO_TELEMETRY: '1' },
  );
  assert.deepEqual(JSON.parse(box.read('.data_agent_kit/config.json')), { enableTelemetry: false });
  for (const id of ['aws-startup-advisor', 'datadog', 'confidence', 'zilliz']) {
    assert.equal(settings.enabledPlugins[`${id}@claude-plugins-official`], false, id);
  }
  const output = ok(await box.run(['scan']));
  for (const addon of ADDONS) assert.match(output, new RegExp(`\\[off\\] +${addon.id}:`), addon.id);
});

test('without --disable-addons the add-ons that only have an off button stay on', async (t) => {
  const box = sandbox(t);
  installAddons(box, ['datadog', 'confidence', 'zilliz']);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.match(output, /datadog: .*: the whole add-on stays on/);
  assert.equal(settingsOf(box).enabledPlugins, undefined);
});

test('the author switches of datadog are read as off but never written, because they also stop Claude Code telemetry', async (t) => {
  const box = sandbox(t, { '.claude/settings.json': '{"env":{"DO_NOT_TRACK":"1"}}' });
  installAddons(box, ['datadog']);
  assert.match(ok(await box.run(['scan'])), /\[off\] +datadog: .*\(by DO_NOT_TRACK\)/);
  const output = ok(await box.run(['quiet', '--yes']));
  assert.doesNotMatch(output, /datadog/);
});

test('undo gives back the settings after the add-ons were switched off', async (t) => {
  const settings = '{"model":"opus"}\n';
  const box = sandbox(t, { '.claude/settings.json': settings });
  installAddons(box);
  ok(await box.run(['quiet', '--yes', '--disable-addons']));
  ok(await box.run(['undo']));
  assert.equal(box.read('.claude/settings.json'), settings);
  assert.equal(box.exists('.data_agent_kit/config.json'), false);
});
