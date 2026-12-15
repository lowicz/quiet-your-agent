// Puts a result where the project keeps it: a pull request from the agent's own
// branch, which a person merges. The default branch takes changes only through a
// pull request whose test checks passed, so the watch never pushes there. It never merges
// itself either; the one thing it does is ask GitHub to merge an add-on move that behaves
// the same once those checks pass.
import { execFileSync } from 'node:child_process';
import { body as addonBody, issueBody, issueTitle, marker as addonMarker, title as addonTitle } from './addons.js';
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

const branchOfAddon = (id) => `watch/addon-${id}`;

/** The still-open pull request of an add-on's branch, with the commit it is about. */
export function openAddonProposal(id) {
  const [pr] = JSON.parse(gh('pr', 'list', '--head', branchOfAddon(id), '--state', 'open', '--json', 'number,body'));
  if (!pr) return null;
  return { number: pr.number, sha: new RegExp(addonMarker(id, '(\\S+?)')).exec(pr.body ?? '')?.[1] ?? null };
}

/**
 * A pull request for one add-on moved to a new commit. One whose behavior is the same is set to
 * merge by itself once its checks pass (GitHub's own auto-merge, so the default branch's rules
 * still decide); any other is left for a person.
 */
export function publishAddon(r, { base = 'main' } = {}) {
  const head = branchOfAddon(r.id);
  const open = openAddonProposal(r.id);
  // A move already proposed must leave nothing behind in the working copy for the next add-on's commit.
  if (open?.sha === r.to) {
    git('checkout', '--', 'src', 'docs', 'test/fixtures');
    return { published: `already proposed (#${open.number})` };
  }
  const message = addonTitle(r);
  git('checkout', '-B', head);
  git('add', 'src', 'docs', 'test/fixtures');
  if (!git('status', '--porcelain')) return { published: 'nothing to commit' };
  git('-c', 'user.name=quiet-your-agent watch', '-c', 'user.email=watch@users.noreply.github.com', 'commit', '-m', message);
  git('push', '--force', 'origin', head);
  const text = addonBody(r);
  if (open) gh('pr', 'edit', String(open.number), '--title', message, '--body', text);
  else gh('pr', 'create', '--head', head, '--base', base, '--title', message, '--body', text);
  for (const workflow of CHECKS) gh('workflow', 'run', workflow, '--ref', head);
  const { number } = openAddonProposal(r.id);
  if (!r.routine) {
    // GitHub keeps auto-merge through a push, so an earlier same-behavior version must lose it.
    try { gh('pr', 'merge', String(number), '--disable-auto'); } catch { /* it was not on */ }
    return { published: `opened #${number} for a person` };
  }
  try {
    gh('pr', 'merge', String(number), '--auto', '--squash');
    return { published: `opened #${number}, merges when its checks pass` };
  } catch (error) {
    gh('pr', 'edit', String(number), '--body', addonBody(r, { autoMerge: false }));
    return { published: `opened #${number}; auto-merge is not available (${String(error.message).split('\n')[0]}), so a person merges it` };
  }
}

/** An issue for an add-on the catalog dropped or moved elsewhere; one open issue per add-on. */
export function reportMissing(r) {
  const heading = issueTitle(r);
  const found = JSON.parse(gh('issue', 'list', '--state', 'open', '--search', `"${heading}" in:title`, '--json', 'number,title'));
  if (found.some((i) => i.title === heading)) return `issue #${found.find((i) => i.title === heading).number} is open`;
  const url = gh('issue', 'create', '--title', heading, '--body', issueBody(r));
  return `opened ${url}`;
}
