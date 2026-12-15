// Picks the version the next release gets, so the version in package.json only has
// to say which major and minor line the project is on; the patch counts up from
// every release already made, on npm or as a tag.
//
//   node release/next-version.js <package.json> <version>...   (published versions and tags, any order)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const PLAIN = /^(\d+)\.(\d+)\.(\d+)$/;

/** `base` itself while nobody has released it, otherwise one patch above the highest release on its line. */
export function nextVersion(base, released) {
  const [major, minor] = PLAIN.exec(base).slice(1, 3).map(Number);
  const patches = released
    .map((v) => PLAIN.exec(v.replace(/^v/, '')))
    .filter((m) => m && Number(m[1]) === major && Number(m[2]) === minor)
    .map((m) => Number(m[3]));
  if (!patches.length) return base;
  return `${major}.${minor}.${Math.max(...patches) + 1}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, ...released] = process.argv.slice(2);
  console.log(nextVersion(JSON.parse(fs.readFileSync(file, 'utf8')).version, released));
}
