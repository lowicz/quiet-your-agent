import { spawn } from 'node:child_process';

/**
 * On Linux, runs `script` again in a network namespace with only the loopback
 * interface, so nothing an agent does can leave. Returns a promise of its exit
 * code, or null when this process is the isolated one (or on macOS, where each
 * agent is sandboxed instead).
 */
export function isolate(script, args, env) {
  if (process.platform !== 'linux' || process.env.QYA_TRIAL_ISOLATED) return null;
  const child = spawn('unshare', ['-rn', '--pid', '--fork', '--mount-proc', 'sh', '-c', 'ip link set lo up && exec "$0" "$@"',
    process.execPath, script, ...args], { stdio: 'inherit', env: { ...process.env, ...env, QYA_TRIAL_ISOLATED: '1' } });
  return new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
}
