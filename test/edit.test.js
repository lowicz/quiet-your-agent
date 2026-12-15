// Intent: quiet keeps comments and order, writes only the keys it lists, and
// refuses a file it cannot read.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ADDONS, ACTIONS } from '../src/catalog.js';
import { onlyEdited } from '../src/files.js';
import { jsonDoc } from '../src/json-doc.js';
import { tomlDoc } from '../src/toml-doc.js';

const toml = (text, key, raw = 'false') => tomlDoc.set(text, key.split('.'), raw).text;

test('a new key joins its table and every comment stays where it was', () => {
  const before = '# mine\nmodel = "a" # pinned\n\n[features] # flags\nmemories = true\n# about servers\n\n[mcp_servers.x]\ncommand = "y"\n';
  assert.equal(
    toml(before, 'features.pets'),
    '# mine\nmodel = "a" # pinned\n\n[features] # flags\nmemories = true\npets = false\n# about servers\n\n[mcp_servers.x]\ncommand = "y"\n',
  );
});

test('a key that exists keeps its line and trailing comment', () => {
  assert.equal(toml('[features]\npets = true # why\n', 'features.pets'), '[features]\npets = false # why\n');
});

test('dotted keys and inline tables are extended in their own style', () => {
  assert.equal(toml('features.memories = true\nmodel = "a"\n', 'features.pets'), 'features.memories = true\nfeatures.pets = false\nmodel = "a"\n');
  assert.equal(toml('features = { memories = true }\n', 'features.pets'), 'features = { memories = true, pets = false }\n');
  assert.equal(toml('tui = {}\n', 'tui.auto_recap'), 'tui = { auto_recap = false }\n');
});

// Intent: quiet keeps the person's own keys, also where an inline table has no
// plain member to insert after.
test('an inline table holding only dotted keys keeps them', () => {
  assert.equal(toml('tui = { keymap.quit = "q" }\n', 'tui.auto_recap'), 'tui = { keymap.quit = "q", auto_recap = false }\n');
});

// Intent: quiet writes only the keys it lists, so a write that changes any other
// key is stopped whatever produced it.
test('an edit that loses another key is not the edit that was asked for', () => {
  const before = 'tui = { keymap.quit = "q" }\n';
  const edits = [{ path: ['tui', 'auto_recap'], value: false }];
  assert.equal(onlyEdited(tomlDoc, before, 'tui = { auto_recap = false }\n', edits), false);
  assert.equal(onlyEdited(tomlDoc, before, 'tui = { keymap.quit = "q", auto_recap = false }\n', edits), true);
  assert.equal(onlyEdited(jsonDoc, '{"a":1}', '{"b":false}', [{ path: ['b'], value: false }]), false);
});

// Intent: a person can check where each entry on the list comes from.
test('every listed switch and add-on names where it is described', () => {
  for (const entry of [...ACTIONS, ...ADDONS]) assert.match(entry.source ?? '', /^https:\/\/\S+$/, entry.id);
});

test('a top-level key goes above the first table and its comment', () => {
  assert.equal(
    toml('# file header\n\n# servers\n[mcp]\na = 1\n', 'check_for_update_on_startup'),
    '# file header\n\ncheck_for_update_on_startup = false\n\n# servers\n[mcp]\na = 1\n',
  );
});

test('line endings of the file are kept', () => {
  assert.equal(toml('[tui]\r\na = 1\r\n', 'tui.auto_recap'), '[tui]\r\na = 1\r\nauto_recap = false\r\n');
  assert.equal(jsonDoc.set('{\r\n  "a": 1\r\n}\r\n', ['b'], 'false').text, '{\r\n  "a": 1,\r\n  "b": false\r\n}\r\n');
});

test('a setting with strings that look like tables or comments is not confused', () => {
  const before = 'note = """\n[features]\n# not a comment\n"""\n';
  assert.equal(toml(before, 'features.pets'), `${before}\n[features]\npets = false\n`);
});

for (const [name, text] of [
  ['an unterminated string', 'model = "a\n'],
  ['a key defined twice', 'a = 1\na = 2\n'],
  ['a table defined twice', '[t]\n[t]\n'],
  ['a missing value', 'a =\n'],
  ['two values on a line', 'a = 1 2\n'],
  ['a broken header', '[features\n'],
]) {
  test(`TOML with ${name} is refused`, () => assert.throws(() => tomlDoc.check(text), /not valid TOML/));
}

test('a key cannot be written under something that is not a table', () => {
  assert.throws(() => toml('features = 3\n', 'features.pets'), /is not a table/);
  assert.throws(() => jsonDoc.set('{"env": "x"}', ['env', 'A'], '"1"'), /"env" is not an object/);
});

// Claude Code 2.1.346 ignores a whole settings file with a comment or a trailing comma.
for (const [name, text, why] of [
  ['a comment', '{\n // note\n}', /not valid JSON/],
  ['a trailing comma', '{"a": 1,}', /not valid JSON/],
  ['a list at the top', '[]', /does not hold a JSON object/],
  ['a key twice', '{"a": 1, "a": 2}', /appears twice/],
]) {
  test(`JSON settings with ${name} are refused`, () => assert.throws(() => jsonDoc.check(text), why));
}
