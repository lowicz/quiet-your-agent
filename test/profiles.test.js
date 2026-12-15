// Intent: a Codex profile can set a listed switch back on, so scan reports the
// state the profile gives and quiet writes the key there too, undoably.
// What Codex does with profiles was checked on real releases: up to 0.133 the
// selected profile in config.toml wins over the root key; from 0.134 the
// selected form is refused and <name>.config.toml with --profile wins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { tomlDoc } from '../src/toml-doc.js';
import { ok, sandbox } from './helpers.js';

const pets = (output) => /\[(\w+)\]\s+Pets(?: \(.*\))?\n/.exec(output)?.[1];
const data = (b, name = '.codex/config.toml') => tomlDoc.data(b.read(name));

function box(t, config, files = {}, version = '0.133.0') {
  const b = sandbox(t, { '.claude/settings.json': '{}\n', '.codex/config.toml': config, ...files });
  fs.writeFileSync(b.file('bin/codex'), `#!/bin/sh\necho "codex-cli ${version}"\n`, { mode: 0o755 });
  return b;
}

const ROOT_ONLY = '# mine\n[features]\npets = true\n';
const PROFILE_ON = 'profile = "work"\n\n# kept\n[features]\npets = false\n\n[profiles.work]\nmodel = "gpt"\n\n[profiles.work.features]\npets = true\n';
const PROFILE_OFF = 'profile = "work"\n\n[features]\npets = true\n\n[profiles.work.features]\npets = false\n';

test('without a profile nothing about profiles is said and only the root key is written', async (t) => {
  const b = box(t, ROOT_ONLY);
  const scan = ok(await b.run(['scan']));
  assert.equal(pets(scan), 'on');
  assert.doesNotMatch(scan, /profile/i);
  ok(await b.run(['quiet', '--yes']));
  assert.equal(data(b).features.pets, false);
  assert.equal(data(b).profiles, undefined);
});

test('a profile that sets the switch back on is reported as on, and quiet writes it there too', async (t) => {
  const b = box(t, PROFILE_ON);
  const scan = ok(await b.run(['scan']));
  assert.equal(pets(scan), 'on');
  assert.match(scan, /Pets \(profile "work" sets it on\)/);
  assert.match(scan, /note: config\.toml selects profile "work"/);
  assert.match(scan, /Codex 0\.134 and later refuse a profile selected in config\.toml/);

  const quiet = ok(await b.run(['quiet', '--yes']));
  assert.match(quiet, /Pets \(profile "work"\)\n\s+profiles\.work\.features\.pets = false {3}\(now: true\)/);
  const after = b.read('.codex/config.toml');
  assert.equal(data(b).profiles.work.features.pets, false);
  assert.equal(data(b).features.pets, false);
  // Existing lines keep their place and comments stay.
  assert.ok(after.startsWith('profile = "work"\n\n# kept\n[features]\npets = false\n'));
  assert.match(after, /\[profiles\.work\]\nmodel = "gpt"\n\n\[profiles\.work\.features\]\npets = false\n/);

  ok(await b.run(['undo']));
  assert.equal(b.read('.codex/config.toml'), PROFILE_ON);
});

test('a profile that already turns the switch off is reported as off and its root key is still written', async (t) => {
  const b = box(t, PROFILE_OFF);
  const scan = ok(await b.run(['scan']));
  assert.equal(pets(scan), 'off');
  assert.match(scan, /Pets \(by profile "work"\)/);

  const quiet = ok(await b.run(['quiet', '--yes']));
  assert.doesNotMatch(quiet, /profiles\.work\.features\.pets/);
  assert.equal(data(b).features.pets, false);
  assert.equal(data(b).profiles.work.features.pets, false);
});

test('an unselected profile in config.toml is not what scan reports', async (t) => {
  const b = box(t, '[features]\npets = true\n[profiles.work.features]\npets = false\n');
  const scan = ok(await b.run(['scan']));
  assert.equal(pets(scan), 'on');
  ok(await b.run(['quiet', '--yes']));
  assert.equal(data(b).profiles.work.features.pets, false);
  assert.equal(data(b).features.pets, false);
});

test('a profile file that turns the switch on is reported and written too, and undo removes only what quiet wrote', async (t) => {
  const file = '.codex/work.config.toml';
  const fileText = '# work\nmodel = "gpt"\n\n[features]\npets = true\n';
  const b = box(t, '[features]\npets = false\n', { [file]: fileText }, '0.177.4');
  const scan = ok(await b.run(['scan']));
  assert.equal(pets(scan), 'off');
  assert.match(scan, /turned on again by work\.config\.toml when started with --profile work/);
  assert.match(scan, /work\.config\.toml overrides config\.toml for the runs that start with --profile/);

  const quiet = ok(await b.run(['quiet', '--yes']));
  assert.match(quiet, /work\.config\.toml/);
  assert.equal(data(b, file).features.pets, false);
  assert.equal(data(b, file).model, 'gpt');
  assert.ok(b.read(file).startsWith('# work\nmodel = "gpt"\n'));

  ok(await b.run(['undo']));
  assert.equal(b.read(file), fileText);
});

test('a profile file that does not set the switch is left alone', async (t) => {
  const file = '.codex/work.config.toml';
  const b = box(t, '[features]\npets = true\n', { [file]: 'model = "gpt"\n' }, '0.177.4');
  ok(await b.run(['quiet', '--yes']));
  assert.equal(b.read(file), 'model = "gpt"\n');
});

test('a selected profile on a Codex that refuses it is a warning', async (t) => {
  const b = box(t, PROFILE_ON, {}, '0.177.4');
  assert.match(ok(await b.run(['scan'])), /warning: this Codex refuses to start while config\.toml has profile = "work"\. Move its settings to work\.config\.toml and start with --profile work/);
});

test('a profile file that cannot be read is refused and left untouched', async (t) => {
  const b = box(t, '[features]\npets = true\n', { '.codex/work.config.toml': 'features = 3\n' }, '0.177.4');
  const quiet = await b.run(['quiet', '--yes']);
  assert.equal(quiet.code, 1);
  assert.match(quiet.output, /Refusing to write .*work\.config\.toml/);
  assert.equal(b.read('.codex/work.config.toml'), 'features = 3\n');
});
