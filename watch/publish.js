// Puts a result where the project keeps it: straight on the default branch when
// nothing is new, otherwise as a pull request that merges itself when it may.
import { execFileSync } from 'node:child_process';
import { body, marker, title } from './report.js';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
const FILES = ['src/list.json', 'watch/state'];

/** The version a still-open proposal for this agent is about, or null. */
export function openProposal(agent) {
  const [pr] = JSON.parse(gh('pr', 'list', '--head', `watch/${agent}`, '--state', 'open', '--json', 'number,body'));
  if (!pr) return null;
  const version = new RegExp(marker(agent, '(\\S+?)')).exec(pr.body ?? '')?.[1] ?? null;
  return { number: pr.number, version };
}

function commit(message) {
  git('add', ...FILES);
  if (!git('status', '--porcelain')) return false;
  git('-c', 'user.name=quiet-your-agent watch', '-c', 'user.email=watch@users.noreply.github.com', 'commit', '-m', message);
  return true;
}

export function publish(result, { branch = 'main' } = {}) {
  const message = title(result);
  if (result.verdict === 'unchanged') {
    if (!commit(message)) return { published: 'nothing to commit' };
    for (let attempt = 1; ; attempt++) {
      try {
        git('push', 'origin', `HEAD:${branch}`);
        return { published: 'committed' };
      } catch (error) {
        if (attempt === 3) throw error;
        // Another change landed first; the files this run wrote are its own, so replay on top.
        git('-c', 'user.name=quiet-your-agent watch', '-c', 'user.email=watch@users.noreply.github.com', 'pull', '--rebase', 'origin', branch);
      }
    }
  }
  const head = `watch/${result.agent}`;
  git('checkout', '-B', head);
  commit(message);
  git('push', '--force', 'origin', head);
  const existing = openProposal(result.agent);
  const text = body(result);
  if (existing) gh('pr', 'edit', String(existing.number), '--title', message, '--body', text);
  else gh('pr', 'create', '--head', head, '--base', branch, '--title', message, '--body', text);
  const { number } = openProposal(result.agent);
  if (!result.autoMerge) return { published: 'opened', number };
  gh('pr', 'merge', String(number), '--squash', '--delete-branch');
  return { published: 'merged', number };
}
