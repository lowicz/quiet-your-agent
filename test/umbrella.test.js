// Intent (QUYA-9): an item that Claude Code's own broader switch already turns off
// is shown off and left alone by quiet, but only the item the agent trial confirmed:
// usage telemetry stops uploading with CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC set
// to any non-empty value or DO_NOT_TRACK=1/true, and with neither "0" nor empty for
// DO_NOT_TRACK, nor an empty value for the first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeContext } from '../src/context.js';
import { inspect } from '../src/inspect.js';
import { plan } from '../src/quiet.js';
import { ok, sandbox } from './helpers.js';

const NE = 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC';
const DNT = 'DO_NOT_TRACK';

/** Claude Code's items as { id: [state, note] }, from a settings env and a shell. */
function read(t, { env = {}, shell = {}, company } = {}) {
  const box = sandbox(t, { '.claude/settings.json': JSON.stringify({ env }) });
  if (company) box.write('company/managed-settings.json', JSON.stringify({ env: company }));
  const ctx = makeContext({ ...box.env, ...shell }, 'linux');
  ctx.managed = { claude: box.file('company'), codex: box.file('company') };
  const found = inspect(ctx);
  const states = Object.fromEntries(found.actions.map((a) => [a.action.id, [a.state, a.note]]));
  return { box, ctx, found, states };
}

const telemetry = (r) => r.states['claude-telemetry'];

for (const [name, values] of [[NE, { off: ['1', '0', 'false', 'yes'], on: [''] }], [DNT, { off: ['1', 'true', 'TRUE'], on: ['0', 'false', ''] }]]) {
  for (const [where, put] of [['settings.json env', (v) => ({ env: { [name]: v } })], ['the shell', (v) => ({ shell: { [name]: v } })]]) {
    test(`${name}=${JSON.stringify(values.off[0])} in ${where} turns usage telemetry off`, (t) => {
      for (const value of values.off) {
        const [state, note] = telemetry(read(t, put(value)));
        assert.equal(state, 'off', `${name}=${value}`);
        assert.match(note, new RegExp(`already off through ${name}`));
      }
    });
    test(`${name} with ${values.on.map((v) => JSON.stringify(v)).join(', ')} in ${where} leaves telemetry on`, (t) => {
      for (const value of values.on) assert.deepEqual(telemetry(read(t, put(value))), ['on', undefined], `${name}=${value}`);
    });
  }
}

test('only usage telemetry is covered; the items the trial could not confirm stay on', (t) => {
  const { states } = read(t, { env: { [NE]: '1', [DNT]: '1', DISABLE_TELEMETRY: '' } });
  assert.equal(states['claude-telemetry'][0], 'off');
  for (const id of ['claude-error-reports', 'claude-survey', 'claude-feedback-drafts']) assert.deepEqual(states[id], ['on', undefined], id);
});

test('a settings env value replaces the shell\'s, in both directions', (t) => {
  assert.deepEqual(telemetry(read(t, { env: { [DNT]: '0' }, shell: { [DNT]: '1' } })), ['on', undefined]);
  assert.deepEqual(telemetry(read(t, { env: { [NE]: '' }, shell: { [NE]: '1' } })), ['on', undefined]);
  assert.equal(telemetry(read(t, { env: { [DNT]: '1' }, shell: { [DNT]: '0' } }))[0], 'off');
});

test('the item\'s own key still comes first and carries no note', (t) => {
  assert.deepEqual(telemetry(read(t, { env: { DISABLE_TELEMETRY: '1', [NE]: '1' } })), ['off', undefined]);
});

test('what an organization sets is named, and its umbrella switch wins over a kept-on value', (t) => {
  const [state, note] = telemetry(read(t, { company: { [NE]: '1', DISABLE_TELEMETRY: '' } }));
  assert.equal(state, 'off');
  assert.equal(note, `set by your organization, through ${NE}`);
  assert.deepEqual(telemetry(read(t, { env: { [NE]: '1' }, company: { [NE]: '' } })), ['on', undefined]);
});

test('quiet leaves a covered item alone and says why; a shell-only switch is still written', async (t) => {
  const covered = read(t, { env: { [NE]: '1' } });
  const decision = plan(covered.ctx, covered.found, { telemetry: true });
  assert.equal(decision.planned.some((a) => a.id === 'claude-telemetry'), false);
  assert.match(decision.skipped.join('\n'), new RegExp(`Usage telemetry: already off through ${NE}`));
  // Not written either, end to end.
  const output = ok(await covered.box.run(['quiet', '--yes', '--telemetry'], { extra: {} }));
  assert.match(output, /Left alone:/);
  assert.equal(JSON.parse(covered.box.read('.claude/settings.json')).env.DISABLE_TELEMETRY, undefined);

  const shellOnly = read(t, { shell: { [DNT]: '1' } });
  assert.equal(plan(shellOnly.ctx, shellOnly.found, { telemetry: true }).planned.some((a) => a.id === 'claude-telemetry'), true);
});
