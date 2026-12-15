// Puts a result where the project keeps it: a pull request from the agent's own
// branch, which a person merges. The default branch takes changes only through a
// pull request whose test checks passed, so the watch never pushes there or merges.
import { execFileSync } from 'node:child_process';
import { body, marker, title } from './report.js';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
const FILES = ['src/list.json', 'watch/state'];

/**
 * The workflows a pull request changing src/list.json runs. GitHub starts no workflow
 * for a push or pull request made with the workflow token, except a manual start, so
 * the watch starts them on its branch; their checks land on the pull request's head.
 * watch.yml is left out: started by hand it runs the daily check again.
 */
export const CHECKS = ['test.yml', 'trial.yml'];

// One branch, and so one pull request, per agent and release channel: the stable channel's
// check must not replace the latest version's pull request from the same run.
const branchOf = (agent, channel) => `watch/${agent}${channel ? `-${channel}` : ''}`;

/** The version a still-open proposal for this agent and channel is about, or null. */
export function openProposal(agent, channel) {
  const [pr] = JSON.parse(gh('pr', 'list', '--head', branchOf(agent, channel), '--state', 'open', '--json', 'number,body'));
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
  const head = branchOf(result.agent, result.channel);
  git('checkout', '-B', head);
  if (!commit(message)) return { published: 'nothing to commit' };
  // The branch always restarts from the default branch, so a newer check replaces an unmerged one.
  git('push', '--force', 'origin', head);
  const existing = openProposal(result.agent, result.channel);
  const text = body(result);
  if (existing) gh('pr', 'edit', String(existing.number), '--title', message, '--body', text);
  else gh('pr', 'create', '--head', head, '--base', branch, '--title', message, '--body', text);
  for (const workflow of CHECKS) gh('workflow', 'run', workflow, '--ref', head);
  const { number } = openProposal(result.agent, result.channel);
  return { published: existing ? 'updated' : 'opened', number };
}
