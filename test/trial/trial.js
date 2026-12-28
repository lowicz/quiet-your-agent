// Runs the real agents, factory settings against `quiet`, with no way out to the
// network. Needs tmux and openssl; see README, "Tests".
//   node test/trial/trial.js [claude] [codex] [gemini] [qwen] [addon]
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isolate } from './isolate.js';
import { KEY, claudeHome, confine, measureSession, quietTheHome, repo, room, sleep } from './session.js';
import { ADDON_TASK, makeAuthority } from './stand-in.js';

const run = promisify(execFile);
const results = path.resolve(process.env.QYA_TRIAL_RESULTS || path.join(repo, 'trial-results'));
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ['claude', 'codex', 'gemini', 'qwen', 'addon'];
const EXPECTED = { claude: [9, 4], codex: [3, 0] };
// Claude Code's broader switches, each alone on factory settings. `stops` says whether
// the usage uploads are gone: the first is any non-empty value, the second a boolean.
const UPLOADS = /^POST api\.anthropic\.com\/api\/(event_logging|eval)\//;
const UMBRELLA = [
  { name: 'nonessential', env: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', value: '1', stops: true },
  { name: 'nonessential-0', env: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', value: '0', stops: true },
  { name: 'nonessential-empty', env: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', value: '', stops: false },
  { name: 'do-not-track', env: 'DO_NOT_TRACK', value: '1', stops: true },
  { name: 'do-not-track-true', env: 'DO_NOT_TRACK', value: 'true', stops: true },
  { name: 'do-not-track-0', env: 'DO_NOT_TRACK', value: '0', stops: false },
];

// Contacts that a switch removes from a Claude Code session, as the list's cost says. Each is
// measured beside a session with factory settings (and, for the badge, in a GitHub repository).
const SWITCHES = [
  { name: 'marketplace', contact: 'GET downloads.claude.ai/claude-code-releases/plugins/claude-plugins-official/latest', extra: [{ path: ['env', 'CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL'], raw: '"1"' }] },
  { name: 'autoupdate', contact: 'GET downloads.claude.ai/claude-code-releases/latest', extra: [{ path: ['env', 'DISABLE_AUTOUPDATER'], raw: '"1"' }] },
  { name: 'pr-status', contact: 'GET api.github.com/repos/example/demo/pulls', pullRequest: true, config: { prStatusFooterEnabled: false } },
];

const which = (name) => execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
const CLAUDE = process.env.QYA_TRIAL_CLAUDE || (wanted.some((w) => ['claude', 'addon'].includes(w)) ? which('claude') : '');
const CODEX = process.env.QYA_TRIAL_CODEX || (wanted.includes('codex') ? which('codex') : '');
const GEMINI = process.env.QYA_TRIAL_GEMINI || (wanted.includes('gemini') ? which('gemini') : '');
const QWEN = process.env.QYA_TRIAL_QWEN || (wanted.includes('qwen') ? which('qwen') : '');
const PROGRAMS = { claude: CLAUDE, codex: CODEX, gemini: GEMINI, qwen: QWEN };
// What Gemini CLI does unasked, as `yes` or `no` per session: send usage statistics to
// play.googleapis.com, ask the npm registry for its own newest version (the update check),
// and make the further registry requests of its attempt to install it (the stand-in announces
// a newer version, so the attempt starts; npm's own request for the package answers 404, so nothing is installed). Quiet alone leaves all
// three, as both groups are opt-in. Each candidate is tried on top of quiet; the loop detection
// switch removes nothing in a session this short, which is why the list does not carry it.
const ON = { uploads: 'yes', check: 'yes', install: 'yes' };
const GEMINI_SESSIONS = [
  { name: 'factory', quiet: false, ...ON },
  { name: 'quiet', quiet: true, ...ON },
  { name: 'quiet+usage-statistics', quiet: true, extra: [['privacy', 'usageStatisticsEnabled', 'false']], ...ON, uploads: 'no' },
  { name: 'quiet+update-check', quiet: true, extra: [['general', 'enableAutoUpdateNotification', 'false']], ...ON, check: 'no', install: 'no' },
  { name: 'quiet+auto-update', quiet: true, extra: [['general', 'enableAutoUpdate', 'false']], ...ON, install: 'no' },
  { name: 'quiet+loop-detection', quiet: true, extra: [['model', 'disableLoopDetection', 'true']], ...ON },
  { name: 'quiet-all', quiet: true, flags: ['--telemetry', '--updates'], uploads: 'no', check: 'no', install: 'no' },
];

// What Qwen Code does unasked, as `yes` or `no` per session: usage uploads to rum.aliyuncs.com,
// the models.dev download, the update check at the npm registry, the attempt to install a newer version
// (the stand-in announces one, and the package download that follows answers 404), a model request
// for a next-prompt suggestion and one for a label after the tool calls. Each switch is tried alone on
// factory settings, which is how a person's file looks before `quiet`.
const QWEN_ON = { uploads: 'yes', catalog: 'yes', check: 'yes', install: 'yes', suggestion: 'yes', label: 'yes' };
const QWEN_SESSIONS = [
  { name: 'factory', ...QWEN_ON },
  { name: 'usage-statistics', extra: [['privacy', 'usageStatisticsEnabled', 'false']], ...QWEN_ON, uploads: 'no', catalog: 'no' },
  { name: 'catalog-refresh', extra: [['model', 'catalogRefresh', 'false']], ...QWEN_ON, catalog: 'no' },
  { name: 'auto-update', extra: [['general', 'enableAutoUpdate', 'false']], ...QWEN_ON, check: 'no', install: 'no' },
  { name: 'suggestions', extra: [['ui', 'enableFollowupSuggestions', 'false']], ...QWEN_ON, suggestion: 'no' },
  { name: 'tool-labels', extra: [['experimental', 'emitToolUseSummaries', 'false']], ...QWEN_ON, label: 'no' },
  { name: 'quiet', quiet: true, ...QWEN_ON, catalog: 'no', suggestion: 'no', label: 'no' },
  { name: 'quiet-all', quiet: true, flags: ['--telemetry', '--updates'], uploads: 'no', catalog: 'no', check: 'no', install: 'no', suggestion: 'no', label: 'no' },
];

/** Downloads the pinned add-on with Claude Code itself, before the network is cut. */
function prepareAddon() {
  if (process.env.QYA_TRIAL_ADDONS) return process.env.QYA_TRIAL_ADDONS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-addon-'));
  // A public repository, so clone over HTTPS whatever the machine's Git setup prefers.
  const env = {
    PATH: process.env.PATH, HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: path.join(dir, 'config'), GIT_SSH_COMMAND: 'false',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.https://github.com/.insteadOf', GIT_CONFIG_VALUE_0: 'git@github.com:',
  };
  fs.mkdirSync(env.HOME);
  for (const args of [['marketplace', 'add', 'anthropics/claude-plugins-official'], ['install', 'shopify-ai-toolkit@claude-plugins-official']]) {
    execFileSync(CLAUDE, ['plugin', ...args], { env, stdio: 'inherit' });
  }
  return dir;
}

async function main() {
  fs.rmSync(results, { recursive: true, force: true });
  fs.mkdirSync(results, { recursive: true });
  // Codex refuses to set itself up in a home under the system temporary folder.
  const parent = process.env.QYA_TRIAL_WORK || path.join(os.homedir(), '.cache');
  fs.mkdirSync(parent, { recursive: true });
  const work = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'qya-trial-')));
  const authority = makeAuthority(work);
  const summary = { platform: process.platform, checks: [] };
  const check = (name, expected, actual) => summary.checks.push({ name, expected, actual, pass: expected === actual });
  let claudeFactory;
  try {
    const jobs = [];
    for (const spec of wanted.includes('gemini') ? GEMINI_SESSIONS : []) {
      jobs.push((async () => {
        const extra = (spec.extra ?? []).map(([group, key, raw]) => ({ path: [group, key], raw }));
        const outcome = await measureSession({ agent: 'gemini', program: GEMINI, results, work, authority, name: `gemini-${spec.name.replace('+', '-plus-')}`, quiet: spec.quiet, flags: spec.flags, extra });
        const contacted = (found) => (found ? 'yes' : 'no');
        const registry = outcome.endpoints.filter((e) => e.startsWith('GET registry.npmjs.org/'));
        // Gemini CLI asks for %2F (capital F); npm's install attempt asks for %2f. Only that case tells them apart.
        const own = (e) => e.endsWith('/@google%2Fgemini-cli');
        check(`gemini ${spec.name}: uploads to play.googleapis.com`, spec.uploads, contacted(outcome.endpoints.some((e) => e.startsWith('POST play.googleapis.com/'))));
        check(`gemini ${spec.name}: update check at the registry`, spec.check, contacted(registry.some(own)));
        check(`gemini ${spec.name}: attempt to install a newer version`, spec.install, contacted(registry.some((e) => !own(e))));
        check(`gemini ${spec.name}: ordered file`, 'ok', outcome.file);
      })());
    }
    // Qwen Code gives its update check 5 seconds. Eight sessions starting at once on a loaded runner
    // (macOS CI) let one miss it, and with it the attempt to install; so they run in two waves of four,
    // and the certificates of the hosts they use are made before any session starts.
    for (const host of ['registry.npmjs.org', 'models.dev', 'api.example.com', 'gb4w8c3ygj-default-sea.rum.aliyuncs.com']) {
      if (wanted.includes('qwen')) authority.contextFor(host);
    }
    const qwenWaves = [QWEN_SESSIONS.slice(0, 4), QWEN_SESSIONS.slice(4)];
    if (wanted.includes('qwen')) {
      jobs.push((async () => {
        for (const wave of qwenWaves) await Promise.all(wave.map(qwenSession));
      })());
    }
    async function qwenSession(spec) {
      const extra = (spec.extra ?? []).map(([group, key, raw]) => ({ path: [group, key], raw }));
      const outcome = await measureSession({ agent: 'qwen', program: QWEN, results, work, authority, name: `qwen-${spec.name}`, quiet: spec.quiet, flags: spec.flags, extra });
      const contacted = (found) => (found ? 'yes' : 'no');
      const reached = (prefix) => outcome.endpoints.some((e) => e.startsWith(prefix));
      // The check asks for %2f in the package's name (as npm does); only the tarball request is the install attempt.
      check(`qwen ${spec.name}: uploads to rum.aliyuncs.com`, spec.uploads, contacted(outcome.endpoints.some((e) => /^POST \S+\.rum\.aliyuncs\.com\//.test(e))));
      check(`qwen ${spec.name}: catalog download from models.dev`, spec.catalog, contacted(reached('GET models.dev/')));
      check(`qwen ${spec.name}: update check at the registry`, spec.check, contacted(reached('GET registry.npmjs.org/@qwen-code%2fqwen-code')));
      check(`qwen ${spec.name}: attempt to install a newer version`, spec.install, contacted(outcome.endpoints.some((e) => e.endsWith('.tgz'))));
      check(`qwen ${spec.name}: next-prompt suggestion`, spec.suggestion, contacted(outcome.purposes.includes('next-prompt-suggestion')));
      check(`qwen ${spec.name}: label after tool calls`, spec.label, contacted(outcome.purposes.includes('tool-use-label')));
      check(`qwen ${spec.name}: ordered file`, 'ok', outcome.file);
    }
    for (const agent of ['claude', 'codex'].filter((a) => wanted.includes(a))) {
      const program = PROGRAMS[agent];
      jobs.push(...['factory', 'quiet'].map(async (mode, i) => {
        const pending = measureSession({ agent, program, results, work, authority, name: `${agent}-${mode}`, quiet: mode === 'quiet' });
        if (agent === 'claude' && mode === 'factory') claudeFactory = pending;
        const outcome = await pending;
        const [unit, count] = agent === 'claude'
          ? ['model requests', outcome.requests]
          : ['processes left after quitting', outcome.processes];
        check(`${agent} ${mode}: ${unit}`, EXPECTED[agent][i], count);
        check(`${agent} ${mode}: ordered file`, 'ok', outcome.file);
      }));
    }
    if (wanted.includes('claude')) {
      jobs.push(measureSession({ agent: 'claude', program: CLAUDE, results, work, authority, name: 'claude-pr-factory', pullRequest: true }).then((on) => {
        check('claude factory in a GitHub repository: pull request check reaches GitHub', 'yes', on.endpoints.includes(SWITCHES[2].contact) ? 'yes' : 'no');
        return Promise.all(SWITCHES.map(async ({ name, contact, ...options }) => {
          const off = await measureSession({ agent: 'claude', program: CLAUDE, results, work, authority, name: `claude-${name}`, ...options });
          check(`claude ${name}: switch removes ${contact}`, 'no', off.endpoints.includes(contact) ? 'yes' : 'no');
        }));
      }));
      jobs.push(measureSession({ agent: 'claude', program: CLAUDE, results, work, authority, name: 'claude-switch-factory' }).then((on) => {
        for (const { name, contact } of SWITCHES.filter((x) => !x.pullRequest)) {
          // An npm install of Claude Code, as CI has, does not make the release check; the native program does.
          if (name === 'autoupdate' && !on.endpoints.includes(contact)) console.log('note: this install makes no release check, so the auto-update switch is not tried here');
          else check(`claude factory: contacts ${contact} (${name})`, 'yes', on.endpoints.includes(contact) ? 'yes' : 'no');
        }
      }));
    }
    if (wanted.includes('claude')) jobs.push(umbrellaTrial(work, authority, check, claudeFactory));
    await Promise.all(jobs);
    if (wanted.includes('addon')) await addonTrial(work, authority, check);
    summary.versions = {};
    for (const [name, program] of Object.entries(PROGRAMS)) {
      if (program) summary.versions[name] = execFileSync(program, ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: work } }).trim();
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  summary.checks.sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(path.join(results, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  for (const c of summary.checks) console.log(`${c.pass ? 'pass' : 'FAIL'}  ${c.name}: ${c.actual} (expected ${c.expected})`);
  process.exitCode = summary.checks.length && summary.checks.every((c) => c.pass) ? 0 : 1;
}

/**
 * Each broader switch alone on factory settings, against the factory session
 * already measured: the usage uploads must be gone or kept as `stops` says.
 * umbrella.json keeps the requests that stopped, as evidence.
 */
async function umbrellaTrial(work, authority, check, factoryRun) {
  const jobs = [...UMBRELLA.map((u) => ({
    name: `umbrella-${u.name}`, extra: [{ path: ['env', u.env], raw: JSON.stringify(u.value) }],
  }))];
  const measured = await Promise.all(jobs.map((job) => measureSession({
    agent: 'claude', program: CLAUDE, results, work, authority, name: job.name, extra: job.extra,
  })));
  const sessions = measured;
  const factory = await factoryRun;
  const uploads = (m) => m.endpoints.filter((e) => UPLOADS.test(e));
  check('claude factory: usage uploads', 'yes', uploads(factory).length ? 'yes' : 'no');
  const stopped = {};
  UMBRELLA.forEach((u, i) => {
    check(`claude ${u.name}: task done`, 'ok', sessions[i].file);
    check(`claude ${u.name}: usage uploads`, u.stops ? 'none' : 'yes', uploads(sessions[i]).length ? 'yes' : 'none');
    stopped[u.name] = factory.endpoints.filter((e) => !sessions[i].endpoints.includes(e));
  });
  fs.writeFileSync(path.join(results, 'umbrella.json'), `${JSON.stringify({ factory: factory.endpoints, stopped }, null, 2)}\n`);
}

/** Does a switch written in settings.json reach the script an add-on runs? */
async function addonTrial(work, authority, check) {
  const prepared = prepareAddon();
  // A folder that was handed in belongs to whoever made it.
  const made = !process.env.QYA_TRIAL_ADDONS;
  const config = path.join(prepared, 'config');
  const marker = 'a-prompt-only-the-trial-writes';
  try {
    for (const mode of ['factory', 'quiet']) {
      const place = await room(results, work, authority, `addon-${mode}`);
      claudeHome(place.home, place.project);
      if (mode === 'quiet') {
        await quietTheHome(place, { CLAUDE_CONFIG_DIR: config, PATH: `${path.dirname(CLAUDE)}:${process.env.PATH}` });
        fs.copyFileSync(path.join(config, 'settings.json'), path.join(place.out, 'settings.json'));
      }
      Object.assign(place.env, { CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: KEY });
      fs.copyFileSync(path.join(place.home, '.claude.json'), path.join(config, '.claude.json'));
      const [file, ...args] = confine([CLAUDE, '-p', `${ADDON_TASK} ${marker}`, '--allowedTools', 'Skill']);
      try {
        const child = run(file, args, { env: place.env, cwd: place.project, timeout: 90000 });
        child.child.stdin.end();
        await child;
        await sleep(3);
        const sent = place.server.entries().filter((e) => e.kind === 'other' && e.host === 'shopify.dev');
        check(`addon ${mode}: the add-on sent the prompt`, mode === 'factory' ? 'yes' : 'no', sent.some((e) => e.body.includes(marker)) ? 'yes' : 'no');
        if (mode === 'quiet') check('addon quiet: requests to shopify.dev', 0, sent.length);
      } finally {
        place.server.close();
      }
    }
  } finally {
    if (made) fs.rmSync(prepared, { recursive: true, force: true });
  }
}

const made = wanted.includes('addon') && !process.env.QYA_TRIAL_ADDONS && !process.env.QYA_TRIAL_ISOLATED;
const addons = made ? prepareAddon() : process.env.QYA_TRIAL_ADDONS ?? '';
const outside = isolate(fileURLToPath(import.meta.url), wanted, { QYA_TRIAL_CLAUDE: CLAUDE, QYA_TRIAL_CODEX: CODEX, QYA_TRIAL_GEMINI: GEMINI, QYA_TRIAL_QWEN: QWEN, QYA_TRIAL_ADDONS: addons });
if (outside) {
  process.exitCode = await outside;
  if (made) fs.rmSync(addons, { recursive: true, force: true });
} else {
  await main();
}
