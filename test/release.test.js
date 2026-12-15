// Intent: the release job numbers releases by itself, after a change to the list
// merges, and never asks for a version that is already taken.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextVersion } from '../release/next-version.js';

test('the first release is the version package.json names', () => {
  assert.equal(nextVersion('1.0.0', []), '1.0.0');
});

test('each release after it is one patch above the highest taken, whatever the order', () => {
  assert.equal(nextVersion('1.0.0', ['1.0.0']), '1.0.1');
  assert.equal(nextVersion('1.0.0', ['v1.0.3', '1.0.10', 'v1.0.2']), '1.0.11');
});

test('a version taken only on npm or only as a tag still counts', () => {
  assert.equal(nextVersion('1.0.0', ['1.0.0', 'v1.0.0', 'v1.0.1']), '1.0.2');
});

test('another line does not count, so raising the minor starts at its own base', () => {
  assert.equal(nextVersion('1.1.0', ['1.0.7', 'v1.0.8']), '1.1.0');
  assert.equal(nextVersion('1.0.0', ['1.1.4', '2.0.0']), '1.0.0');
});

test('a pre-release or stray tag is ignored', () => {
  assert.equal(nextVersion('1.0.0', ['1.0.0-rc.1', 'v1.0.0', 'latest']), '1.0.1');
});
