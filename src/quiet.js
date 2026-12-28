import fs from 'node:fs';
import path from 'node:path';
import { MEASURED_PLATFORMS } from './catalog.js';
import { assertReplaceable, load, lockedFile, onlyEdited, realTarget, sha, writeAtomic } from './files.js';
import { addonSwitch, inspect } from './inspect.js';
import { readJournal, saveJournal } from './journal.js';
import { Unreadable } from './json-doc.js';
import { printPlan } from './print.js';

const inside = (file, dir) => !path.relative(dir, file).startsWith('..') && !path.isAbsolute(path.relative(dir, file));

// A link resolves to real paths (on macOS /etc and /var sit under /private), so a company
// location is compared by its real path too.
const real = (location) => {
  try {
    return fs.realpathSync(location);
  } catch {
    return location;
  }
};

/** Company settings and add-on files are never written, even through a link. */
function forbidden(ctx, file) {
  const target = realTarget(file);
  const company = [ctx.managed.claude, ctx.managed.codex, ctx.managed.gemini, ctx.managed.geminiDefaults, ctx.managed.qwen, ctx.managed.qwenDefaults].filter(Boolean);
  if (company.some((location) => inside(target, location) || inside(target, real(location)))) return 'it leads to company settings';
  const plugins = path.join(ctx.claudeDir, 'plugins');
  if (fs.existsSync(plugins) && inside(target, fs.realpathSync(plugins))) return 'it leads into an add-on folder';
  return null;
}

/** What quiet would change and what it leaves alone, from the current state. */
export function plan(ctx, found, { telemetry = false, updates = false }) {
  const groups = new Set(['default', ...(telemetry ? ['telemetry'] : []), ...(updates ? ['updates'] : [])]);
  const planned = [];
  const addons = [];
  const skipped = [];
  // A variable in this shell does not reach a session started elsewhere, so the
  // setting is still written. An unreadable file is reported once, as a whole.
  const settled = ({ state, shellOnly }) => state === 'unknown' || (state === 'off' && !shellOnly);
  for (const item of found.actions) {
    const { action } = item;
    if (!groups.has(action.group)) continue;
    const { note, shellOnly, covered } = item.root;
    // Off through a broader switch is said, since nothing in the item's own key shows it.
    if (covered && !shellOnly) {
      skipped.push(`${action.title}: ${note}`);
    } else if (!settled(item.root)) {
      if (note && !shellOnly) skipped.push(`${action.title}: ${note}`);
      else planned.push(action);
    }
    // A profile that sets the key on again wins over the root, so the key goes there too.
    for (const layer of item.overrides ?? []) {
      planned.push({ ...action, file: layer.file, path: [...layer.prefix, ...action.path], title: `${action.title} (${layer.label})` });
    }
  }
  const taken = new Set();
  for (const item of found.addons) {
    const change = { ...addonSwitch(item), name: item.addon.id };
    // One add-on installed from two marketplaces shares its switch.
    const target = `${change.file} ${change.path.join(' ')}`;
    if (settled(item) || taken.has(target)) continue;
    taken.add(target);
    if (item.note && !item.shellOnly) {
      skipped.push(`${change.title}: ${item.note}`);
      continue;
    }
    if (!change.wholeAddon) planned.push(change);
    else if (item.projectOnly) skipped.push(`${change.title}: installed for a project only, and project settings are not touched`);
    else addons.push({ ...change, sideEffect: 'you lose everything this add-on does, not only the offer' });
  }
  return { planned, addons, skipped };
}

/** Applies the planned changes to the text of each file in memory. */
function prepare(ctx, found, planned) {
  const files = [];
  const refused = [];
  for (const [name, config] of Object.entries(found.files)) {
    const mine = planned.filter((c) => c.file === name);
    if (!mine.length) continue;
    try {
      if (config.error) continue;
      const reason = forbidden(ctx, config.path);
      if (reason) throw new Unreadable(reason);
      assertReplaceable(config.path);
      let { text } = config;
      const changes = [];
      for (const change of mine) {
        const old = config.doc.get(text, change.path);
        const set = config.doc.set(text, change.path, change.raw);
        text = set.text;
        changes.push({
          path: change.path,
          had: Boolean(old),
          oldRaw: old?.raw ?? null,
          newRaw: change.raw,
          value: JSON.parse(change.raw),
          created: set.created,
          sideEffect: change.sideEffect,
          title: change.title,
        });
      }
      if (!onlyEdited(config.doc, config.text, text, changes)) {
        throw new Unreadable('the edit would have changed more than the listed keys');
      }
      files.push({ config, text, changes });
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      refused.push({ path: config.path, reason: error.message });
    }
  }
  return { files, refused };
}

function describe(out, files) {
  for (const { config, changes } of files) {
    out(`\n${config.path}${config.exists ? '' : '  (new file)'}`);
    if (lockedFile(config.path)) out('  Note: this file is read-only. It will be replaced and stay read-only; someone may have locked it on purpose.');
    for (const c of changes) {
      out(`  ${c.title}`);
      out(`    ${c.path.join('.')} = ${c.newRaw}   (now: ${c.had ? c.oldRaw : 'not set'})`);
      if (c.sideEffect) out(`    cost of turning it off: ${c.sideEffect}`);
    }
  }
}

function missingDirs(file) {
  const out = [];
  for (let dir = path.dirname(file); !fs.existsSync(dir); dir = path.dirname(dir)) out.push(dir);
  return out;
}

function unchanged(config) {
  try {
    const now = load(config.path, config.doc);
    return now.exists === config.exists && (!now.exists || now.bytes.equals(config.bytes));
  } catch (error) {
    if (error instanceof Unreadable) return false;
    throw error;
  }
}

export async function quiet(ctx, out, ask, options) {
  if (!MEASURED_PLATFORMS.includes(ctx.platform) && !options.unmeasuredSystem) {
    out(`Nothing changed: the switches were measured on Linux and macOS only. To write them on ${ctx.platform} anyway, add --unmeasured-system.`);
    return 1;
  }
  const found = inspect(ctx);
  if (!Object.values(found.agents).some((a) => a.present)) {
    out('No Claude Code, Codex, Gemini CLI or Qwen Code found. Nothing changed.');
    return 0;
  }
  const { planned, addons, skipped } = plan(ctx, found, options);
  for (const addon of addons) {
    const yes = options.disableAddons
      || (!options.yes && await ask(`Turn off the whole add-on ${addon.name}? You lose everything it does. [y/N] `));
    if (yes) planned.push(addon);
    else skipped.push(`${addon.title}: the whole add-on stays on (--disable-addons turns it off)`);
  }
  const { files, refused } = prepare(ctx, found, planned);
  const used = { claude: found.agents.claude.present, claudeGlobal: found.agents.claude.present, codex: found.agents.codex.present, gemini: found.agents.gemini.present, qwen: found.agents.qwen.present, dak: found.addons.some((a) => a.addon.id === 'data-agent-kit') };
  for (const [name, config] of Object.entries(found.files)) {
    if ((used[name] ?? (name.startsWith('codex-profile:') && used.codex)) && config.error) refused.push({ path: config.path, reason: config.error });
  }

  for (const { path: file, reason } of refused) out(`Refusing to write ${file}: ${reason}.`);
  if (skipped.length) {
    out('Left alone:');
    for (const line of skipped) out(`  ${line}`);
  }
  if (!options.telemetry) out('Telemetry stays as it is (--telemetry turns it off and names what that costs).');
  if (!options.updates) out('Updates stay as they are (--updates turns update checks off and names what that costs).');
  if (!files.length) {
    out('Nothing to change.');
    return refused.length ? 1 : 0;
  }

  out('\nChanges to make:');
  describe(out, files);
  out('');
  if (!options.yes && !(await ask('Write these changes? [y/N] '))) {
    out('Nothing changed.');
    return 1;
  }

  const journal = readJournal(ctx);
  const run = {
    files: files.map(({ config, text, changes }) => ({
      path: path.resolve(config.path),
      existed: config.exists,
      before: config.exists ? config.bytes.toString('base64') : null,
      after: sha(Buffer.from(text)),
      createdDirs: missingDirs(config.path),
      changes: changes.map(({ title, sideEffect, ...kept }) => kept),
    })),
  };
  journal.runs.push(run);
  // Recorded before the first write, so an interrupted run can still be undone.
  saveJournal(ctx, journal);

  let failed = refused.length;
  for (const { config, text } of files) {
    try {
      // The agent may have saved its own settings while the question was open.
      if (!unchanged(config)) throw new Unreadable('it changed while waiting; run quiet again');
      writeAtomic(config.path, text);
      out(`Written: ${config.path}`);
    } catch (error) {
      failed++;
      run.files = run.files.filter((f) => f.path !== config.path);
      saveJournal(ctx, journal);
      out(`Not written: ${config.path}: ${error.message}.`);
    }
  }
  out('Restart running agent sessions for this to apply. "quiet-your-agent undo" puts it back.');
  return failed ? 1 : 0;
}

/** quiet --print: the keys quiet would write now, printed and never written. Add-ons that can only be turned off whole need --disable-addons, since there is no one to ask. */
export function print(ctx, out, options, format) {
  const found = inspect(ctx);
  const { planned, addons, skipped } = plan(ctx, found, options);
  for (const addon of addons) {
    if (options.disableAddons) planned.push(addon);
    else skipped.push(`${addon.title}: the whole add-on stays on (--disable-addons includes it)`);
  }
  printPlan(ctx, { planned, skipped }, format, out);
  return 0;
}
