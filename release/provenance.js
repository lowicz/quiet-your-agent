// Reads the SLSA provenance npm holds for one published version and checks that
// this repository's release workflow built and published it.
//
// Usage: node release/provenance.js <version>
import fs from 'node:fs';
import process from 'node:process';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const version = process.argv[2];
if (!version) {
  console.error('usage: node release/provenance.js <version>');
  process.exit(2);
}

const repository = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
const workflowPath = '.github/workflows/release.yml';

function fail(message) {
  console.error(`provenance: ${pkg.name}@${version}: ${message}`);
  process.exit(1);
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) fail(`${url} answered ${response.status}`);
  return response.json();
}

const meta = await getJson(`https://registry.npmjs.org/${pkg.name}/${version}`);
const attestationsUrl = meta.dist?.attestations?.url;
if (!attestationsUrl) fail('npm holds no attestations for this version');

const { attestations = [] } = await getJson(attestationsUrl);
const provenance = attestations.find((item) => item.predicateType === 'https://slsa.dev/provenance/v1');
if (!provenance) fail('no SLSA provenance attestation');

const statement = JSON.parse(Buffer.from(provenance.bundle.dsseEnvelope.payload, 'base64').toString('utf8'));
const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow ?? {};
const subject = `pkg:npm/${pkg.name}@${version}`;

const checks = [
  ['the statement is for this version', statement.subject?.some((item) => item.name === subject)],
  ['built from this repository', workflow.repository === repository],
  ['built by the release workflow', workflow.path === workflowPath],
  ['built from main', workflow.ref === 'refs/heads/main'],
];
for (const [what, ok] of checks) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
}
if (checks.some(([, ok]) => !ok)) {
  fail(`statement says ${JSON.stringify(workflow)} for ${JSON.stringify(statement.subject)}`);
}
console.log(`provenance: ${pkg.name}@${version} was built by ${workflow.repository} ${workflow.path} on ${workflow.ref}`);
