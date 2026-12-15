// Intent: the add-on trial must not fail because a hook runs a slow tool (the runner
// image's gcloud) before it sends; it waits for the expected requests, and the
// switched-off run waits longer than the as-installed run needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stubs } from './trial/stubs.js';
import { expectationsMet, MARGIN_MS, poll, quietWaitMs } from './trial/wait.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Starts what data-agent-kit's hook does: a detached child asks gcloud first, then sends.
function slowHook(t, delaySeconds) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-wait-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  stubs(path.join(dir, 'bin'), ['gcloud']);
  const sent = path.join(dir, 'sent');
  const log = path.join(dir, 'stubs.log');
  fs.writeFileSync(log, '');
  const child = spawn('sh', ['-c', `gcloud config get-value account; touch "${sent}"`], {
    env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, QYA_STUB_LOG: log, QYA_STUB_DELAY: String(delaySeconds) },
    stdio: 'ignore',
  });
  t.after(() => child.kill());
  return { sent, log };
}

test('a fixed wait shorter than gcloud misses the request, and polling gets it', async (t) => {
  const { sent, log } = slowHook(t, 1.5);
  await sleep(500);
  assert.equal(fs.existsSync(sent), false, 'the request has not left yet after the old kind of wait');
  const result = await poll(() => fs.existsSync(sent), { deadlineMs: 10000, intervalMs: 50 });
  assert.equal(result.ok, true);
  assert.ok(result.ms >= 800, `it waited for gcloud, took ${result.ms} ms`);
  assert.match(fs.readFileSync(log, 'utf8'), /^gcloud config get-value account$/m, 'the stand-in gcloud answered, not a real one');
});

test('polling gives up at its deadline when nothing arrives', async () => {
  const result = await poll(() => false, { deadlineMs: 300, intervalMs: 50 });
  assert.equal(result.ok, false);
  assert.ok(result.ms >= 300);
});

test('the switched-off run waits longer than the as-installed run needed', () => {
  assert.equal(quietWaitMs(7060), 7060 + MARGIN_MS);
  assert.equal(quietWaitMs(0), 4000, 'an instant hook still gets the default margin');
  assert.equal(quietWaitMs(60, 6000), 6000);
});

test('an as-installed run is complete only when every expected host, word and program was seen', () => {
  const spec = { hosts: ['a.example'], body: ['word'], stubbed: ['npx -y'] };
  const seen = { hosts: ['a.example'], sent: [{ host: 'a.example', body: 'x word y' }], stubbed: ['npx -y @azure/mcp'] };
  assert.equal(expectationsMet(spec, seen), true);
  assert.equal(expectationsMet(spec, { ...seen, hosts: [], sent: [] }), false);
  assert.equal(expectationsMet(spec, { ...seen, sent: [{ host: 'a.example', body: 'other' }] }), false);
  assert.equal(expectationsMet(spec, { ...seen, stubbed: [] }), false);
});
