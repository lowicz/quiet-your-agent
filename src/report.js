// The scan as data: what `scan --json` prints and `scan --check` judges.
import fs from 'node:fs';
import { ADDONS, AGENTS, DATE, addonDate, MEASURED_PLATFORMS, NO_SWITCH, checkedVersions } from './catalog.js';
import { addonSwitch, inspect } from './inspect.js';

/** Bumped only when a field is removed or changes meaning; adding a field keeps it. */
export const SCHEMA_VERSION = 1;

export const packageVersion = () => JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function agentEntry(ctx, agent, found) {
  const measured = AGENTS[agent.id].version;
  let listCheck = 'measured';
  let checkedOn = null;
  if (agent.installed && agent.version !== measured) {
    checkedOn = (ctx.checked ?? checkedVersions)(agent.id).find((c) => c.version === agent.version) ?? null;
    listCheck = checkedOn ? 'checked' : 'not-measured';
  }
  return {
    id: agent.id,
    name: agent.name,
    present: Boolean(agent.present),
    installed: Boolean(agent.installed),
    version: agent.version ?? null,
    measuredVersion: measured,
    listCheck,
    checkedOn: checkedOn ? { date: checkedOn.date, summary: checkedOn.summary } : null,
    settingsFile: found.files[agent.id].path,
    settingsError: found.files[agent.id].error ?? null,
  };
}

/** The scan result as a plain object with a documented, versioned shape (docs/scan-json.md). */
export function report(ctx) {
  const found = inspect(ctx);
  const items = [];
  for (const { action, state, note, shellOnly } of found.actions) {
    items.push({
      id: action.id,
      kind: 'setting',
      agent: action.agent,
      title: action.title,
      state,
      note: note ?? null,
      byShell: Boolean(shellOnly),
      group: action.group,
      cost: action.cost,
      costMeasured: Boolean(action.measured),
      measuredVersion: action.measured?.version ?? AGENTS[action.agent].version,
      date: action.date ?? DATE,
      sideEffect: action.sideEffect ?? null,
      source: action.source,
      switch: { file: found.files[action.file].path, keys: action.path, value: JSON.parse(action.raw), wholeAddon: false },
    });
  }
  for (const item of found.addons) {
    const { addon, state, note, version, projectOnly, sameCommit, shellOnly } = item;
    const off = addonSwitch(item);
    items.push({
      id: `addon-${addon.id}`,
      kind: 'addon',
      agent: 'claude',
      title: addon.title,
      addon: addon.id,
      state,
      note: note ?? null,
      byShell: Boolean(shellOnly),
      group: 'default',
      cost: addon.cost,
      costMeasured: addon.how !== 'read in its code',
      how: addon.how,
      disclosed: addon.disclosed,
      installedVersion: version ?? null,
      checkedVersion: addon.version,
      checkedCurrent: version === addon.version || Boolean(sameCommit),
      projectOnly: Boolean(projectOnly),
      date: addonDate(addon),
      source: addon.source,
      code: addon.code,
      switch: { file: found.files[off.file].path, keys: off.path, value: JSON.parse(off.raw), wholeAddon: Boolean(off.wholeAddon) },
    });
  }
  for (const n of NO_SWITCH) {
    if (!found.agents[n.agent].present) continue;
    items.push({
      id: `${n.agent}-${slug(n.title)}`,
      kind: 'no-switch',
      agent: n.agent,
      title: n.title,
      state: 'on',
      note: null,
      byShell: false,
      group: 'default',
      cost: n.cost,
      costMeasured: true,
      measuredVersion: n.version,
      date: DATE,
      source: null,
      switch: null,
    });
  }
  const switchable = items.filter((i) => i.switch);
  const count = (state) => switchable.filter((i) => i.state === state).length;
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: 'quiet-your-agent', version: packageVersion() },
    listDate: DATE,
    platform: ctx.platform,
    platformMeasured: MEASURED_PLATFORMS.includes(ctx.platform),
    agents: Object.values(found.agents).map((a) => agentEntry(ctx, a, found)),
    codexProfile: found.agents.codex.present ? found.profile ?? null : null,
    unreadableCompanyFiles: found.unreadableCompany,
    items,
    summary: { on: count('on'), off: count('off'), unknown: count('unknown'), noSwitch: items.length - switchable.length },
  };
}

/** The items `scan --check` fails on: on, or impossible to read. Items with no switch cannot be fixed, so they never fail it. */
export const failing = (data) => data.items.filter((i) => i.switch && i.state !== 'off');
