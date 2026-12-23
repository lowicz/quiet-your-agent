import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { main } from '../src/cli.js';

/**
 * A home folder of its own with stand-ins for both agents. They only answer
 * --version, with the line the measured releases print.
 */
export function sandbox(t, files = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const [name, line] of [['claude', '2.1.347 (Claude Code)'], ['codex', 'codex-cli 0.177.4']]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${line}"\n`, { mode: 0o755 });
  }
  const env = { HOME: home, PATH: bin };
  const file = (name) => path.join(home, name);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
  };
  const read = (name) => fs.readFileSync(file(name), 'utf8');
  for (const [name, text] of Object.entries(files)) write(name, text);

  const run = async (args, { answers = '', platform = 'linux', extra = {} } = {}) => {
    let output = '';
    const input = new PassThrough();
    input.end(answers);
    const sink = new Writable({ write(chunk, _, done) { output += chunk; done(); } });
    const code = await main(args, { env: { ...env, ...extra }, platform, input, output: sink });
    return { code, output };
  };
  return { home, env, file, write, read, run, exists: (name) => fs.existsSync(file(name)) };
}

/** A stand-in Gemini CLI, which answers --version the way the measured release does. */
export function withGemini(box, version = '0.73.0') {
  fs.writeFileSync(box.file('bin/gemini'), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
}

/** A stand-in Qwen Code, which answers --version the way the measured release does. */
export function withQwen(box, version = '0.31.0') {
  fs.writeFileSync(box.file('bin/qwen'), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
}

/** Installs the five add-ons the way Claude Code recorded a real install of them. */
export function installAddons(box, names) {
  const record = JSON.parse(fs.readFileSync(new URL('./fixtures/installed_plugins.json', import.meta.url), 'utf8')
    .replaceAll('@CLAUDE_DIR@', box.file('.claude')));
  if (names) {
    record.plugins = Object.fromEntries(Object.entries(record.plugins).filter(([key]) => names.includes(key.split('@')[0])));
  }
  box.write('.claude/plugins/installed_plugins.json', JSON.stringify(record, null, 2));
  return Object.keys(record.plugins);
}

export function ok(result) {
  assert.equal(result.code, 0, result.output);
  return result.output;
}
