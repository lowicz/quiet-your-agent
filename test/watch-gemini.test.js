// Intent (task "Add Gemini CLI as a third agent"): the daily watch follows the npm latest of
// Gemini CLI and offers only switches a person would want tried.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { latestVersion } from '../watch/measure.js';
import { title } from '../watch/report.js';
import { geminiReleaseNotes, geminiSchemaSwitches, geminiSchemaUrl } from '../watch/sources.js';

const schema = JSON.parse(fs.readFileSync(new URL('./fixtures/watch/gemini-schema.json', import.meta.url), 'utf8'));

// The fixture is the real 0.73.0 settings schema cut down to a few groups.
test('Gemini CLI schema: booleans that default to true are switches, settings under security wait for a person, administrator and disable flags are not', () => {
  const found = geminiSchemaSwitches(schema, '0.73.0');
  assert.deepEqual(found.map((c) => [c.key, c.value, c.needsPerson]), [
    ['general.enableAutoUpdate', false, true],
    ['general.enableAutoUpdateNotification', false, true],
    ['ui.showSpinner', false, false],
    ['ui.dynamicWindowTitle', false, false],
    ['privacy.usageStatisticsEnabled', false, true],
    ['tools.useRipgrep', false, false],
    ['security.folderTrust.enabled', false, true],
  ]);
  assert.equal(found[0].source, 'https://raw.githubusercontent.com/google-gemini/gemini-cli/v0.73.0/schemas/settings.schema.json');
  assert.equal(found[0].source, geminiSchemaUrl('0.73.0'));
});

test('Gemini CLI release notes: only stable releases between the two versions that speak of defaults', () => {
  const release = (tag, ...lines) => ({ tag_name: tag, body: lines.map((l) => `* ${l}`).join('\n') });
  const notes = geminiReleaseNotes([
    release('v0.74.0', 'Telemetry is on by default for everyone'),
    release('v0.73.0', 'Fixed a crash', 'Update notices are off by default now'),
    release('v0.73.0-preview.1', 'Preview: tips off by default'),
    release('v0.72.0', 'Older line that is on by default'),
  ], '0.72.0', '0.73.0');
  assert.deepEqual(notes, [{ version: '0.73.0', text: 'Update notices are off by default now' }]);
});

test('the latest Gemini CLI version is the latest tag of its npm package', (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-npm-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\necho "$@" > "${bin}/args"\necho 0.80.1\n`, { mode: 0o755 });
  const path_ = process.env.PATH;
  process.env.PATH = `${bin}:${path_}`;
  t.after(() => { process.env.PATH = path_; });
  assert.equal(latestVersion('gemini'), '0.80.1');
  assert.equal(fs.readFileSync(path.join(bin, 'args'), 'utf8').trim(), 'view @google/gemini-cli dist-tags.latest');
});

test('a Gemini CLI check is named in the commit title', () => {
  assert.equal(title({ agent: 'gemini', to: '0.74.0', verdict: 'unchanged' }), 'chore(watch): Gemini CLI 0.74.0 checked, nothing new');
});
