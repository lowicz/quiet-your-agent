// Runs the real agents, factory settings against `quiet`, with no way out to the
// network. Needs tmux and openssl; see README, "Tests".
//   node test/trial/trial.js [claude] [codex] [addon]
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ADDON_TASK, TASK, makeAuthority, startStandIn } from './stand-in.js';

const run = promisify(execFile);
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const results = path.resolve(process.env.QYA_TRIAL_RESULTS || path.join(repo, 'trial-results'));
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ['claude', 'codex', 'addon'];
const EXPECTED = { claude: [9, 4], codex: [3, 0] };
// The recap is written only after three minutes away.
const AWAY_SECONDS = 215;

const which = (name) => execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
const CLAUDE = process.env.QYA_TRIAL_CLAUDE || (wanted.some((w) => w !== 'codex') ? which('claude') : '');
const CODEX = process.env.QYA_TRIAL_CODEX || (wanted.includes('codex') ? which('codex') : '');
const KEY = 'sk-ant-api03-fake-key-for-the-trial-000000000000000000';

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
  try {
    const jobs = [];
    for (const agent of ['claude', 'codex'].filter((a) => wanted.includes(a))) {
      const trial = agent === 'claude' ? claudeTrial : codexTrial;
      jobs.push(...['factory', 'quiet'].map(async (mode, i) => {
        const outcome = await trial(work, authority, mode);
        const unit = agent === 'claude' ? 'model requests' : 'processes left after quitting';
        check(`${agent} ${mode}: ${unit}`, EXPECTED[agent][i], outcome.count);
        check(`${agent} ${mode}: ordered file`, 'ok', outcome.file);
      }));
    }
    await Promise.all(jobs);
    if (wanted.includes('addon')) await addonTrial(work, authority, check);
    summary.versions = {};
    for (const [name, program] of [['claude', CLAUDE], ['codex', CODEX]]) {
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

/** A home, a working folder, a stand-in server and a place for the evidence. */
async function room(work, authority, name) {
  const base = path.join(work, name);
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  const out = path.join(results, name);
  for (const dir of [home, project, out]) fs.mkdirSync(dir, { recursive: true });
  const server = await startStandIn(authority, path.join(out, 'requests.jsonl'));
  const env = {
    PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', LANG: 'C.UTF-8',
    HTTPS_PROXY: server.url, HTTP_PROXY: server.url, https_proxy: server.url, http_proxy: server.url,
    NODE_EXTRA_CA_CERTS: authority.certificate, SSL_CERT_FILE: authority.certificate,
    CURL_CA_BUNDLE: authority.certificate, CODEX_CA_CERTIFICATE: authority.certificate,
  };
  return { base, home, project, out, server, env };
}

/** On macOS there is no network namespace; a sandbox profile does the same job. */
function confine(command) {
  if (process.platform !== 'darwin') return command;
  const profile = '(version 1)(allow default)(deny network-outbound)'
    + '(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))'
    // ps is setuid, which a sandboxed process may not start; Codex needs it to start its background server.
    + '(allow process-exec (literal "/bin/ps") (with no-sandbox))';
  return ['sandbox-exec', '-p', profile, ...command];
}

const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

function terminal({ base, project, out, env }, program) {
  // Unix socket paths are short, and macOS temporary folders are not.
  const socket = `/tmp/qya-${process.pid}-${path.basename(base)}`;
  const tmux = (...args) => run('tmux', ['-S', socket, '-f', '/dev/null', ...args]);
  const command = `cd ${quote(project)} && env -i ${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} `
    + `${confine([program]).map(quote).join(' ')}; echo EXIT $?; sleep 900`;
  return {
    async start() {
      await tmux('new-session', '-d', '-x', '130', '-y', '45', '-s', 'a', command);
      await tmux('set', '-g', 'focus-events', 'on');
      await sleep(10);
    },
    async say(text, then) {
      await tmux('send-keys', '-l', text);
      await sleep(1);
      await tmux('send-keys', 'Enter');
      await sleep(then);
    },
    // A raw focus report reaches the program only as input bytes.
    focus: (on) => tmux('send-keys', '-H', '1b', '5b', on ? '49' : '4f'),
    async screen(name) {
      fs.writeFileSync(path.join(out, `${name}.txt`), (await tmux('capture-pane', '-p')).stdout);
    },
    stop: () => tmux('kill-server').catch(() => {}).finally(() => fs.rmSync(socket, { force: true })),
  };
}

async function quietTheHome(place, extra = {}) {
  const env = { PATH: process.env.PATH, HOME: place.home, CLAUDE_CONFIG_DIR: path.join(place.home, '.claude'), CODEX_HOME: path.join(place.home, '.codex'), ...extra };
  const args = [path.join(repo, 'bin/quiet-your-agent.js'), 'quiet', '--yes'];
  const { stdout } = await run(process.execPath, args, { env });
  fs.writeFileSync(path.join(place.out, 'quiet.txt'), stdout);
}

const resultFile = (project) => {
  try {
    return fs.readFileSync(path.join(project, 'result.txt'), 'utf8').trim();
  } catch {
    return 'missing';
  }
};

const PROMPTS = [`${TASK} result.txt please`, 'now explain what you did', 'thanks, what else is in this folder'];

function claudeHome(home, project) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, theme: 'dark', numStartups: 12,
    customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
    projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
  }));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), `${JSON.stringify({ permissions: { allow: ['Bash'] } }, null, 1)}\n`);
}

async function claudeTrial(work, authority, mode) {
  const place = await room(work, authority, `claude-${mode}`);
  claudeHome(place.home, place.project);
  if (mode === 'quiet') await quietTheHome(place, { PATH: `${path.dirname(CLAUDE)}:${process.env.PATH}` });
  fs.copyFileSync(path.join(place.home, '.claude', 'settings.json'), path.join(place.out, 'settings.json'));
  place.env.ANTHROPIC_API_KEY = KEY;
  const term = terminal(place, CLAUDE);
  try {
    await term.start();
    for (const prompt of PROMPTS) await term.say(prompt, 12);
    await term.screen('after-prompts');
    await term.focus(false);
    await sleep(AWAY_SECONDS);
    await term.screen('while-away');
    await term.focus(true);
    await sleep(4);
    await term.screen('back');
    await term.say('/exit', 4);
    const count = place.server.entries().filter((e) => e.kind === 'model' && !e.path.includes('count_tokens')).length;
    return { count, file: resultFile(place.project) };
  } finally {
    await term.stop();
    place.server.close();
  }
}

/** Processes whose program or arguments belong to this trial's home. */
function left(home) {
  return execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8' })
    .split('\n').map((l) => l.trim()).filter((l) => l.includes(home) && /codex/i.test(l.split(/\s+/)[1] ?? ''));
}

async function codexTrial(work, authority, mode) {
  const place = await room(work, authority, `codex-${mode}`);
  const codexHome = path.join(place.home, '.codex');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'),
    `approval_policy = "never"\nsandbox_mode = "danger-full-access"\n\n[projects."${place.project}"]\ntrust_level = "trusted"\n`);
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-fake-trial"}\n');
  if (mode === 'quiet') await quietTheHome(place, { PATH: `${path.dirname(CODEX)}:${process.env.PATH}` });
  fs.copyFileSync(path.join(codexHome, 'config.toml'), path.join(place.out, 'config.toml'));
  Object.assign(place.env, { CODEX_HOME: codexHome, OPENAI_API_KEY: 'sk-fake-trial', CODEX_API_KEY: 'sk-fake-trial' });
  const term = terminal(place, CODEX);
  try {
    await term.start();
    for (const prompt of PROMPTS) await term.say(prompt, 16);
    await term.screen('after-prompts');
    await term.focus(false);
    await sleep(8);
    await term.focus(true);
    await sleep(4);
    await term.say('/quit', 8);
    await term.screen('quit');
    await term.stop();
    await sleep(3);
    const processes = left(place.home);
    fs.writeFileSync(path.join(place.out, 'processes-left.txt'), `${processes.join('\n')}\n`);
    return { count: processes.length, file: resultFile(place.project) };
  } finally {
    await term.stop();
    for (const line of left(place.home)) {
      try {
        process.kill(Number(line.split(/\s+/)[0]));
      } catch {
        // Already gone.
      }
    }
    place.server.close();
  }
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
      const place = await room(work, authority, `addon-${mode}`);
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

// The agents run in a world with only the loopback interface, so nothing can leave.
if (process.platform === 'linux' && !process.env.QYA_TRIAL_ISOLATED) {
  const made = wanted.includes('addon') && !process.env.QYA_TRIAL_ADDONS;
  const addons = wanted.includes('addon') ? prepareAddon() : '';
  const child = spawn('unshare', ['-rn', '--pid', '--fork', '--mount-proc', 'sh', '-c', 'ip link set lo up && exec "$0" "$@"',
    process.execPath, fileURLToPath(import.meta.url), ...wanted], {
    stdio: 'inherit',
    env: { ...process.env, QYA_TRIAL_ISOLATED: '1', QYA_TRIAL_CLAUDE: CLAUDE, QYA_TRIAL_CODEX: CODEX, QYA_TRIAL_ADDONS: addons },
  });
  child.on('exit', (code) => {
    if (made) fs.rmSync(addons, { recursive: true, force: true });
    process.exitCode = code ?? 1;
  });
} else {
  await main();
}
