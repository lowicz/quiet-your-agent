// The watch on older releases, with nothing written: the proof that it sees what
// the brief says it must, and stays quiet where nothing changed. Needs the real
// agents (installed from npm), tmux and openssl, like `npm run trial`.
//   node test/watch/older-versions.js
// QYA_OLDER_RESULTS: where the evidence goes. QYA_OLDER_CODEX_<version with _>,
// QYA_OLDER_CLAUDE_<version with _>: a program already installed, to skip npm.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const results = path.resolve(process.env.QYA_OLDER_RESULTS || path.join(repo, 'trial-results/older'));
fs.rmSync(results, { recursive: true, force: true });

const program = (agent, version) => process.env[`QYA_OLDER_${agent.toUpperCase()}_${version.replaceAll('.', '_')}`];

function watch(agent, from, to, name) {
  const dir = path.join(results, name);
  const args = ['watch/watch.js', 'run', agent, '--from', from, '--to', to, '--results', dir, '--dry-run', '--force'];
  for (const [flag, version] of [['--from-program', from], ['--to-program', to]]) {
    if (program(agent, version)) args.push(flag, program(agent, version));
  }
  execFileSync(process.execPath, args, { cwd: repo, stdio: ['ignore', 'inherit', 'inherit'] });
  return JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
}

const checks = [];
const check = (name, expected, actual) => checks.push({ name, expected, actual, pass: JSON.stringify(expected) === JSON.stringify(actual) });

// Codex began leaving a background server and a second copy of itself between these two.
const codex = watch('codex', '0.152.0', '0.163.0', 'codex-0.152.0-to-0.163.0');
check('codex 0.152.0 to 0.163.0: proposal opened', 'proposal', codex.verdict);
check('codex 0.152.0: processes left after quitting', 0, codex.base.factory.processes);
// The first measurement saw 2; the server, its update loop and the code-mode host are 3 at 3 s after quitting.
check('codex 0.163.0: processes left after quitting, at least 2', true, codex.now.factory.processes >= 2);
check('codex 0.152.0: MB of program copies', 0, codex.base.factory.diskMb);
check('codex 0.163.0: a program copy of 400 MB or more', true, codex.now.factory.diskMb >= 400);
check('codex 0.163.0: no new switch added from noise', 0, codex.candidates.admitted.length);
check('codex 0.163.0: after quiet, processes left', 0, codex.now.quiet.processes);
check('codex 0.163.0: after quiet, ordered file', 'ok', codex.now.quiet.file);

// Claude Code gave the same result on these two releases.
const claude = watch('claude', '2.1.337', '2.1.346', 'claude-2.1.337-to-2.1.346');
check('claude 2.1.337 to 2.1.346: nothing proposed', 'unchanged', claude.verdict);
check('claude 2.1.346: model requests with factory settings', 9, claude.now.factory.requests);

fs.mkdirSync(results, { recursive: true });
fs.writeFileSync(path.join(results, 'summary.json'), `${JSON.stringify({ platform: os.platform(), checks }, null, 2)}\n`);
for (const c of checks) console.log(`${c.pass ? 'pass' : 'FAIL'}  ${c.name}: ${JSON.stringify(c.actual)} (expected ${JSON.stringify(c.expected)})`);
process.exitCode = checks.every((c) => c.pass) ? 0 : 1;
