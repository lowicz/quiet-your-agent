// Where the vendors say what an agent does by default. Everything here only
// reads: pages, release files and the agent's own `features list`.
import { execFileSync } from 'node:child_process';
import { compareVersions, isRelease } from './versions.js';

export const PAGES = {
  claudeSettings: 'https://code.claude.com/docs/en/settings-reference.md',
  claudeEnv: 'https://code.claude.com/docs/en/env-vars.md',
  claudeChangelog: 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md',
  codexReleases: 'https://api.github.com/repos/openai/codex/releases?per_page=100',
  geminiReleases: 'https://api.github.com/repos/google-gemini/gemini-cli/releases?per_page=100',
};
export const codexSchemaUrl = (version) => `https://github.com/openai/codex/releases/download/rust-v${version}/config-schema.json`;
export const geminiSchemaUrl = (version) => `https://raw.githubusercontent.com/google-gemini/gemini-cli/v${version}/schemas/settings.schema.json`;
export const codexFeaturesUrl = (version) => `https://github.com/openai/codex/blob/rust-v${version}/codex-rs/features/src/lib.rs`;

/** Names that mean usage data, crash reports or updates: those switches are never added without a person. */
const NEEDS_A_PERSON = /telemetry|error_report|nonessential|update|analytics|metric|traffic|feedback|statistic/i;

export async function fetchText(url, { attempts = 3, headers = {} } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'quiet-your-agent-watch', ...headers } });
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      return await response.text();
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * (i + 1)));
    }
  }
  throw last;
}

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
const firstSentence = (text) => plain(text).match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain(text);

// Gemini CLI settings under security (trust, sandbox, checks) are never turned off unattended.
const SECURITY = /^security\./;

const candidate = (agent, id, key, value, title, source, why) => ({
  id: `${agent}-${id}`.replace(/[^a-z0-9-]+/gi, '-').toLowerCase(),
  agent,
  key,
  value,
  title,
  source,
  needsPerson: NEEDS_A_PERSON.test(key) || (agent === 'gemini' && SECURITY.test(key)),
  why,
});

/** Settings keys that are on by default and can be switched off, from the settings reference. */
export function claudeSettings(markdown) {
  const found = [];
  for (const section of markdown.split(/^### /m).slice(1)) {
    const key = /^`([A-Za-z][A-Za-z0-9]*)`/.exec(section)?.[1];
    if (!key || !/\*\*Type\*\*: Boolean/.test(section) || !/\*\*Default\*\*: `true`/.test(section)) continue;
    const description = section.split('\n').slice(1).join('\n').trim().split(/\n\s*\n/)[0];
    found.push(candidate('claude', `setting-${key}`, key, false, firstSentence(description), PAGES.claudeSettings, plain(description)));
  }
  return found;
}

/** `DISABLE_*` variables from the environment variable reference. */
export function claudeVariables(markdown) {
  const found = [];
  for (const line of markdown.split('\n')) {
    const row = /^\| `([A-Z0-9_]+)` \| (.*) \|$/.exec(line);
    if (!row || !/(^|_)DISABLE_/.test(row[1])) continue;
    const title = firstSentence(row[2]).replace(/^Set to (any non-empty value, such as )?`?1`?,? to /i, '');
    found.push(candidate('claude', `env-${row[1]}`, `env.${row[1]}`, '1', title, PAGES.claudeEnv, plain(row[2])));
  }
  return found;
}

/** Rows of `codex features list`: name, stage, whether it is on. */
export function codexFeatures(text) {
  return text.split('\n').map((line) => line.trim().split(/\s{2,}/)).filter((cols) => cols.length === 3)
    .map(([name, stage, enabled]) => ({ name, stage, enabled: enabled === 'true' }));
}

/** Features that are on and not removed or deprecated, as switches that would turn them off. */
export function codexFeatureSwitches(features, version) {
  return features.filter((f) => f.enabled && !['removed', 'deprecated'].includes(f.stage))
    .map((f) => candidate('codex', `feature-${f.name}`, `features.${f.name}`, false, f.name.replaceAll('_', ' '), codexFeaturesUrl(version), `${f.name} is ${f.stage} and on by default`));
}

/** Boolean settings outside `features` that the schema gives as true by default. */
export function codexSchemaSwitches(schema, version) {
  const found = [];
  const resolve = (node) => {
    const ref = node?.$ref ?? node?.allOf?.[0]?.$ref;
    return ref ? schema.definitions?.[ref.split('/').pop()] ?? node : node;
  };
  const walk = (node, path, depth) => {
    for (const [name, child] of Object.entries(node?.properties ?? {})) {
      if (path.length === 0 && name === 'features') continue;
      const next = [...path, name];
      if (child.type === 'boolean' && child.default === true) {
        found.push(candidate('codex', `config-${next.join('-')}`, next.join('.'), false, firstSentence(child.description ?? next.join(' ')), codexSchemaUrl(version), plain(child.description ?? '')));
      } else if (depth < 3) {
        walk(resolve(child), next, depth + 1);
      }
    }
  };
  walk(schema, [], 0);
  return found;
}

/**
 * Boolean settings the schema gives as true by default. Settings an administrator
 * alone controls (`admin`) and flags that start with disable or skip (a true there
 * already switches something off) are not offered.
 */
export function geminiSchemaSwitches(schema, version) {
  const found = [];
  const walk = (node, path, depth) => {
    for (const [name, child] of Object.entries(node?.properties ?? {})) {
      if (path.length === 0 && name === 'admin') continue;
      const next = [...path, name];
      if (child.type === 'boolean' && child.default === true && !/^(disable|skip)/.test(name)) {
        found.push(candidate('gemini', `config-${next.join('-')}`, next.join('.'), false, firstSentence(child.description ?? next.join(' ')), geminiSchemaUrl(version), plain(child.description ?? '')));
      } else if (child.type === 'object' && depth < 3) {
        walk(child, next, depth + 1);
      }
    }
  };
  walk(schema, [], 0);
  return found;
}

export function featuresOf(program, home) {
  return execFileSync(program, ['features', 'list'], { env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home }, encoding: 'utf8', timeout: 60000 });
}

/** Changelog lines between two versions that talk about defaults or switches. */
const ABOUT_DEFAULTS = /by default|defaults? (to|is|are|changed)|opt(ing)?[- ]out|turn(s|ed)? (it |them |this )?off|switch/i;

export function claudeChangelogNotes(markdown, from, to) {
  const notes = [];
  for (const section of markdown.split(/^## /m).slice(1)) {
    const version = section.split('\n')[0].trim();
    if (!isRelease(version) || compareVersions(version, from) <= 0 || compareVersions(version, to) > 0) continue;
    for (const line of section.split('\n').filter((l) => l.startsWith('- ') && ABOUT_DEFAULTS.test(l))) notes.push({ version, text: plain(line.slice(2)) });
  }
  return notes;
}

export function codexReleaseNotes(releases, from, to) {
  const notes = [];
  for (const release of releases) {
    const version = /^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name ?? '')?.[1];
    if (!version || compareVersions(version, from) <= 0 || compareVersions(version, to) > 0) continue;
    for (const line of String(release.body ?? '').split('\n').filter((l) => /^\s*[-*] /.test(l) && ABOUT_DEFAULTS.test(l))) {
      notes.push({ version, text: plain(line.replace(/^\s*[-*] /, '')) });
    }
  }
  return notes;
}

export function geminiReleaseNotes(releases, from, to) {
  const notes = [];
  for (const release of releases) {
    const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name ?? '')?.[1];
    if (!version || compareVersions(version, from) <= 0 || compareVersions(version, to) > 0) continue;
    for (const line of String(release.body ?? '').split('\n').filter((l) => /^\s*[-*] /.test(l) && ABOUT_DEFAULTS.test(l))) {
      notes.push({ version, text: plain(line.replace(/^\s*[-*] /, '')) });
    }
  }
  return notes;
}

/** Everything the vendors say about the defaults of one agent version. */
export async function readSources(agent, version, { program, home, from }) {
  if (agent === 'claude') {
    const [settings, variables, changelog] = await Promise.all([
      fetchText(PAGES.claudeSettings), fetchText(PAGES.claudeEnv), fetchText(PAGES.claudeChangelog),
    ]);
    return {
      switches: [...claudeSettings(settings), ...claudeVariables(variables)],
      notes: from ? claudeChangelogNotes(changelog, from, version) : [],
    };
  }
  if (agent === 'gemini') {
    const [schemaText, releaseText] = await Promise.all([
      fetchText(geminiSchemaUrl(version)),
      fetchText(PAGES.geminiReleases, { headers: process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {} }).catch(() => '[]'),
    ]);
    return {
      switches: geminiSchemaSwitches(JSON.parse(schemaText), version),
      notes: from ? geminiReleaseNotes(JSON.parse(releaseText), from, version) : [],
    };
  }
  const [schemaText, releaseText] = await Promise.all([
    fetchText(codexSchemaUrl(version)),
    fetchText(PAGES.codexReleases, { headers: process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {} }).catch(() => '[]'),
  ]);
  return {
    switches: [...codexFeatureSwitches(codexFeatures(featuresOf(program, home)), version), ...codexSchemaSwitches(JSON.parse(schemaText), version)],
    notes: from ? codexReleaseNotes(JSON.parse(releaseText), from, version) : [],
  };
}
