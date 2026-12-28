import fs from 'node:fs';
import path from 'node:path';
import { load, onlyEdited, realTarget, sha, writeAtomic } from './files.js';
import { readJournal, saveJournal } from './journal.js';
import { Unreadable } from './json-doc.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function removeCreated(entry) {
  fs.rmSync(entry.path, { force: true });
  for (const dir of entry.createdDirs) {
    try {
      fs.rmdirSync(dir);
    } catch {
      return; // Something else lives there now.
    }
  }
}

/** Puts one file back. Returns the lines to print. */
function restore(entry, config) {
  let bytes;
  try {
    bytes = fs.readFileSync(realTarget(entry.path));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [`Gone since: ${entry.path}. Nothing to restore.`];
  }
  if (sha(bytes) === entry.after) {
    if (!entry.existed) {
      removeCreated(entry);
      return [`Removed (quiet created it): ${entry.path}`];
    }
    writeAtomic(entry.path, Buffer.from(entry.before, 'base64'));
    return [`Restored exactly: ${entry.path}`];
  }

  if (entry.existed && bytes.equals(Buffer.from(entry.before, 'base64'))) return [`Already as before: ${entry.path}`];

  // Edited since: only take back the keys that still hold what quiet wrote.
  const { doc } = config;
  let { text } = load(entry.path, doc);
  const before = text;
  const edits = [];
  const lines = [];
  for (const change of [...entry.changes].reverse()) {
    const now = doc.get(text, change.path);
    const name = change.path.join('.');
    if (now && same(now.value, change.value)) {
      if (change.had) {
        text = doc.set(text, change.path, change.oldRaw).text;
        edits.push({ path: change.path, value: doc.get(text, change.path).value });
      } else {
        edits.push({ path: change.path, remove: true, containers: change.created });
        text = doc.remove(text, change.path);
        for (const container of [...change.created].reverse()) text = doc.removeIfEmpty(text, container);
      }
      lines.push(`  put back: ${name}`);
    } else if (change.had ? now?.raw !== change.oldRaw : now) {
      lines.push(`  kept your later change: ${name} is ${now ? now.raw : 'not set'}`);
    }
  }
  if (!onlyEdited(doc, before, text, edits)) throw new Unreadable('the edit would have changed more than the listed keys');
  if (!entry.existed && same(text.trim(), doc.empty.trim())) removeCreated(entry);
  else writeAtomic(entry.path, text);
  return [`Edited since quiet ran: ${entry.path}`, ...lines];
}

/** The setting that points undo at a file; a relative one would be read from the folder undo runs in. */
function howToReach(file) {
  const dir = path.dirname(file);
  if (path.basename(file) === 'settings.json' && path.basename(dir) === '.gemini') return `Run undo with GEMINI_CLI_HOME=${path.dirname(dir)} (the full path), or with HOME=${path.dirname(dir)}.`;
  if (path.basename(file) === 'settings.json' && path.basename(dir) === '.qwen') return `Run undo with QWEN_HOME=${dir} (the full path), or with HOME=${path.dirname(dir)}.`;
  // Qwen Code's settings file has the same name, and QWEN_HOME can name any folder.
  if (path.basename(file) === 'settings.json' && path.basename(dir) !== '.claude') return `Run undo with CLAUDE_CONFIG_DIR=${dir} (the full path) if it is Claude Code's file, or with QWEN_HOME=${dir} if it is Qwen Code's.`;
  if (path.basename(file) === 'settings.json') return `Run undo with CLAUDE_CONFIG_DIR=${dir} (the full path).`;
  // The global config sits in the home folder, or in CLAUDE_CONFIG_DIR when that is set.
  if (path.basename(file) === '.claude.json') return `Run undo with CLAUDE_CONFIG_DIR=${dir} (the full path), or with HOME=${dir} if the file is in your home folder.`;
  if (path.basename(file) === 'config.toml') return `Run undo with CODEX_HOME=${dir} (the full path).`;
  if (path.basename(dir) === '.data_agent_kit') return `Run undo with HOME=${path.dirname(dir)} (the full path).`;
  return 'Run undo with the same CLAUDE_CONFIG_DIR, CODEX_HOME and HOME, as full paths.';
}

export function undo(ctx, out) {
  const journal = readJournal(ctx);
  const configs = new Map(Object.values(ctx.files).map((c) => [c.path, c]));
  const elsewhere = new Set();
  let touched = 0;
  let failed = 0;
  const blocked = new Set();
  // Newest first, so each run finds the file as it left it.
  for (const run of [...journal.runs].reverse()) {
    for (const entry of [...run.files]) {
      const config = configs.get(entry.path);
      if (!config) {
        elsewhere.add(entry.path);
        continue;
      }
      if (blocked.has(entry.path)) continue;
      try {
        for (const line of restore(entry, config)) out(line);
        touched++;
        run.files.splice(run.files.indexOf(entry), 1);
        saveJournal(ctx, journal);
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
        failed++;
        blocked.add(entry.path);
        out(`Refusing to write ${entry.path}: ${error.message}. Fix the file and run undo again.`);
      }
    }
  }
  if (!touched && !failed) out('Nothing to undo here.');
  for (const file of elsewhere) out(`Also changed earlier, under another config folder: ${file}. ${howToReach(file)}`);
  return failed ? 1 : 0;
}
