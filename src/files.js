import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Unreadable } from './json-doc.js';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The file a write would change: a symlinked config keeps its link. */
export function realTarget(file) {
  try {
    return fs.realpathSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Unreadable('it is a link to a file that does not exist');
    }
    return file;
  }
}

/** { exists, bytes, text } of a config file; throws Unreadable when it cannot be trusted. */
export function load(file, doc) {
  let bytes;
  try {
    bytes = fs.readFileSync(realTarget(file));
  } catch (error) {
    if (error instanceof Unreadable) throw error;
    if (error.code === 'ENOENT') return { exists: false, bytes: null, text: doc.empty };
    throw new Unreadable(`cannot read it (${error.code})`);
  }
  const text = bytes.toString('utf8');
  // Re-encoding a file that is not UTF-8 would silently change other lines.
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Unreadable('it is not UTF-8 text');
  doc.check(text);
  return { exists: true, bytes, text };
}

/**
 * A file is replaced by a new one made next to it, so that folder must be
 * writable. A link into a read-only store (Nix and the like) fails that way.
 */
export function assertReplaceable(file) {
  const target = realTarget(file);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) return;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    const what = target === file ? `its folder ${dir} is read-only` : `it is a link to ${target}, in a read-only folder (a store such as Nix's)`;
    throw new Unreadable(`${what}, so it cannot be replaced; "quiet-your-agent scan" lists each switch to set by hand`);
  }
}

/** Whether the owner cannot write the file, which someone may have set on purpose. */
export function lockedFile(file) {
  const stat = fs.statSync(realTarget(file), { throwIfNoEntry: false });
  return Boolean(stat && !(stat.mode & 0o200));
}

/** Replaces the file in one step, keeping its permissions; a new file is for its owner only. */
export function writeAtomic(file, bytes) {
  const target = realTarget(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600;
  const temp = `${target}.qya-${process.pid}`;
  assertReplaceable(file);
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: mode & 0o777 });
    fs.chmodSync(temp, mode & 0o777);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/**
 * Whether `after` differs from `before` in the given keys alone. An edit is a
 * value to set, or a removal. A table the tool added, or one a removed key sat
 * in (dotted keys leave nothing behind), may be gone or left empty.
 */
export function onlyEdited(doc, before, after, edits) {
  const expected = doc.data(before);
  const actual = doc.data(after);
  const holder = (data, keys) => keys.slice(0, -1).reduce((node, key) => node?.[key], data);
  for (const { path: keys, value, remove } of edits) {
    if (remove) {
      delete holder(expected, keys)?.[keys.at(-1)];
      continue;
    }
    let node = expected;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = value;
  }
  const parents = (keys) => keys.slice(1).map((_, i) => keys.slice(0, i + 1));
  const containers = edits
    .flatMap((edit) => [...(edit.containers ?? []), ...(edit.remove ? parents(edit.path) : [])])
    .sort((a, b) => b.length - a.length);
  for (const data of [expected, actual]) {
    for (const keys of containers) {
      const node = holder(data, keys)?.[keys.at(-1)];
      if (node && !Object.keys(node).length) delete holder(data, keys)[keys.at(-1)];
    }
  }
  return isDeepStrictEqual(expected, actual);
}
