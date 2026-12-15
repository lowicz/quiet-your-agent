import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions } from './versions.js';

export const LIST = new URL('../src/list.json', import.meta.url);
export const stateFile = (agent) => new URL(`./state/${agent}.json`, import.meta.url);

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** A verdict reached before any trial ran (nothing new, already proposed) has no results folder made for it yet. */
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file instanceof URL ? fileURLToPath(file) : file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

/** What the last accepted check left: its version, the switches it saw and the measurement. */
export function readState(agent) {
  try {
    return readJson(stateFile(agent));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export const sameSessions = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The list's checked versions of an agent with one more entry; a version is held once, whichever channel it came from. */
export const withChecked = (checked, entry) => [...checked.filter((c) => c.version !== entry.version), entry]
  .sort((a, b) => compareVersions(a.version, b.version));
