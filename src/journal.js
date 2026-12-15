// What quiet changed, so undo can put back exactly that. It holds the earlier
// bytes of each settings file, which may include keys, so only the owner reads it.
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './files.js';

const journalPath = (ctx) => path.join(ctx.stateDir, 'undo.json');

export function readJournal(ctx) {
  let text;
  try {
    text = fs.readFileSync(journalPath(ctx), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { runs: [] };
    throw error;
  }
  const file = journalPath(ctx);
  const recover = 'It is only the list of what quiet changed. If you do not need to undo, delete it; otherwise restore it from a backup, or put the earlier settings back by hand.';
  let journal;
  try {
    journal = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} cannot be read (${error.message}). ${recover}`);
  }
  const entry = (f) => f && typeof f.path === 'string' && Array.isArray(f.changes) && Array.isArray(f.createdDirs);
  if (!Array.isArray(journal?.runs) || !journal.runs.every((run) => Array.isArray(run?.files) && run.files.every(entry))) {
    throw new Error(`${file} is not a record this tool wrote. ${recover}`);
  }
  return journal;
}

/** The state folder is private: the journal holds earlier settings bytes. */
export function ensureStateDir(ctx) {
  fs.mkdirSync(ctx.stateDir, { recursive: true, mode: 0o700 });
}

export function saveJournal(ctx, journal) {
  const runs = journal.runs.filter((run) => run.files.length);
  if (!runs.length) {
    fs.rmSync(journalPath(ctx), { force: true });
    return;
  }
  ensureStateDir(ctx);
  writeAtomic(journalPath(ctx), `${JSON.stringify({ runs }, null, 2)}\n`);
}
