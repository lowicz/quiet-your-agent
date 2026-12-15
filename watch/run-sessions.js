// Runs measured sessions in a world with no way out to the network.
//   node watch/run-sessions.js spec.json
// spec: { agent, program, results, concurrency, jobs: [{ name, quiet, extra }] }
// Writes <results>/measurements.json, { [name]: measurement }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolate } from '../test/trial/isolate.js';
import { measureSession } from '../test/trial/session.js';
import { makeAuthority } from '../test/trial/stand-in.js';

const specFile = path.resolve(process.argv[2]);
const outside = isolate(fileURLToPath(import.meta.url), [specFile], {});
if (outside) {
  process.exitCode = await outside;
} else {
  const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
  // Codex refuses to set itself up in a home under the system temporary folder.
  const parent = process.env.QYA_TRIAL_WORK || path.join(os.homedir(), '.cache');
  fs.mkdirSync(parent, { recursive: true });
  const work = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'qya-watch-')));
  fs.mkdirSync(spec.results, { recursive: true });
  const authority = makeAuthority(work);
  const measured = {};
  const queue = [...spec.jobs];
  try {
    await Promise.all(Array.from({ length: Math.min(spec.concurrency ?? 4, queue.length) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        measured[job.name] = await measureSession({
          agent: spec.agent, program: spec.program, results: spec.results, work, authority, name: job.name, quiet: job.quiet, extra: job.extra ?? [], config: job.config, pullRequest: job.pullRequest,
        });
      }
    }));
    fs.writeFileSync(path.join(spec.results, 'measurements.json'), `${JSON.stringify(measured, null, 2)}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
