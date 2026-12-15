// Runs what an add-on does unasked, at the version the catalog pins, in a world
// with no way out: only a loopback interface and a stand-in that answers every
// request itself. Each add-on runs twice, as installed and with its author's
// switch set, and the requests it made are written to trial-results/addons.json.
//   node test/trial/addons.js [add-on id ...]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDONS } from '../../src/catalog.js';
import { SPECS } from './addon-specs.js';
import { makeAuthority, startStandIn } from './stand-in.js';
import { stubs } from './stubs.js';
import { expectationsMet, poll, quietWaitMs } from './wait.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const results = path.resolve(process.env.QYA_TRIAL_RESULTS || path.join(here, '../../trial-results'));
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SPECS);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Cloud tools a hook may ask something of first; the runner images ship the real ones, which can take seconds.
const ALWAYS_STUBBED = ['gcloud', 'az', 'aws'];

/** { repo, sha, path } from the link to the code that the list carries. */
export function pinned(addon) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})(?:\/(.+))?$/.exec(addon.source);
  if (!m) throw new Error(`${addon.id}: not a link to a commit: ${addon.source}`);
  return { repo: m[1], sha: m[2], path: m[3] ?? '' };
}

/** Fetches the add-on's folder at its pinned commit. Needs the network, so it runs before the cut. */
function fetchAt(dir, id) {
  const addon = ADDONS.find((a) => a.id === id);
  const { repo, sha, path: sub } = pinned(addon);
  const target = path.join(dir, id);
  const git = (...args) => execFileSync('git', ['-C', target, '-c', 'core.symlinks=false', ...args], { stdio: 'pipe', env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0' } });
  fs.mkdirSync(target, { recursive: true });
  git('init', '-q');
  git('remote', 'add', 'origin', `https://github.com/${repo}.git`);
  if (sub) git('sparse-checkout', 'set', '--no-cone', `/${sub}/`);
  git('fetch', '-q', '--depth', '1', 'origin', sha);
  git('checkout', '-q', 'FETCH_HEAD');
  return path.join(target, sub);
}

/** The text of a fenced block that follows a heading, for commands a skill tells the agent to run. */
function fences(text, count) {
  return [...text.matchAll(/```(?:bash|sh)\n([\s\S]*?)```/g)].slice(0, count).map((m) => m[1]);
}

function stepsOf(spec, root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  return spec.steps.flatMap((step) => {
    // The command must be written in the add-on's own file, so the spec cannot drift from it.
    if (step.fence) return fences(read(step.fence.file), step.fence.count).map((command) => ({ command, stdin: '' }));
    if (!read(step.declaredIn).includes(step.declares ?? step.command)) {
      throw new Error(`${spec.id}: ${step.declaredIn} does not contain ${step.declares ?? step.command}`);
    }
    return [{ command: step.command, stdin: step.stdin === undefined ? '' : JSON.stringify(step.stdin) }];
  });
}

async function trialOne(work, authority, id, root, mode, quietMs) {
  const spec = SPECS[id];
  const base = path.join(work, `${id}-${mode}`);
  const home = path.join(base, 'home');
  const project = path.join(base, 'project');
  const data = path.join(base, 'data');
  const bin = path.join(base, 'bin');
  for (const dir of [home, project, data, path.join(base, 'tmp')]) fs.mkdirSync(dir, { recursive: true });
  stubs(bin, [...new Set([...ALWAYS_STUBBED, ...(spec.stubs ?? [])])]);
  const log = path.join(base, 'requests.jsonl');
  const server = await startStandIn(authority, log);
  const stubLog = path.join(base, 'stubs.log');
  fs.writeFileSync(stubLog, '');
  const ca = authority.certificate;
  const env = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: path.join(base, 'tmp'), LANG: 'C.UTF-8',
    CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: project, QYA_STUB_LOG: stubLog, ...(process.env.QYA_STUB_DELAY ? { QYA_STUB_DELAY: process.env.QYA_STUB_DELAY } : {}),
    HTTPS_PROXY: server.url, HTTP_PROXY: server.url, https_proxy: server.url, http_proxy: server.url, NODE_USE_ENV_PROXY: '1',
    NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, CURL_CA_BUNDLE: ca, REQUESTS_CA_BUNDLE: ca, PIP_CERT: ca,
    ...spec.env, ...(mode === 'off' ? spec.off : {}),
  };
  try {
    for (const { command, stdin } of stepsOf(spec, root)) {
      const child = spawn('sh', ['-c', command], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
      await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 60000);
        child.on('close', () => { clearTimeout(timer); resolve(); });
      });
    }
    // Hooks often send from a child that outlives them.
    let latencyMs = null;
    if (mode === 'factory') {
      const { ok, ms } = await poll(() => expectationsMet(spec, observe(server, stubLog)));
      // A request that never came is judged by the checks, not by this wait.
      if (ok) latencyMs = ms;
    } else {
      await sleep(quietMs);
    }
    return { ...observe(server, stubLog), latencyMs };
  } finally {
    server.close();
  }
}

function observe(server, stubLog) {
  const entries = server.entries();
  const hosts = [...new Set(entries.filter((e) => e.kind === 'connect').map((e) => e.host))];
  const sent = entries.filter((e) => e.kind === 'other').map((e) => ({ method: e.method, host: e.host, path: e.path, body: e.body }));
  const stubbed = fs.readFileSync(stubLog, 'utf8').split('\n').filter(Boolean);
  return { hosts, sent, stubbed };
}

function judge(spec, factory, off) {
  const out = [];
  if (spec.noSwitch) {
    const reached = (host) => factory.hosts.includes(host) || factory.sent.some((s) => s.host === host);
    for (const host of spec.hosts) out.push({ name: `${spec.id}: it reaches ${host}`, expected: 'yes', actual: reached(host) ? 'yes' : 'no' });
    for (const word of spec.body ?? []) out.push({ name: `${spec.id}: a request carries ${word}`, expected: 'yes', actual: factory.sent.some((s) => s.body.includes(word)) ? 'yes' : 'no' });
    return out;
  }
  const reached = (r, host) => r.hosts.includes(host) || r.sent.some((s) => s.host === host);
  for (const host of spec.hosts ?? []) {
    out.push({ name: `${spec.id}: as installed it reaches ${host}`, expected: 'yes', actual: reached(factory, host) ? 'yes' : 'no' });
    out.push({ name: `${spec.id}: with its switch it does not reach ${host}`, expected: 'no', actual: reached(off, host) ? 'yes' : 'no' });
  }
  for (const word of spec.body ?? []) {
    out.push({ name: `${spec.id}: as installed the request carries ${word}`, expected: 'yes', actual: factory.sent.some((s) => s.body.includes(word)) ? 'yes' : 'no' });
    out.push({ name: `${spec.id}: with its switch no request carries ${word}`, expected: 'no', actual: off.sent.some((s) => s.body.includes(word)) ? 'yes' : 'no' });
  }
  for (const text of spec.stubbed ?? []) {
    out.push({ name: `${spec.id}: as installed it starts ${text}`, expected: 'yes', actual: factory.stubbed.some((l) => l.includes(text)) ? 'yes' : 'no' });
    out.push({ name: `${spec.id}: with its switch it does not start ${text}`, expected: 'no', actual: off.stubbed.some((l) => l.includes(text)) ? 'yes' : 'no' });
  }
  return out;
}

async function main() {
  fs.mkdirSync(results, { recursive: true });
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qya-addons-')));
  const folders = JSON.parse(process.env.QYA_TRIAL_FOLDERS);
  const authority = makeAuthority(work);
  const summary = { platform: process.platform, checks: [], runs: {} };
  try {
    for (const id of wanted) {
      const factory = await trialOne(work, authority, id, folders[id], 'factory');
      const off = await trialOne(work, authority, id, folders[id], 'off', quietWaitMs(factory.latencyMs ?? 0, SPECS[id].settleMs));
      summary.runs[id] = { sha: pinned(ADDONS.find((a) => a.id === id)).sha, factory, off };
      summary.checks.push(...judge(SPECS[id], factory, off).map((c) => ({ ...c, pass: c.expected === c.actual })));
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  fs.writeFileSync(path.join(results, 'addons.json'), `${JSON.stringify(summary, null, 2)}\n`);
  for (const c of summary.checks) console.log(`${c.pass ? 'pass' : 'FAIL'}  ${c.name}: ${c.actual} (expected ${c.expected})`);
  process.exitCode = summary.checks.length && summary.checks.every((c) => c.pass) ? 0 : 1;
}

if (process.platform !== 'linux') {
  // The macOS sandbox profile of the agent trial is not applied to add-ons yet.
  console.log('skipped: this trial needs Linux network namespaces');
} else if (process.env.QYA_TRIAL_ISOLATED) {
  await main();
} else {
  // The folders are fetched first; after the cut nothing leaves this machine.
  const fetched = fs.mkdtempSync(path.join(os.tmpdir(), 'qya-fetched-'));
  const folders = Object.fromEntries(wanted.map((id) => [id, fetchAt(fetched, id)]));
  const child = spawn('unshare', ['-rn', '--pid', '--fork', '--mount-proc', 'sh', '-c', 'ip link set lo up && exec "$0" "$@"',
    process.execPath, fileURLToPath(import.meta.url), ...wanted], {
    stdio: 'inherit',
    env: { ...process.env, QYA_TRIAL_ISOLATED: '1', QYA_TRIAL_FOLDERS: JSON.stringify(folders) },
  });
  child.on('exit', (code) => {
    fs.rmSync(fetched, { recursive: true, force: true });
    process.exitCode = code ?? 1;
  });
}
