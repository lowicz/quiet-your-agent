// Fetches part of a repository at one commit. Needs the network, so it runs before the cut.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Checks out `sparse` (folders end in a slash, files do not) of `repo` at `sha` into `target`.
 * `url` replaces the GitHub address, for a repository on this machine.
 */
export function fetchPinned(target, { repo, sha, sparse = [], url = `https://github.com/${repo}.git` }) {
  const git = (...args) => execFileSync('git', ['-C', target, '-c', 'core.symlinks=false', ...args], { stdio: 'pipe', env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0' } });
  fs.mkdirSync(target, { recursive: true });
  git('init', '-q');
  git('remote', 'add', 'origin', url);
  if (sparse.length) git('sparse-checkout', 'set', '--no-cone', ...sparse);
  git('fetch', '-q', '--depth', '1', 'origin', sha);
  git('checkout', '-q', 'FETCH_HEAD');
  return target;
}

/** One file of a repository at a commit, or null when the commit has no such file. */
export function readFileAt(dir, { repo, sha, file, url }) {
  const target = fs.mkdtempSync(path.join(dir, 'file-'));
  fetchPinned(target, { repo, sha, sparse: [`/${file}`], url });
  const full = path.join(target, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}
