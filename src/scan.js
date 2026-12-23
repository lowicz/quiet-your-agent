import fs from 'node:fs';
import path from 'node:path';
import { ADDONS, AGENTS, DATE, MEASURED_PLATFORMS, NO_SWITCH, addonDate, checkedVersions } from './catalog.js';
import { sha, writeAtomic } from './files.js';
import { ensureStateDir } from './journal.js';
import { failing, report } from './report.js';
import { addonSwitch, inspect } from './inspect.js';
import { Unreadable } from './json-doc.js';

const GROUP_NOTE = { telemetry: '  [only with --telemetry]', updates: '  [only with --updates]' };
const show = (keys, raw) => `${keys.join('.')} = ${raw}`;
const mark = (state) => `[${state}]`.padEnd(9);

function statePath(ctx) {
  return path.join(ctx.stateDir, `last-scan-${sha(`${ctx.claudeDir}\n${ctx.codexDir}`).slice(0, 16)}.json`);
}

function snapshot(found) {
  const items = {};
  for (const { action, state } of found.actions) items[action.id] = { title: action.title, state };
  for (const { addon, state, version } of found.addons) items[`addon-${addon.id}`] = { title: `add-on ${addon.id}`, state, version };
  for (const a of Object.values(found.agents)) if (a.present) items[`agent-${a.id}`] = { title: a.name, version: a.version };
  return { items };
}

export function changes(before, after) {
  const out = [];
  for (const [id, now] of Object.entries(after.items)) {
    const then = before.items[id];
    if (!then) {
      out.push(`new: ${now.title}${now.state ? ` (${now.state})` : ''}`);
      continue;
    }
    if (now.version !== then.version) out.push(`updated: ${now.title} ${then.version ?? 'unknown'} -> ${now.version ?? 'unknown'}`);
    if (now.state !== then.state) out.push(`changed: ${now.title} was ${then.state}, now ${now.state}`);
  }
  for (const [id, then] of Object.entries(before.items)) if (!after.items[id]) out.push(`gone: ${then.title}`);
  return out;
}

const atLeast = (version, [major, minor, patch]) => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')?.slice(1).map(Number);
  if (!parts) return false;
  return parts[0] !== major ? parts[0] > major : parts[1] !== minor ? parts[1] > minor : parts[2] >= patch;
};

function profileNotes(found, agent, out) {
  const selected = found.layers.find((l) => l.selected);
  if (selected) {
    out(`  note: config.toml selects ${selected.label}; the states above are the ones it gives`);
    out(atLeast(agent.version, [0, 134, 0])
      ? `  warning: this Codex refuses to start while config.toml has profile = "${found.profile}". Move its settings to ${found.profile}.config.toml and start with --profile ${found.profile}`
      : '  note: Codex 0.134 and later refuse a profile selected in config.toml; they read <name>.config.toml with --profile <name>');
  }
  const files = found.layers.filter((l) => !l.selected);
  if (files.length) out(`  note: ${files.map((l) => l.label).join(', ')} ${files.length > 1 ? 'override' : 'overrides'} config.toml for the runs that start with --profile`);
}

export function scan(ctx, out) {
  const found = inspect(ctx);
  if (!MEASURED_PLATFORMS.includes(ctx.platform)) {
    out(`Note: measured on Linux and macOS only. On this system (${ctx.platform}) the states are read from your files, the costs are not confirmed.\n`);
  }
  for (const file of found.unreadableCompany) out(`Note: the company file ${file} cannot be read, so what it sets is not shown.`);
  const present = Object.values(found.agents).filter((a) => a.present);
  if (!present.length) out('No Claude Code, Codex, Gemini CLI or Qwen Code found.');
  for (const agent of present) {
    const { version: measured } = AGENTS[agent.id];
    out(`${agent.name} ${agent.version ?? '(version unknown)'}  -  ${found.files[agent.id].path}`);
    if (!agent.installed) out(`  not found on PATH; showing what its settings say`);
    else if (agent.version !== measured) {
      const checked = (ctx.checked ?? checkedVersions)(agent.id).find((c) => c.version === agent.version);
      out(checked
        ? `  checked on ${checked.date}: ${checked.summary}`
        : `  not measured: the list was checked on ${measured}, you have ${agent.version ?? 'an unknown version'}`);
    }
    if (found.files[agent.id].error) out(`  cannot read the settings file: ${found.files[agent.id].error}`);
    for (const { action, state, note, overrides } of found.actions.filter((a) => a.action.agent === agent.id)) {
      out(`  ${mark(state)} ${action.title}${note ? ` (${note})` : ''}`);
      const files = (overrides ?? []).filter((l) => !l.selected);
      if (files.length) out(`            turned on again by ${files.map((l) => l.label).join(', ')} when started with --profile ${files.length > 1 ? '<name>' : files[0].name}`);
      out(`            cost: ${action.cost}`);
      out(`            switch: ${show(action.path, action.raw)}${action.file === 'claudeGlobal' ? ' in .claude.json' : ''}${GROUP_NOTE[action.group] ?? ''}`);
      out(action.measured
        ? `            measured: ${action.measured.version}, ${action.date ?? DATE}`
        : `            listed for: ${measured}, ${DATE} (cost not measured)`);
    }
    for (const item of NO_SWITCH.filter((n) => n.agent === agent.id)) {
      out(`  [on]      ${item.title}`);
      out(`            cost: ${item.cost}`);
      out('            switch: none found');
      out(`            measured: ${item.version}, ${DATE}`);
    }
    if (agent.id === 'codex') profileNotes(found, agent, out);
    out('');
  }
  if (found.agents.claude.present) {
    out(`Add-ons (${found.addons.length} of ${ADDONS.length} listed ones installed)`);
    for (const item of found.addons) {
      const { addon, state, note, version, projectOnly, sameCommit } = item;
      const off = addonSwitch(item);
      out(`  ${mark(state)} ${addon.id}: ${addon.title}${note ? ` (${note})` : ''}`);
      out(`            cost: ${addon.cost}; ${addon.disclosed}`);
      // This add-on reads its own file, not the settings file named above.
      const where = off.file === 'dak' ? ` in ${found.files.dak.path}` : '';
      out(`            switch: ${off.wholeAddon ? `turn off the whole add-on (${show(off.path, off.raw)})` : show(off.path, off.raw)}${where}`);
      out(`            ${addon.how}: ${addon.version}, ${addonDate(addon)}`);
      out(`            code: ${addon.code}`);
      // The same commit is the same code, whatever the manifest calls its version.
      if (version !== addon.version && !sameCommit) out(`            not checked: you have version ${version ?? 'unknown'}`);
      if (projectOnly) out('            installed for a project only; its settings are not touched');
    }
    out('');
  }

  const file = statePath(ctx);
  const after = snapshot(found);
  let before = null;
  try {
    before = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // First scan, or a record that cannot be read: start over.
  }
  if (!before?.items) out('Since last scan: this is the first one.');
  else {
    const diff = changes(before, after);
    out(diff.length ? 'Since last scan:' : 'Since last scan: nothing changed.');
    for (const line of diff) out(`  ${line}`);
  }
  try {
    ensureStateDir(ctx);
    writeAtomic(file, `${JSON.stringify(after, null, 2)}\n`);
  } catch (error) {
    // The report is complete; only the comparison for the next scan is lost.
    out(`\nWarning: could not save the record that the next scan compares with (${error instanceof Unreadable ? 'the folder is read-only' : error.code ?? error.message}): ${ctx.stateDir}. Everything above is still correct.`);
  }
  return 0;
}

/** scan --json and scan --check: read-only, so nothing is written, not even the record of the last scan. */
export function scanData(ctx, out, { json = false, check = false }) {
  const data = report(ctx);
  const bad = check ? failing(data) : [];
  if (json) out(JSON.stringify(data, null, 2));
  else {
    for (const item of bad) {
      out(`${item.state === 'on' ? 'on' : 'unreadable'}: ${item.title} (${item.agent}); switch: ${show(item.switch.keys, JSON.stringify(item.switch.value))} in ${item.switch.file}${item.note ? `; ${item.note}` : ''}`);
    }
    out(bad.length ? `${bad.length} listed item${bad.length === 1 ? ' is' : 's are'} on or unreadable.` : 'Nothing listed is on.');
  }
  return bad.length ? 1 : 0;
}
