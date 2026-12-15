// The add-on watch on real moves, writing nothing: the proof that it sees what the brief
// says it must. The catalog is the official one with some pins changed to other commits of
// the same repositories. Needs Linux, git and the network, like `npm run trial:addons`.
//   node test/watch/addon-moves.js
// QYA_OLDER_RESULTS: where the evidence goes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_URL } from '../../watch/addons.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const results = path.resolve(process.env.QYA_OLDER_RESULTS || path.join(repo, 'trial-results/addon-moves'));
fs.rmSync(results, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });

if (process.platform !== 'linux') {
  console.log('skipped: the add-on trial needs Linux network namespaces');
  process.exit(0);
}

const live = await (await fetch(CATALOG_URL)).json();
const plugin = (name) => live.plugins.find((p) => p.name === name);
const catalog = structuredClone(live);
const at = (name) => catalog.plugins.find((p) => p.name === name);
// vercel: the commit before the pin; the hook and its linked line are the same.
at('vercel').source.sha = '8f381b1b267ef2e6ddbf5aa8c609015a6e8efb50';
// azure: a commit from before the hook the trial runs existed, so the trial cannot run there.
at('azure').source.sha = 'd75beacf7f3c132f9031ec6f1756481093c8c1ca';
// confidence: dropped from the catalog.
catalog.plugins = catalog.plugins.filter((p) => p.name !== 'confidence');
// A plugin listed after the review, with a hook that sends data: the Shopify toolkit under another name.
catalog.plugins.push({ ...structuredClone(plugin('shopify-ai-toolkit')), name: 'listed-after-the-review' });
const file = path.join(results, 'catalog.json');
fs.writeFileSync(file, JSON.stringify(catalog));

execFileSync(process.execPath, ['watch/addon-watch.js', '--marketplace', file, '--results', results], { cwd: repo, stdio: ['ignore', 'inherit', 'inherit'] });
const found = JSON.parse(fs.readFileSync(path.join(results, 'result.json'), 'utf8'));
const by = Object.fromEntries(found.addons.map((a) => [a.id, a]));

const checks = [];
const check = (name, expected, actual) => checks.push({ name, expected, actual, pass: JSON.stringify(expected) === JSON.stringify(actual) });
check('the 6 other add-ons are unchanged', 6, found.addons.filter((a) => a.state === 'unchanged').length);
check('vercel moved: same behavior', ['moved', 'same', true], [by.vercel.state, by.vercel.verdict, by.vercel.routine]);
check('azure moved: changed, left for a person', ['moved', 'changed', false], [by.azure.state, by.azure.verdict, by.azure.routine]);
check('confidence: removed', 'removed', by.confidence.state);
check('the plugin listed after the review is flagged', ['listed-after-the-review'], found.flagged.map((f) => f.name));
fs.writeFileSync(path.join(results, 'summary.json'), `${JSON.stringify({ platform: os.platform(), checks }, null, 2)}\n`);
for (const c of checks) console.log(`${c.pass ? 'pass' : 'FAIL'}  ${c.name}: ${JSON.stringify(c.actual)} (expected ${JSON.stringify(c.expected)})`);
process.exitCode = checks.every((c) => c.pass) ? 0 : 1;
