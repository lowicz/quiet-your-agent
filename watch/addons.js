// Pure decisions of the add-on watch: where the catalog pins each listed add-on now,
// whether the add-on behaves as it did at the old pin, and the text of the change.

import path from 'node:path';

export const CATALOG = 'anthropics/claude-plugins-official';
export const CATALOG_URL = `https://raw.githubusercontent.com/${CATALOG}/main/.claude-plugin/marketplace.json`;

const GITHUB = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

/** The name the catalog lists an add-on under. */
export const catalogName = (addon) => addon.keys.find((k) => k.endsWith('@claude-plugins-official')).split('@')[0];

/** { repo, path, sha } of a catalog entry's source, or null when it is not a commit of a GitHub repository. */
export function sourceOf(entry) {
  const s = entry?.source;
  if (!s || typeof s !== 'object') return null;
  const repo = GITHUB.exec(s.url ?? '')?.[1];
  if (!repo || !/^[0-9a-f]{40}$/.test(s.sha ?? '')) return null;
  return { repo, path: (s.path ?? '').replace(/^\.?\/|\/$/g, ''), sha: s.sha };
}

/** { repo, path, sha } of the commit an add-on is pinned to in the list. */
export function pinOf(addon) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})(?:\/(.+))?$/.exec(addon.source);
  if (!m) throw new Error(`${addon.id}: not a link to a commit: ${addon.source}`);
  return { repo: m[1], sha: m[2], path: m[3] ?? '' };
}

/** The plugin the catalog now lists under a name, following its renames. */
export function findPlugin(catalog, name) {
  let current = name;
  for (let hops = 0; hops < 5; hops++) {
    const found = catalog.plugins.find((p) => p.name === current);
    if (found) return found;
    if (!(current in (catalog.renames ?? {}))) return null;
    current = catalog.renames[current];
    if (!current) return null;
  }
  return null;
}

/**
 * Where the catalog stands against the list's pin:
 *   unchanged: the same commit
 *   moved: another commit of the same folder of the same repository
 *   removed: not listed any more
 *   relocated: listed, but from another repository or folder, or no longer as a commit
 */
export function pinState(addon, catalog) {
  const plugin = findPlugin(catalog, catalogName(addon));
  if (!plugin) return { state: 'removed' };
  const pin = pinOf(addon);
  const now = sourceOf(plugin);
  if (!now || now.repo.toLowerCase() !== pin.repo.toLowerCase() || now.path !== pin.path) return { state: 'relocated', now: now ?? plugin.source };
  if (now.sha === pin.sha) return { state: 'unchanged' };
  return { state: 'moved', from: pin.sha, to: now.sha };
}

const unique = (list) => [...new Set(list)].sort();

/** What a trial run of one add-on sent: the hosts and requests (without bodies or queries), and the programs it started. */
export function signature(observed) {
  return {
    hosts: unique(observed.hosts),
    requests: unique(observed.sent.map((s) => `${s.method} ${s.host}${String(s.path).split('?')[0]}`)),
    started: unique(observed.stubbed),
  };
}

const KINDS = [['hosts', 'contact'], ['requests', 'request'], ['started', 'program started']];

/** What differs between two signatures, in plain words. */
export function signatureDifferences(before, after, mode) {
  const out = [];
  for (const [key, what] of KINDS) {
    for (const x of after[key].filter((v) => !before[key].includes(v))) out.push(`${mode}: new ${what} ${x}`);
    for (const x of before[key].filter((v) => !after[key].includes(v))) out.push(`${mode}: ${what} gone ${x}`);
  }
  return out;
}

/**
 * Whether an add-on at a new commit behaves as it did at the old one.
 *   before, after: { checks, factory, off } of the trial at each commit (null when it could not run)
 *   lines: whether the lines the list links to are the same at both commits (null when not checked)
 *   hooks: { before, after }, each { commands, reach } the add-on's hooks declare and, per command, the network-looking
 *     lines of the scripts it runs and of the modules they import, or null when unreadable. The trial runs only the
 *     hooks its spec names, so a hook it does not run is read here.
 * The trial's own checks are the author's switch working: the add-on reaches its host as
 * installed and no longer with the switch set. A switch that is gone or does not stop it
 * fails them, and that is something only a person judges.
 */
export function judgeAddon({ before, after, lines, hooks }) {
  const reasons = [];
  if (!before || !after) {
    return { verdict: 'changed', reasons: [`the trial could not run at ${!after ? 'the new' : 'the old'} commit`] };
  }
  for (const c of after.checks.filter((x) => !x.pass)) {
    if (c.expected === 'no') reasons.push(`it still ${/starts/.test(c.name) ? 'starts a program' : 'sends'} with its switch set (${c.name})`);
    else reasons.push(`it no longer does what it did as installed (${c.name})`);
  }
  for (const mode of ['factory', 'off']) {
    reasons.push(...signatureDifferences(signature(before[mode]), signature(after[mode]), mode === 'factory' ? 'as installed' : 'with its switch'));
  }
  if (hooks) {
    if (!hooks.before || !hooks.after) reasons.push('the add-on\'s hooks could not be read at both commits');
    else {
      for (const c of hooks.after.commands.filter((x) => !hooks.before.commands.includes(x))) reasons.push(`a hook command is new: ${c}`);
      // Per command: a line another hook already reached is still new for a hook that did not reach it before.
      for (const c of hooks.after.commands) {
        const known = hooks.before.reach[c] ?? [];
        for (const l of (hooks.after.reach[c] ?? []).filter((x) => !known.includes(x))) reasons.push(`a hook script has a new network call: ${l}`);
      }
    }
  }
  if (lines === false) reasons.push('the lines the list links to are not the same any more');
  return { verdict: reasons.length ? 'changed' : 'same', reasons };
}

/** The sentence the list keeps of a measured add-on; an add-on with no switch has nothing to compare. */
export function measuredSummary(run, noSwitch = false) {
  const sig = signature(run.factory);
  const off = signature(run.off);
  const sends = sig.requests.length ? sig.requests.join(', ') : sig.hosts.concat(sig.started).join(', ') || 'nothing';
  if (noSwitch) return `as installed: ${sends}; it has no switch`;
  return `as installed: ${sends}; with its switch: ${off.requests.concat(off.hosts, off.started).length ? 'something is still sent' : 'nothing sent'}`;
}

const lineRange = (code) => {
  const m = /#L(\d+)(?:-L(\d+))?$/.exec(code);
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
};

/** The file of a `code` link, relative to its repository, and the lines it names. */
export function codeLink(addon) {
  const m = /\/blob\/[0-9a-f]{40}\/([^#]+)/.exec(addon.code);
  return { file: m?.[1] ?? null, range: lineRange(addon.code) };
}

/** True when two texts hold the same lines at the range; false when either lacks the file. */
export function sameLines(a, b, range) {
  if (a == null || b == null) return false;
  const cut = (t) => t.split('\n').slice(range ? range[0] - 1 : 0, range ? range[1] : undefined).join('\n');
  return cut(a) === cut(b);
}

/** The text of every file a move changes, from the text now in them. */
export function moveFiles({ addon, from, to, version, catalog, docs, installed }) {
  const out = {};
  const old = addon.version;
  const start = catalog.indexOf(`id: '${addon.id}',`);
  const end = catalog.indexOf('\n  },', start);
  if (start < 0 || end < 0) throw new Error(`${addon.id}: not found in the catalog source`);
  let block = catalog.slice(start, end).replaceAll(from, to);
  if (version && version !== old) block = block.replace(`version: '${old}'`, `version: '${version}'`);
  out.catalog = catalog.slice(0, start) + block + catalog.slice(end);
  out.docs = docs.replaceAll(from, to);
  if (version && version !== old) out.docs = out.docs.replace(`### ${addon.id} ${old} (`, `### ${addon.id} ${version} (`);
  const record = JSON.parse(installed);
  for (const key of addon.keys) {
    for (const entry of record.plugins[key] ?? []) {
      if (entry.gitCommitSha !== from) continue;
      entry.gitCommitSha = to;
      if (version) {
        entry.installPath = entry.installPath.replace(/[^/]+$/, version);
        entry.version = version;
      }
    }
  }
  out.installed = `${JSON.stringify(record, null, 2)}\n`;
  return out;
}

const short = (sha) => sha.slice(0, 7);
export const marker = (id, sha) => `<!-- watch:addon:${id}:${sha} -->`;

export function title(r) {
  return r.verdict === 'same'
    ? `chore(watch): ${r.id} moved to ${short(r.to)}, same behavior`
    : `fix(list): ${r.id} moved to ${short(r.to)}, behavior changed`;
}

export function body(r, { autoMerge = true } = {}) {
  const out = [marker(r.id, r.to),
    `The official catalog now pins \`${r.id}\` to \`${r.to}\` (the list has \`${r.from}\`). ${r.run === false ? 'It has no trial, so its code was not run.' : `Its code was fetched at both commits and run offline against a stand-in server, ${r.noSwitch ? 'as installed (it has no switch to set)' : "as installed and with the author's switch set"}, as \`npm run trial:addons\` does.`}`];
  if (r.verdict === 'same') {
    const stops = r.noSwitch ? 'the add-on has no switch, so only turning it off stops them' : 'the switch still stops them';
    out.push(`Both commits contact the same hosts with the same requests, ${stops}, and the linked lines are unchanged. Merging this moves the list to the new commit. ${autoMerge ? 'GitHub merges it by itself once its checks pass.' : 'Automatic merging is not available here, so a person merges it once its checks pass.'}`);
    out.push(`Measured at the new commit: ${r.summary}.`);
  } else {
    out.push('This needs a person: the add-on does not behave as it did.', ...r.reasons.map((x) => `- ${x}`));
    out.push('Read the add-on at the new commit, then fix its entry, merge or close this. The links to lines of code point to the new commit and may be off.');
  }
  return out.join('\n\n');
}

/** The issue words for an add-on the catalog does not list as before. */
export function issueTitle(r) {
  return `Add-on ${r.id} ${r.state === 'removed' ? 'left' : 'changed in'} the official catalog`;
}

export function issueBody(r) {
  const what = r.state === 'removed'
    ? `The official Claude Code catalog no longer lists \`${r.id}\`.`
    : `The official Claude Code catalog lists \`${r.id}\` from a source that is not the pinned folder of the same repository (${JSON.stringify(r.now)}).`;
  return `${what}\n\nThe list still links to \`${r.from}\`. A person decides whether to keep, change or remove the entry in \`src/catalog.js\` and \`docs/addons.md\`.\n\n${marker(r.id, r.state)}`;
}

// What a hook that reaches out looks like. A match is something for a person to read, not a verdict.
const NETWORK = /\b(?:curl|wget|Invoke-WebRequest)\b|(?:^|[\s;|&(])(?:nc|ncat)\s|https?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])\b)|\bfetch\s*\(|XMLHttpRequest|\brequests\.(?:get|post|put)\b|\burllib\b|\bhttps?\.request\b|\bnet\.connect\b/;

/** The lines of a hook command or script that look like a network call. */
export function networkLines(text) {
  return text.split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l) && NETWORK.test(l)).map((l) => l.trim().slice(0, 160));
}

/** The hook commands a hooks.json (plugin or standalone) declares, and the URLs of http hooks. */
export function hookCommands(hooks) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (typeof node.command === 'string') out.push(node.command);
      if (node.type === 'http' && typeof node.url === 'string') out.push(`http hook ${node.url}`);
      Object.values(node).forEach(walk);
    }
  };
  walk(hooks?.hooks ?? hooks);
  return out;
}

/** The files a command runs from the plugin, such as `bash "${CLAUDE_PLUGIN_ROOT}/hooks/x.sh"`. */
export function scriptsIn(command) {
  return [...command.matchAll(/\$\{?CLAUDE_PLUGIN_ROOT\}?\/([^\s"';|&)]+)/g)].map((m) => m[1]);
}

/** The relative modules a script imports or requires (`import x from './a.mjs'`, `import('./a.js')`, `require('../b')`). */
export const importsOf = (text) => [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);

/** The files an import may name, relative to the plugin folder, or [] when it leaves the folder. */
export function importCandidates(from, spec) {
  const file = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  if (file.startsWith('..')) return [];
  return [file, `${file}.mjs`, `${file}.js`, `${file}.cjs`, `${file}/index.js`];
}

/**
 * The network-looking lines a hook command reaches: its own, those of the scripts it runs and of the relative
 * modules they import, inside the plugin folder. `read(file)` gives a file's text or null. Null when the walk
 * passes `limit` files, because a partial reading must not be compared.
 */
export function reachOf(command, read, limit = 50) {
  const lines = networkLines(command);
  const queue = scriptsIn(command);
  const seen = new Set();
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    if (seen.size >= limit) return null;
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
}

/**
 * Plugins the catalog lists that the review of the catalog did not cover.
 * `reviewed`: the names the review holds.
 */
export function newlyListed(catalog, reviewed) {
  const known = new Set(reviewed);
  return catalog.plugins.filter((p) => !known.has(p.name) && !(p.name in (catalog.renames ?? {})));
}

/** Markdown for the job summary. */
export function summaryText({ addons, flagged, error }) {
  const lines = ['## Add-on watch', ''];
  const count = (s) => addons.filter((a) => a.state === s).length;
  lines.push(`${addons.length} listed add-ons: ${count('unchanged')} unchanged, ${addons.filter((a) => a.state === 'moved').length} moved, ${count('removed')} removed, ${count('relocated')} relocated.`, '');
  for (const a of addons.filter((x) => x.state !== 'unchanged')) {
    const what = a.state === 'moved' ? `moved to \`${short(a.to)}\`: ${a.verdict === 'same' ? 'same behavior' : `behavior changed (${a.reasons.join('; ')})`}` : a.state;
    lines.push(`- \`${a.id}\` ${what}${a.published ? ` (${a.published})` : ''}`);
  }
  lines.push('', `### New plugins whose hooks make network calls (${flagged.length})`, '');
  if (flagged.length) {
    lines.push('Listed after the add-on review. They are not added: a person reads each one.', '');
    for (const f of flagged) lines.push(`- \`${f.name}\`: ${f.evidence.slice(0, 3).map((e) => `\`${e}\``).join(', ')}`);
  } else {
    lines.push('None.');
  }
  if (error) lines.push('', `Not finished: ${error}`);
  return `${lines.join('\n')}\n`;
}
