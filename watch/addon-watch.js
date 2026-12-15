#!/usr/bin/env node
// Keeps the add-ons of the list current. The official Claude Code catalog pins each add-on
// to a commit; when it moves one, this runs the add-on's trial (test/trial/addons.js) at the
// old and the new commit and proposes the move in a pull request. A move that behaves the
// same merges on its own once its checks pass; anything else is left for a person.
//
//   node watch/addon-watch.js [--marketplace FILE|URL] [--only ID] [--results DIR] [--publish | --write]
// Without --publish or --write it only reports (a dry run); --write changes the working copy, for a look at the result.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDONS } from '../src/catalog.js';
import { SPECS } from '../test/trial/addon-specs.js';
import { fetchPinned, readFileAt } from '../test/trial/fetch.js';
import {
  CATALOG_URL, codeLink, hookCommands, importCandidates, importsOf, judgeAddon, measuredSummary, moveFiles, networkLines, newlyListed, pinOf, pinState, sameLines,
  scriptsIn, sourceOf, summaryText,
} from './addons.js';
import { openAddonProposal, publishAddon, reportMissing } from './publish.js';
import { LIST, readJson, writeJson } from './state.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const today = () => new Date().toISOString().slice(0, 10);
const FILES = { catalog: 'src/catalog.js', docs: 'docs/addons.md', installed: 'test/fixtures/installed_plugins.json' };
// Plugins whose own hooks are read when they are new to the catalog; more than this is a sign the review list is stale.
const MOST_FLAGGED_READS = 40;

/**
 * Decides what to do about every listed add-on. All outside reads come in through `deps`:
 *   trial(id, sha): { checks, factory, off } or null    readFile({ repo, sha, file }): text or null
 *   hooks(plugin): lines of its hooks that look like network calls
 *   hookReading({ repo, sha, path }): { commands, reach } of the add-on's hooks at a commit, or null
 */
export async function watchAddons({ catalog, reviewed, deps, only, addons = ADDONS }) {
  const out = [];
  for (const addon of addons.filter((a) => !only || a.id === only)) {
    const now = pinState(addon, catalog);
    const r = { id: addon.id, ...now };
    if (now.state === 'moved') Object.assign(r, await examineMove(addon, now, deps));
    else if (now.state !== 'unchanged') Object.assign(r, { from: pinOf(addon).sha });
    out.push(r);
  }
  const flagged = [];
  const fresh = newlyListed(catalog, reviewed).filter((p) => sourceOf(p));
  for (const plugin of fresh.slice(0, MOST_FLAGGED_READS)) {
    const evidence = await deps.hooks(plugin);
    if (evidence.length) flagged.push({ name: plugin.name, evidence });
  }
  return { addons: out, flagged, unread: Math.max(0, fresh.length - MOST_FLAGGED_READS) };
}

async function examineMove(addon, { from, to }, deps) {
  const spec = SPECS[addon.id];
  if (!spec) {
    return { from, to, verdict: 'changed', reasons: [`${addon.id} was read in its code, not run, so only a person can tell whether it behaves as before`], routine: false, run: false };
  }
  const pin = pinOf(addon);
  const before = await deps.trial(addon.id, from);
  const after = await deps.trial(addon.id, to);
  const { file, range } = codeLink(addon);
  const lines = file ? sameLines(await deps.readFile({ repo: pin.repo, sha: from, file }), await deps.readFile({ repo: pin.repo, sha: to, file }), range) : null;
  const where = { repo: pin.repo, path: pin.path };
  const hooks = { before: await deps.hookReading({ ...where, sha: from }), after: await deps.hookReading({ ...where, sha: to }) };
  const judged = judgeAddon({ before, after, lines, hooks });
  const manifest = await deps.readFile({ repo: pin.repo, sha: to, file: `${pin.path ? `${pin.path}/` : ''}.claude-plugin/plugin.json` });
  let version = null;
  try { version = manifest ? JSON.parse(manifest).version ?? null : null; } catch { /* a manifest that does not parse keeps the listed version */ }
  return { from, to, ...judged, routine: judged.verdict === 'same', version, summary: after ? measuredSummary(after, spec.noSwitch) : null, noSwitch: Boolean(spec.noSwitch) };
}

/** Writes the files of one move into the working copy. */
function apply(addon, r) {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const next = moveFiles({ addon, from: r.from, to: r.to, version: r.version, catalog: read(FILES.catalog), docs: read(FILES.docs), installed: read(FILES.installed) });
  for (const [key, file] of Object.entries(FILES)) fs.writeFileSync(path.join(root, file), next[key]);
  const list = readJson(LIST);
  list.addons = { ...list.addons, [addon.id]: { sha: r.to, date: today(), summary: r.verdict === 'same' ? r.summary : `changed: ${r.reasons.join('; ')}` } };
  writeJson(LIST, list);
}

function realDeps(tmp, results) {
  return {
    trial(id, sha) {
      const dir = path.join(results, 'trial', `${id}-${sha.slice(0, 7)}`);
      fs.rmSync(dir, { recursive: true, force: true });
      spawnSync(process.execPath, [path.join(root, 'test/trial/addons.js'), id], {
        encoding: 'utf8', timeout: 15 * 60 * 1000, stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...process.env, QYA_ADDON_PINS: JSON.stringify({ [id]: sha }), QYA_TRIAL_RESULTS: dir },
      });
      try {
        const summary = JSON.parse(fs.readFileSync(path.join(dir, 'addons.json'), 'utf8'));
        return summary.runs[id] ? { checks: summary.checks, factory: summary.runs[id].factory, off: summary.runs[id].off } : null;
      } catch {
        return null;
      }
    },
    readFile: ({ repo, sha, file }) => {
      try { return readFileAt(tmp, { repo, sha, file }); } catch { return null; }
    },
    hookReading({ repo, sha, path: sub }) {
      const dir = fs.mkdtempSync(path.join(tmp, 'hooks-'));
      try {
        fetchPinned(dir, { repo, sha, sparse: sub ? [`/${sub}/`] : [] });
      } catch {
        return null;
      }
      const base = path.join(dir, sub);
      const read = (f) => { try { return fs.readFileSync(path.join(base, f), 'utf8'); } catch { return null; } };
      const json = (f) => { try { return JSON.parse(read(f)); } catch { return null; } };
      const manifest = json('.claude-plugin/plugin.json');
      const declared = typeof manifest?.hooks === 'string' ? [json(manifest.hooks)] : [manifest?.hooks];
      const hooks = [...declared, json('hooks/hooks.json'), json('.claude-plugin/hooks.json'), json('hooks.json')].filter(Boolean);
      const commands = [...new Set(hooks.flatMap(hookCommands))];
      // The script a hook runs often imports the module that sends: follow relative imports inside the plugin folder.
      const reachOf = (command) => {
        const seen = new Set();
        const lines = networkLines(command);
        const queue = scriptsIn(command);
        while (queue.length && seen.size < 50) {
          const file = queue.shift();
          if (seen.has(file)) continue;
          seen.add(file);
          const text = read(file);
          if (text == null) continue;
          lines.push(...networkLines(text));
          for (const spec of importsOf(text)) {
            const found = importCandidates(file, spec).find((f) => read(f) != null);
            if (found) queue.push(found);
          }
        }
        return [...new Set(lines)];
      };
      return { commands, reach: Object.fromEntries(commands.map((c) => [c, reachOf(c)])) };
    },
    hooks(plugin) {
      const source = sourceOf(plugin);
      const reading = this.hookReading({ repo: source.repo, sha: source.sha, path: source.path });
      return [...new Set(Object.values(reading?.reach ?? {}).flat())];
    },
  };
}

async function loadCatalog(from) {
  if (from && !/^https?:/.test(from)) return JSON.parse(fs.readFileSync(from, 'utf8'));
  const response = await fetch(from || CATALOG_URL);
  if (!response.ok) throw new Error(`the catalog answered ${response.status}`);
  return response.json();
}

function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const name = argv[i].slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    out[name] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}

async function main() {
  const opt = options(process.argv.slice(2));
  if (opt.publish && opt.write) throw new Error('--publish and --write exclude each other');
  if (process.platform !== 'linux') {
    console.log('skipped: the add-on trial needs Linux network namespaces');
    return;
  }
  const cache = process.env.QYA_TRIAL_WORK || path.join(os.homedir(), '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cache, 'qya-addon-watch-'));
  const results = path.resolve(opt.results ?? path.join(tmp, 'results'));
  fs.mkdirSync(results, { recursive: true });
  try {
    const catalog = await loadCatalog(opt.marketplace);
    const reviewed = readJson(new URL('../docs/addons-review.json', import.meta.url)).plugins.map((p) => p.name);
    const found = await watchAddons({ catalog, reviewed, deps: realDeps(tmp, results), only: opt.only });
    const failures = opt.publish ? await publishAll(found) : [];
    if (opt.write) for (const r of found.addons.filter((x) => x.state === 'moved')) apply(ADDONS.find((a) => a.id === r.id), r);
    const text = summaryText({ ...found, error: failures.length ? failures.join('; ') : null });
    console.log(JSON.stringify(found, null, 2));
    fs.writeFileSync(path.join(results, 'result.json'), `${JSON.stringify(found, null, 2)}\n`);
    fs.writeFileSync(path.join(results, 'summary.md'), text);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    if (found.unread) console.log(`${found.unread} newly listed plugins were not read: the review list is out of date`);
    if (failures.length) {
      console.error(`not finished: ${failures.join('; ')}`);
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * One pull request per moved add-on, each from a clean default branch; an issue for one the catalog dropped.
 * A failure for one add-on is kept and the others go on. Returns the failures.
 */
async function publishAll(found) {
  const base = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  // The runner starts clean, and -f below clears what an earlier step left there; a person's own edits are never discarded.
  if (!process.env.GITHUB_ACTIONS && spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).stdout.trim()) {
    throw new Error('--publish needs a clean working copy: commit or stash your changes first');
  }
  const failures = [];
  for (const r of found.addons) {
    try {
      if (r.state === 'moved') {
        // -f drops what an earlier add-on left in the working copy.
        spawnSync('git', ['checkout', '-q', '-f', base], { cwd: root });
        // As the agent watch does, look for an open proposal before writing anything.
        const open = openAddonProposal(r.id);
        if (open?.sha === r.to) {
          r.published = `already proposed (#${open.number})`;
          continue;
        }
        apply(ADDONS.find((a) => a.id === r.id), r);
        r.published = publishAddon(r, { base }).published;
      } else if (r.state === 'removed' || r.state === 'relocated') {
        r.published = reportMissing(r);
      }
    } catch (error) {
      r.published = `failed: ${String(error.message).split('\n')[0]}`;
      failures.push(`${r.id}: ${r.published}`);
    }
  }
  spawnSync('git', ['checkout', '-q', '-f', base], { cwd: root });
  return failures;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
