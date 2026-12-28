// Reads the current state of every action. Nothing here writes.
import fs from 'node:fs';
import path from 'node:path';
import { ACTIONS, ADDONS, AGENTS, commitOf } from './catalog.js';
import { findAgent } from './context.js';
import { load } from './files.js';
import { Unreadable, jsonDoc, withoutComments } from './json-doc.js';
import { tomlDoc } from './toml-doc.js';

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
};

const at = (data, keys) => keys.reduce((node, key) => node?.[key], data);
const truthy = (value) => ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());

function readManaged(ctx) {
  const claude = [path.join(ctx.managed.claude, 'managed-settings.json')];
  try {
    const dropIns = path.join(ctx.managed.claude, 'managed-settings.d');
    claude.push(...fs.readdirSync(dropIns).filter((n) => n.endsWith('.json')).sort().map((n) => path.join(dropIns, n)));
  } catch {
    // No drop-in folder.
  }
  const unreadable = [];
  const read = (file, parse) => {
    try {
      return parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') unreadable.push(file);
      return null;
    }
  };
  const claudeData = claude.map((file) => read(file, (text) => JSON.parse(text.replace(/^\uFEFF/, '')))).filter(Boolean);
  const codexData = ['managed_config.toml', 'requirements.toml']
    .map((name) => read(path.join(ctx.managed.codex, name), (text) => tomlDoc.data(text)))
    .filter(Boolean);
  const geminiData = [ctx.managed.gemini && read(ctx.managed.gemini, (text) => JSON.parse(withoutComments(text).replace(/^\uFEFF/, '')))].filter(Boolean);
  const qwenData = [ctx.managed.qwen && read(ctx.managed.qwen, (text) => JSON.parse(withoutComments(text).replace(/^\uFEFF/, '')))].filter(Boolean);
  const values = (list, keys) => list.map((data) => at(data, keys)).filter((v) => v !== undefined);
  return {
    unreadable,
    claude: (keys) => values(claudeData, keys).at(-1),
    codex: (keys) => values(codexData, keys).at(0),
    gemini: (keys) => values(geminiData, keys).at(-1),
    qwen: (keys) => values(qwenData, keys).at(-1),
  };
}

/** Every table the list reads inside, so a wrong type is found up front. */
const TABLES = {
  claude: ['env', 'enabledPlugins'],
  codex: [...new Set(ACTIONS.filter((a) => a.agent === 'codex' && a.path.length > 1).map((a) => a.path[0]))],
  claudeGlobal: [],
  gemini: [...new Set(ACTIONS.filter((a) => a.agent === 'gemini').map((a) => a.path[0]))],
  qwen: [...new Set(ACTIONS.filter((a) => a.agent === 'qwen').map((a) => a.path[0]))],
  dak: [],
};

function readFiles(ctx) {
  const files = {};
  for (const [name, { path: file, doc, profile }] of Object.entries(ctx.files)) {
    try {
      const loaded = load(file, doc);
      for (const table of loaded.exists ? TABLES[name] ?? TABLES.codex : []) {
        const value = doc.get(loaded.text, [table])?.value;
        if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
          throw new Unreadable(`"${table}" is not ${doc === jsonDoc ? 'an object' : 'a table'}`);
        }
      }
      files[name] = { ...loaded, path: file, doc, profile, data: (keys) => (loaded.exists ? doc.get(loaded.text, keys)?.value : undefined) };
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      files[name] = { path: file, doc, profile, error: error.message, data: () => undefined };
    }
  }
  return files;
}

/**
 * Where a profile can set a switch again, apart from the root of config.toml:
 * the profile config.toml selects (Codex up to 0.133, tables under [profiles])
 * and the profile files (newer Codex, chosen per run with --profile).
 */
function profileLayers(files) {
  const layers = [];
  const selected = files.codex?.data(['profile']);
  if (typeof selected === 'string' && selected) {
    layers.push({ file: 'codex', prefix: ['profiles', selected], label: `profile "${selected}"`, selected: true });
  }
  for (const [name, entry] of Object.entries(files)) {
    if (entry.profile) layers.push({ file: name, prefix: [], label: `${entry.profile}.config.toml`, selected: false, name: entry.profile });
  }
  return layers;
}

/** The layers that set this action's key to something other than off, and what the selected one gives. */
function layered(action, root, layers, files) {
  if (action.agent !== 'codex' || root.note === 'set by your organization' || root.note === 'kept on by your organization') return { ...root, root };
  const off = JSON.parse(action.raw);
  const overrides = [];
  let given = null;
  for (const layer of layers) {
    const file = files[layer.file];
    if (file.error) continue;
    const value = file.data([...layer.prefix, ...action.path]);
    if (value === undefined) continue;
    if (layer.selected) given = { layer, off: value === off };
    if (value !== off) overrides.push(layer);
  }
  let result = { ...root };
  if (given && !given.off) result = { state: 'on', note: `${given.layer.label} sets it on` };
  else if (given && root.state === 'on') result = { state: 'off', note: `by ${given.layer.label}` };
  return { ...result, root, overrides };
}

/** Does a value turn the rule's variable on? An empty value never does. */
const sets = (rule, value) => value !== undefined && String(value) !== ''
  && (rule.values === 'any' || rule.values.includes(String(value).trim().toLowerCase()));

function actionState(ctx, action, files, managed) {
  const file = files[action.file];
  // Company settings are read from settings files, which this file's switches are not part of.
  const managedFile = action.file === 'claude' || action.file === 'codex' || action.file === 'gemini' || action.file === 'qwen';
  const inverse = (value) => (typeof value === 'boolean' ? !value : undefined);
  const aliasPath = action.alias?.split('.');
  const company = managedFile ? managed[action.agent](action.path) ?? (aliasPath && inverse(managed[action.agent](aliasPath))) : undefined;
  const inEnv = action.path[0] === 'env';
  const offValue = (value) => {
    if (action.presence) return String(value ?? '') !== '';
    if (inEnv) return truthy(value);
    return value === JSON.parse(action.raw);
  };
  if (action.forcedBy) {
    const forced = file.data(['env', action.forcedBy]) ?? ctx.env[action.forcedBy];
    if (forced !== undefined && truthy(forced)) return { state: 'on', note: `forced on by ${action.forcedBy}; this switch has no effect` };
  }
  // A broader switch that the agent trial showed to stop what this item does.
  const umbrellas = action.coveredBy ?? [];
  const byCompany = umbrellas.find((rule) => sets(rule, managed.claude(['env', rule.env])));
  if (byCompany) return { state: 'off', note: `set by your organization, through ${byCompany.env}`, covered: true };
  const sibling = action.coveredBySetting;
  if (sibling && company === undefined && managed[action.agent](sibling.path) === sibling.value) {
    return { state: 'off', note: `set by your organization, through ${sibling.path.join('.')}`, covered: true };
  }
  if (company !== undefined) {
    return offValue(company) ? { state: 'off', note: 'set by your organization' } : { state: 'on', note: 'kept on by your organization' };
  }
  if (file.error) return { state: 'unknown', note: `${path.basename(file.path)} cannot be read` };
  const own = file.data(action.path) ?? (aliasPath && inverse(file.data(aliasPath)));
  if (own !== undefined && offValue(own)) return { state: 'off' };
  // A value in the settings env replaces the shell's, so the shell only counts without one.
  if (inEnv && own === undefined && ctx.env[action.path[1]] !== undefined && offValue(ctx.env[action.path[1]])) {
    return { state: 'off', note: 'by a variable in this shell', shellOnly: true };
  }
  // As for the item's own variable, a value in the settings env replaces the shell's.
  // An organization's value for the variable replaces the person's, empty or not.
  const mine = umbrellas.filter((rule) => managed.claude(['env', rule.env]) === undefined);
  const byFile = mine.find((rule) => sets(rule, file.data(['env', rule.env])));
  if (byFile) return { state: 'off', note: `already off through ${byFile.env}`, covered: true };
  const byShell = mine.find((rule) => file.data(['env', rule.env]) === undefined && sets(rule, ctx.env[rule.env]));
  if (byShell) return { state: 'off', note: `already off through ${byShell.env} in this shell`, shellOnly: true, covered: true };
  if (sibling && file.data(sibling.path) === sibling.value) return { state: 'off', note: `already off through ${sibling.path.join('.')}`, covered: true };
  return { state: 'on' };
}

function readAddons(ctx, files, managed) {
  const installed = readJson(path.join(ctx.claudeDir, 'plugins', 'installed_plugins.json'))?.plugins ?? {};
  const found = [];
  for (const addon of ADDONS) {
    for (const key of addon.keys.filter((k) => Object.hasOwn(installed, k))) {
      const records = [installed[key]].flat().filter(Boolean);
      if (!records.length) continue;
      const record = records.find((r) => r.scope === 'user') ?? records[0];
      const version = readJson(path.join(record.installPath ?? '', '.claude-plugin', 'plugin.json'))?.version ?? record.version ?? null;
      found.push({ addon, key, version, sameCommit: record.gitCommitSha === commitOf(addon), projectOnly: !records.some((r) => r.scope === 'user'), ...addonState(ctx, addon, key, files, managed) });
    }
  }
  return found;
}

function addonState(ctx, addon, key, files, managed) {
  const enabled = managed.claude(['enabledPlugins', key]);
  if (enabled === false) return { state: 'off', note: 'turned off by your organization' };
  const { off } = addon;
  const company = (name) => managed.claude(['env', name]);
  const own = (name) => files.claude.data(['env', name]);
  const matches = (value, values) => value !== undefined && values.includes(String(value).trim().toLowerCase());
  const rules = [...(off.type === 'env' ? [{ env: off.env, off: [off.value] }] : []), ...(off.also ?? [])];
  if (rules.some((rule) => matches(company(rule.env), rule.off))) return { state: 'off', note: 'set by your organization' };
  if (off.type === 'env' && company(off.env) !== undefined) return { state: 'on', note: 'kept on by your organization' };
  if (off.type === 'disable' && enabled === true) return { state: 'on', note: 'kept on by your organization' };
  if (files.claude.error) return { state: 'unknown', note: 'settings.json cannot be read' };
  if (enabled !== true && files.claude.data(['enabledPlugins', key]) === false) return { state: 'off', note: 'the add-on is turned off' };

  // The add-on's own switch in a file comes first: once written there is nothing left to do.
  if (off.type === 'env' && matches(own(off.env), [off.value])) return { state: 'off' };
  if (off.type === 'dak' && files.dak.data(['enableTelemetry']) === false) return { state: 'off' };
  // A value in the settings env replaces the shell's.
  const tracked = off.also?.find((rule) => matches(own(rule.env) ?? ctx.env[rule.env], rule.off));
  if (tracked) return { state: 'off', note: 'by DO_NOT_TRACK', shellOnly: own(tracked.env) === undefined };
  if (off.type === 'env' && own(off.env) === undefined && matches(ctx.env[off.env], [off.value])) {
    return { state: 'off', note: 'by a variable in this shell', shellOnly: true };
  }
  if (off.type === 'dak' && files.dak.error) return { state: 'unknown', note: `${files.dak.path} cannot be read` };
  return { state: 'on' };
}

/** The key and value that would turn an add-on off, in the shape of a catalog action. */
export function addonSwitch({ addon, key }) {
  const base = { id: `addon-${addon.id}`, agent: 'addon', title: `${addon.id}: ${addon.title}` };
  const { off } = addon;
  if (off.type === 'env') return { ...base, file: 'claude', path: ['env', off.env], raw: JSON.stringify(off.value) };
  if (off.type === 'dak') return { ...base, file: 'dak', path: ['enableTelemetry'], raw: 'false' };
  return { ...base, file: 'claude', path: ['enabledPlugins', key], raw: 'false', wholeAddon: true };
}

export function inspect(ctx) {
  const files = readFiles(ctx);
  const managed = readManaged(ctx);
  const agents = Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, { ...a, id, ...findAgent(ctx, id, a.command) }]));
  const layers = profileLayers(files);
  const actions = ACTIONS.filter((a) => agents[a.agent].present)
    .map((action) => ({ action, ...layered(action, actionState(ctx, action, files, managed), layers, files) }));
  const addons = agents.claude.present ? readAddons(ctx, files, managed) : [];
  const profile = files.codex.data(['profile']);
  return { agents, files, actions, addons, profile, layers, unreadableCompany: managed.unreadable };
}
