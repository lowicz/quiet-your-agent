// Stands in for npm inside Qwen Code, loaded with NODE_OPTIONS=--require: it writes each call to
// $QYA_NPM_CALLS, names 99.0.0 as the newest version and installs nothing.
//
// Qwen Code drops its update check when npm takes more than 5 seconds. On a busy macOS runner npm did, and
// under the same load so did a stub that was a program of its own. An answer given inside the calling process
// is there before the event loop turns, so that timer cannot come first.
const child = require('node:child_process');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const path = require('node:path');
const { promisify } = require('node:util');

const { execFile, execFileSync, spawn } = child;
const isNpm = (args) => Array.isArray(args) && path.basename(String(args[0])) === 'npm-cli.js';
const ANSWERS = { view: '"99.0.0"\n', config: '/dev/null\n' };

function answer([, ...args]) {
  fs.appendFileSync(process.env.QYA_NPM_CALLS, `npm ${args.join(' ')}\n`);
  return ANSWERS[args[0]] ?? '';
}

child.execFile = (...call) => execFile(...call);
// promisify(execFile) takes this form, and Node does not let it be replaced on its own execFile.
child.execFile[promisify.custom] = (...call) => (isNpm(call[1])
  ? Promise.resolve({ stdout: answer(call[1]), stderr: '' })
  : promisify(execFile)(...call));
child.execFileSync = (...call) => (isNpm(call[1]) ? answer(call[1]) : execFileSync(...call));
child.spawn = (...call) => {
  if (!isNpm(call[1])) return spawn(...call);
  answer(call[1]);
  return spawn(process.execPath, ['-e', 'process.exitCode = 1'], call[2]);
};
syncBuiltinESMExports();
