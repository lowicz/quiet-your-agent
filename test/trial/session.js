// One measured session of a real agent against the stand-in server. The trial
// and the daily watch (watch/) read the same measurement from here.
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jsonDoc } from '../../src/json-doc.js';
import { tomlDoc } from '../../src/toml-doc.js';
import { TASK, startStandIn } from './stand-in.js';

const run = promisify(execFile);
export const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// The recap is written only after three minutes away.
const AWAY_SECONDS = 215;
export const KEY = 'sk-ant-api03-fake-key-for-the-trial-000000000000000000';
// Only an extra copy of a program is this large in a home the session just made.
const COPY_BYTES = 10 * 1024 * 1024;

/** A home, a working folder, a stand-in server and a place for the evidence. */
export async function room(results, work, authority, name) {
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
export function confine(command) {
  if (process.platform !== 'darwin') return command;
  const profile = '(version 1)(allow default)(deny network-outbound)'
    + '(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))'
    // ps is setuid, which a sandboxed process may not start; Codex needs it to start its background server.
    + '(allow process-exec (literal "/bin/ps") (with no-sandbox))';
  return ['sandbox-exec', '-p', profile, ...command];
}

const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** The keyboard and the screen of the program that runs in a tmux session. */
export function keyboard(tmux) {
  const type = (text) => tmux('send-keys', '-l', text);
  const enter = () => tmux('send-keys', 'Enter');
  // A program that has not put the terminal in raw mode yet loses what is typed. It says whether the text showed
  // and never throws: a session in which it does not goes on, and its own checks decide, so one switch that
  // stops the program cannot end a whole run.
  async function ready(text, seconds) {
    for (let waited = 0; waited < seconds; waited += 1) {
      if ((await tmux('capture-pane', '-p')).stdout.includes(text)) return true;
      await sleep(1);
    }
    return false;
  }
  return {
    ready,
    async say(text, then) {
      await type(text);
      await sleep(1);
      await enter();
      await sleep(then);
    },
    // Gemini CLI 0.73.0 takes an Enter it reads within 30 ms of a character for a line break of pasted text, and
    // drops one it reads before it has redrawn the typed text. A program that stood still while both were typed
    // (a slow macOS runner) reads them together, so the Enter waits until the text is on the screen.
    async submit(text, seconds) {
      await type(text);
      await ready(text, seconds);
      await sleep(1);
      await enter();
    },
  };
}

function terminal({ base, project, out, env }, program) {
  // Unix socket paths are short, and macOS temporary folders are not. The process
  // number is always 1 in the trial's own namespace, so a random part keeps two runs apart.
  const socket = `/tmp/qya-${process.pid}-${randomBytes(4).toString('hex')}-${path.basename(base)}`;
  const tmux = (...args) => run('tmux', ['-S', socket, '-f', '/dev/null', ...args]);
  const command = `cd ${quote(project)} && env -i ${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} `
    + `${confine([program]).map(quote).join(' ')}; echo EXIT $?; sleep 900`;
  return {
    ...keyboard(tmux),
    async start() {
      await tmux('new-session', '-d', '-x', '130', '-y', '45', '-s', 'a', command);
      await tmux('set', '-g', 'focus-events', 'on');
      await sleep(10);
    },
    // A raw focus report reaches the program only as input bytes.
    focus: (on) => tmux('send-keys', '-H', '1b', '5b', on ? '49' : '4f'),
    async screen(name) {
      fs.writeFileSync(path.join(out, `${name}.txt`), (await tmux('capture-pane', '-p')).stdout);
    },
    stop: () => tmux('kill-server').catch(() => {}).finally(() => fs.rmSync(socket, { force: true })),
  };
}

export async function quietTheHome(place, extra = {}, flags = []) {
  const env = { PATH: process.env.PATH, HOME: place.home, CLAUDE_CONFIG_DIR: path.join(place.home, '.claude'), CODEX_HOME: path.join(place.home, '.codex'), ...extra };
  const args = [path.join(repo, 'bin/quiet-your-agent.js'), 'quiet', '--yes', ...flags];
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

/** `config` is written into the global config file, where some settings live that settings.json ignores. */
export function claudeHome(home, project, config = {}) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, theme: 'dark', numStartups: 12,
    customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
    projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    ...config,
  }));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), `${JSON.stringify({ permissions: { allow: ['Bash'] } }, null, 1)}\n`);
}

/**
 * A branch of a GitHub repository, and a `gh` that records each call, has a token
 * and finds no pull request: what the footer's pull request badge looks at. Calls go to `gh-calls.txt`.
 */
function pullRequestBranch(place) {
  const run = (...args) => execFileSync('git', ['-c', 'user.name=trial', '-c', 'user.email=trial@example.com', ...args], { cwd: place.project, stdio: 'pipe' });
  run('init', '-b', 'feature');
  run('remote', 'add', 'origin', 'https://github.com/example/demo.git');
  fs.writeFileSync(path.join(place.project, 'README.md'), 'demo\n');
  run('add', 'README.md');
  run('commit', '-m', 'first');
  const bin = path.join(place.base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${quote(path.join(place.out, 'gh-calls.txt'))}\n[ "$1 $2" = "auth token" ] && { echo gho_fake_trial_token; exit 0; }\necho 'no pull requests found' >&2\nexit 1\n`, { mode: 0o755 });
  place.env.PATH = `${bin}:${place.env.PATH}`;
}

async function claudeSession(place, program, { quiet, extra, config, pullRequest }) {
  claudeHome(place.home, place.project, config);
  if (pullRequest) pullRequestBranch(place);
  if (quiet) await quietTheHome(place, { PATH: `${path.dirname(program)}:${process.env.PATH}` });
  const settings = path.join(place.home, '.claude', 'settings.json');
  addSwitches(settings, jsonDoc, extra);
  fs.copyFileSync(settings, path.join(place.out, 'settings.json'));
  place.env.ANTHROPIC_API_KEY = KEY;
  const term = terminal(place, program);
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
    await term.stop();
    await sleep(3);
    return measure(place, /claude/i);
  } finally {
    await finish(term, place, /claude/i);
  }
}

/** Processes whose program or arguments belong to this trial's home. */
function left(home, program) {
  return execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8' })
    .split('\n').map((l) => l.trim()).filter((l) => l.includes(home) && program.test(l.split(/\s+/)[1] ?? ''));
}

/** Bytes of program-sized files the session left in its home. */
function copiedBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += copiedBytes(file);
    else if (entry.isFile()) {
      const { size } = fs.statSync(file);
      if (size >= COPY_BYTES) total += size;
    }
  }
  return total;
}

/** A request path with its per-install and per-release parts taken out. */
export const steady = (route) => route.split('/')
  .map((part) => (/^(sdk-|[0-9a-f]{8}-|[0-9a-f]{16,}$|\d+\.\d+\.\d+)/i.test(part) ? '*' : part))
  .join('/');

/** What a model request was for, from the text Qwen Code sends with it. */
const purposeOf = (e) => {
  if (e.system.includes('Write a short summary label')) return 'tool-use-label';
  if (e.last.includes('Model asks to continue')) return 'next-prompt-suggestion';
  if (e.system.includes('managed memory extraction')) return 'memory-extraction';
  if (e.system.includes('Generate a concise title')) return 'title';
  return 'conversation';
};

/** What the session did: model requests, what else it contacted, and what it left behind. */
function measure(place, program) {
  const entries = place.server.entries();
  const processes = left(place.home, program);
  fs.writeFileSync(path.join(place.out, 'processes-left.txt'), `${processes.join('\n')}\n`);
  const contacted = entries.filter((e) => e.kind === 'other')
    .map((e) => `${e.method} ${e.host}${steady(e.path)}`);
  return {
    purposes: [...new Set(entries.filter((e) => e.kind === 'model' && e.api === 'chat').map(purposeOf))].sort(),
    requests: entries.filter((e) => e.kind === 'model' && !e.path.includes('count_tokens')).length,
    processes: processes.length,
    diskMb: Math.round(copiedBytes(place.home) / 1e6),
    endpoints: [...new Set(contacted)].sort(),
    file: resultFile(place.project),
    ...(fs.existsSync(path.join(place.out, 'gh-calls.txt'))
      ? { ghCalls: fs.readFileSync(path.join(place.out, 'gh-calls.txt'), 'utf8').trim().split('\n').length }
      : {}),
    ...(place.env.QYA_NPM_CALLS
      ? { npmCalls: fs.readFileSync(place.env.QYA_NPM_CALLS, 'utf8').split('\n').filter(Boolean) }
      : {}),
  };
}

async function finish(term, place, program) {
  await term.stop();
  for (const line of left(place.home, program)) {
    try {
      process.kill(Number(line.split(/\s+/)[0]));
    } catch {
      // Already gone.
    }
  }
  place.server.close();
}

function addSwitches(file, doc, switches) {
  if (!switches.length) return;
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : doc.empty;
  for (const change of switches) text = doc.set(text, change.path, change.raw).text;
  fs.writeFileSync(file, text);
}

async function codexSession(place, program, { quiet, extra }) {
  const codexHome = path.join(place.home, '.codex');
  const config = path.join(codexHome, 'config.toml');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(config,
    `approval_policy = "never"\nsandbox_mode = "danger-full-access"\n\n[projects."${place.project}"]\ntrust_level = "trusted"\n`);
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-fake-trial"}\n');
  if (quiet) await quietTheHome(place, { PATH: `${path.dirname(program)}:${process.env.PATH}` });
  addSwitches(config, tomlDoc, extra);
  fs.copyFileSync(config, path.join(place.out, 'config.toml'));
  Object.assign(place.env, { CODEX_HOME: codexHome, OPENAI_API_KEY: 'sk-fake-trial', CODEX_API_KEY: 'sk-fake-trial' });
  const term = terminal(place, program);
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
    return measure(place, /codex/i);
  } finally {
    await finish(term, place, /codex/i);
  }
}

async function geminiSession(place, program, { quiet, extra, flags }) {
  const geminiHome = path.join(place.home, '.gemini');
  const settings = path.join(geminiHome, 'settings.json');
  fs.mkdirSync(geminiHome, { recursive: true });
  // The folder is trusted up front, so the session starts without the trust question.
  fs.writeFileSync(path.join(geminiHome, 'trustedFolders.json'), JSON.stringify({ [place.project]: 'TRUST_FOLDER' }));
  fs.writeFileSync(settings, `${JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, tools: { allowed: ['run_shell_command'] } }, null, 2)}\n`);
  if (quiet) await quietTheHome(place, { PATH: `${path.dirname(program)}:${process.env.PATH}` }, flags);
  addSwitches(settings, jsonDoc, extra);
  fs.copyFileSync(settings, path.join(place.out, 'settings.json'));
  place.env.GEMINI_API_KEY = 'fake-key-for-the-trial';
  const term = terminal(place, program);
  try {
    await term.start();
    await term.ready('Type your message', 90);
    // Gemini CLI holds the shell command of the first prompt at a confirmation, and the next typed prompt is what
    // answers it. Typed while Gemini still initializes (a slow macOS runner), the prompts are queued and run at once,
    // and the second then cancels the pending command. So the follow-ups wait until the command is on the screen.
    await term.submit(PROMPTS[0], 90);
    await term.ready('Allow execution of', 90);
    await sleep(2);
    for (const prompt of PROMPTS.slice(1)) await term.say(prompt, 12);
    await term.screen('after-prompts');
    await term.focus(false);
    await sleep(8);
    await term.focus(true);
    await sleep(4);
    await term.say('/quit', 6);
    await term.screen('quit');
    await term.stop();
    await sleep(3);
    return measure(place, /node|gemini/i);
  } finally {
    await finish(term, place, /node|gemini/i);
  }
}

async function qwenSession(place, program, { quiet, extra, flags }) {
  const qwenHome = path.join(place.home, '.qwen');
  const settings = path.join(qwenHome, 'settings.json');
  fs.mkdirSync(qwenHome, { recursive: true });
  fs.writeFileSync(settings, `${JSON.stringify({
    security: { auth: { selectedType: 'openai' } },
    model: { name: 'qwen3-coder-plus' },
    // The side calls (suggestions, tool-use labels) run on the fast model, which must be a configured one.
    modelProviders: { openai: ['qwen3-coder-plus', 'qwen3-coder-flash'].map((id) => ({ id, name: id, envKey: 'OPENAI_API_KEY', baseUrl: 'https://api.example.com/v1' })) },
    fastModel: 'qwen3-coder-flash',
    tools: { approvalMode: 'yolo' },
  }, null, 2)}\n`);
  if (quiet) await quietTheHome(place, { PATH: `${path.dirname(program)}:${process.env.PATH}` }, flags);
  addSwitches(settings, jsonDoc, extra);
  fs.copyFileSync(settings, path.join(place.out, 'settings.json'));
  place.env.OPENAI_API_KEY = 'sk-fake-trial';
  place.env.NODE_OPTIONS = `--require ${JSON.stringify(path.join(repo, 'test/trial/npm-stub.cjs'))}`;
  place.env.QYA_NPM_CALLS = path.join(place.out, 'npm-calls.txt');
  fs.writeFileSync(place.env.QYA_NPM_CALLS, '');
  const term = terminal(place, program);
  try {
    await term.start();
    await term.ready('Type your message', 90);
    await term.submit(PROMPTS[0], 90);
    await sleep(14);
    for (const prompt of PROMPTS.slice(1)) await term.say(prompt, 12);
    await term.screen('after-prompts');
    await term.focus(false);
    await sleep(8);
    await term.focus(true);
    await sleep(4);
    await term.say('/quit', 6);
    await term.screen('quit');
    await term.stop();
    await sleep(3);
    return measure(place, /node|qwen/i);
  } finally {
    await finish(term, place, /node|qwen/i);
  }
}

/**
 * One session named `name`: the factory settings, or after `quiet`, with
 * `extra` switches written on top. `config` and `pullRequest` apply to Claude Code only;
 * `flags` are options of `quiet`, such as --telemetry, and apply to Gemini CLI only.
 */
export async function measureSession({ agent, program, results, work, authority, name, quiet = false, extra = [], flags = [], config, pullRequest }) {
  const place = await room(results, work, authority, name);
  return ({ claude: claudeSession, codex: codexSession, gemini: geminiSession, qwen: qwenSession })[agent](place, program, { quiet, extra, flags, config, pullRequest });
}
