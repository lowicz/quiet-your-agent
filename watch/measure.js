import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', gemini: '@google/gemini-cli' };
const here = path.dirname(fileURLToPath(import.meta.url));

/** The version a release channel (an npm dist-tag) points at, or '' when the package has no such tag. */
export function channelVersion(agent, tag) {
  return execFileSync('npm', ['view', PACKAGES[agent], `dist-tags.${tag}`], { encoding: 'utf8' }).trim();
}

export const latestVersion = (agent) => channelVersion(agent, 'latest');

/** Installs one version into a folder of its own and returns the path of its program. */
export function install(agent, version, dir) {
  // A global install, because quiet-your-agent ignores programs found under node_modules.
  execFileSync('npm', ['install', '-g', '--prefix', dir, '--no-audit', '--no-fund', `${PACKAGES[agent]}@${version}`], { stdio: 'inherit' });
  if (agent === 'claude') {
    // Newer npm releases skip install scripts, which fetch the native program.
    execFileSync(process.execPath, [path.join(dir, 'lib/node_modules/@anthropic-ai/claude-code/install.cjs')], { stdio: 'inherit' });
  }
  const program = path.join(dir, 'bin', agent);
  const reported = execFileSync(program, ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
  if (!reported.includes(version)) throw new Error(`${agent} ${version} was installed but says ${reported.trim()}`);
  return program;
}

/** Runs the named sessions together (a few at a time) and returns their measurements. */
export function runSessions({ agent, program, results, jobs, concurrency = 4 }) {
  fs.mkdirSync(results, { recursive: true });
  const spec = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qya-spec-')), 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({ agent, program, results, jobs, concurrency }));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, 'run-sessions.js'), spec], { stdio: 'inherit' });
    child.on('exit', (code) => {
      fs.rmSync(path.dirname(spec), { recursive: true, force: true });
      if (code !== 0) return reject(new Error(`the sessions ended with status ${code}`));
      resolve(JSON.parse(fs.readFileSync(path.join(results, 'measurements.json'), 'utf8')));
    });
  });
}
