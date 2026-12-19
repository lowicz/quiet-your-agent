// Intent: a Gemini session of the trial submits its first prompt even when the program stands still
// while the prompt is typed, as on a slow macOS runner, where the session ended with "ordered file: missing".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { keyboard } from './trial/session.js';

// Stands still for two seconds, then reads its keys by Gemini CLI 0.73.0's rule:
// an Enter within 30 ms of a character is a line break, not a submission.
const PROGRAM = `
  let typed = '', sent = '', last = 0;
  process.stdin.on('data', (keys) => {
    for (const key of String(keys)) {
      const now = Date.now();
      if (key !== '\\r') { typed += key; last = now; }
      else if (now - last <= 30) typed += '\\n';
      else { sent = typed; typed = ''; }
    }
    process.stdout.write('\\f> ' + typed + '\\nsent: ' + sent);
  });
  for (const until = Date.now() + 2000; Date.now() < until;);
`;

/** The program behind the tmux commands the trial types and reads with. */
function slowProgram(t) {
  const child = spawn(process.execPath, ['-e', PROGRAM], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let drawn = '';
  child.stdout.on('data', (text) => { drawn += text; });
  return async (command, ...args) => {
    if (command === 'capture-pane') return { stdout: drawn.split('\f').at(-1) };
    child.stdin.write(args[0] === '-l' ? args[1] : '\r');
    return { stdout: '' };
  };
}

test('a prompt typed while the program stands still is submitted on its own', async (t) => {
  const term = keyboard(slowProgram(t));
  await term.submit('MAKE_THE_FILE result.txt please', 20);
  assert.equal(await term.ready('sent: MAKE_THE_FILE result.txt please', 5), true);
});
