// Reads the current state of every action. Nothing here writes.
import fs from 'node:fs';
import path from 'node:path';
import { ACTIONS, ADDONS, AGENTS, commitOf } from './catalog.js';
import { findAgent } from './context.js';
import { load } from './files.js';
import { Unreadable, jsonDoc } from './json-doc.js';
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
  const values = (list, keys) => list.map((data) => at(data, keys)).filter((v) => v !== undefined);
  return {
    unreadable,
    claude: (keys) => values(claudeData, keys).at(-1),
    codex: (keys) => values(codexData, keys).at(0),
  };
}

/** Every table the list reads inside, so a wrong type is found up front. */
const TABLES = {
  claude: ['env', 'enabledPlugins'],
  codex: [...new Set(ACTIONS.filter((a) => a.agent === 'codex' && a.path.length > 1).map((a) => a.path[0]))],
  claudeGlobal: [],
  dak: [],
};

function readFiles(ctx) {
  const files = {};
  for (const [name, { path: file, doc }] of Object.entries(ctx.files)) {
    try {
      const loaded = load(file, doc);
      for (const table of loaded.exists ? TABLES[name] : []) {
        const value = doc.get(loaded.text, [table])?.value;
        if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
          throw new Unreadable(`"${table}" is not ${doc === jsonDoc ? 'an object' : 'a table'}`);
        }
      }
      files[name] = { ...loaded, path: file, doc, data: (keys) => (loaded.exists ? doc.get(loaded.text, keys)?.value : undefined) };
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      files[name] = { path: file, doc, error: error.message, data: () => undefined };
    }
  }
  return files;
}

function actionState(ctx, action, files, managed) {
  const file = files[action.file];
  // Company settings are read from settings files, which this file's switches are not part of.
  const company = action.file === 'claude' || action.file === 'codex' ? managed[action.agent](action.path) : undefined;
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
  if (company !== undefined) {
    return offValue(company) ? { state: 'off', note: 'set by your organization' } : { state: 'on', note: 'kept on by your organization' };
  }
  if (file.error) return { state: 'unknown', note: `${path.basename(file.path)} cannot be read` };
  const own = file.data(action.path);
  if (own !== undefined && offValue(own)) return { state: 'off' };
  // A value in the settings env replaces the shell's, so the shell only counts without one.
  if (inEnv && own === undefined && ctx.env[action.path[1]] !== undefined && offValue(ctx.env[action.path[1]])) {
    return { state: 'off', note: 'by a variable in this shell', shellOnly: true };
  }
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
  const actions = ACTIONS.filter((a) => agents[a.agent].present).map((action) => ({ action, ...actionState(ctx, action, files, managed) }));
  const addons = agents.claude.present ? readAddons(ctx, files, managed) : [];
  const profile = files.codex.data(['profile']);
  return { agents, files, actions, addons, profile, unreadableCompany: managed.unreadable };
}
