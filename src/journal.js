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
  const journal = JSON.parse(text);
  if (!Array.isArray(journal.runs)) throw new Error(`${journalPath(ctx)} is not a record this tool wrote`);
  return journal;
}

export function saveJournal(ctx, journal) {
  const runs = journal.runs.filter((run) => run.files.length);
  if (!runs.length) {
    fs.rmSync(journalPath(ctx), { force: true });
    return;
  }
  fs.mkdirSync(ctx.stateDir, { recursive: true, mode: 0o700 });
  writeAtomic(journalPath(ctx), `${JSON.stringify({ runs }, null, 2)}\n`);
}
