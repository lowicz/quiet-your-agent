// quiet --print: the keys quiet would write, as text for settings kept as code. Nothing is written.
import path from 'node:path';
import { SCHEMA_VERSION } from './report.js';

export const FORMATS = ['fragments', 'json', 'nix', 'managed'];

/** Nested object of the planned keys: { env: { X: '1' }, features: { y: false } }. */
function tree(changes) {
  const root = {};
  for (const { path: keys, raw } of changes) {
    let node = root;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = JSON.parse(raw);
  }
  return root;
}

const tomlKey = (key) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));

export function toToml(data) {
  const lines = [];
  const emit = (node, prefix) => {
    const entries = Object.entries(node);
    for (const [key, value] of entries) if (typeof value !== 'object') lines.push(`${tomlKey(key)} = ${JSON.stringify(value)}`);
    for (const [key, value] of entries) {
      if (typeof value !== 'object') continue;
      const name = [...prefix, key].map(tomlKey).join('.');
      if (lines.length) lines.push('');
      lines.push(`[${name}]`);
      emit(value, [...prefix, key]);
    }
  };
  emit(data, []);
  return lines.join('\n');
}

const nixKey = (key) => (/^[A-Za-z_][A-Za-z0-9_'-]*$/.test(key) ? key : JSON.stringify(key));
const nixValue = (value) => JSON.stringify(value).replaceAll('${', '\\${');

export function toNix(data, indent = 2) {
  const pad = ' '.repeat(indent);
  return Object.entries(data)
    .map(([key, value]) => (typeof value === 'object'
      ? `${pad}${nixKey(key)} = {\n${toNix(value, indent + 2)}\n${pad}};`
      : `${pad}${nixKey(key)} = ${nixValue(value)};`))
    .join('\n');
}

/** Groups the planned changes by the file they belong to. */
function byFile(ctx, planned) {
  const files = [];
  for (const [name, { path: file }] of Object.entries(ctx.files)) {
    const mine = planned.filter((c) => c.file === name);
    if (mine.length) files.push({ name, file, format: file.endsWith('.toml') ? 'toml' : 'json', changes: mine, data: tree(mine) });
  }
  return files;
}

const render = (file) => (file.format === 'toml' ? toToml(file.data) : JSON.stringify(file.data, null, 2));
const nixAttr = (data) => `{\n${toNix(data)}\n}`;

/** Where organization settings go, and which of the planned files an organization cannot set. */
function managedFiles(ctx, files) {
  const places = { claude: path.join(ctx.managed.claude, 'managed-settings.json'), codex: path.join(ctx.managed.codex, 'managed_config.toml'), gemini: ctx.managed.gemini, qwen: ctx.managed.qwen };
  return {
    files: files.filter((f) => places[f.name]).map((f) => ({ ...f, file: places[f.name] })),
    unsupported: files.filter((f) => !places[f.name]),
  };
}

export function printPlan(ctx, plan, format, out) {
  const files = byFile(ctx, plan.planned);
  const left = plan.skipped;
  if (format === 'json') {
    out(JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      files: files.map((f) => ({
        file: f.file,
        format: f.format,
        keys: f.changes.map((c) => ({ keys: c.path, value: JSON.parse(c.raw), title: c.title })),
        fragment: render(f),
      })),
      leftAlone: left,
    }, null, 2));
    return;
  }
  const comment = (text) => out(`# ${text}`);
  if (!files.length) comment('Nothing to write.');
  if (format === 'nix') {
    comment('home-manager: add to your configuration. Home Manager makes these files read-only links, so do not also run `quiet`.');
    const attrs = {};
    for (const f of files) {
      if (f.name === 'claude') attrs['programs.claude-code.settings'] = nixAttr(f.data);
      else if (f.name === 'codex') attrs['programs.codex.settings'] = nixAttr(f.data);
      else if (f.name === 'claudeGlobal') comment(`not written to Nix, Claude Code rewrites ${f.file} itself; keys: ${f.changes.map((c) => c.path.join('.')).join(', ')}`);
      else {
        const target = `home.file.${nixKey(path.relative(ctx.home, f.file))}`;
        attrs[f.format === 'toml' ? `${target}.source` : `${target}.text`] = f.format === 'toml'
          ? `(pkgs.formats.toml { }).generate ${JSON.stringify(path.basename(f.file))} ${nixAttr(f.data)}`
          : `builtins.toJSON ${nixAttr(f.data)}`;
      }
    }
    for (const [name, value] of Object.entries(attrs)) out(`${name} = ${value};`);
  } else if (format === 'managed') {
    const { files: managed, unsupported } = managedFiles(ctx, files);
    comment('Organization settings: put each fragment in the file named, as an administrator. They override what people set themselves.');
    for (const f of managed) {
      out(`\n# ${f.file}`);
      out(render(f));
    }
    for (const f of unsupported) comment(`not an organization setting, left out: ${f.file}`);
  } else {
    for (const f of files) {
      out(`\n# ${f.file}`);
      out(render(f));
    }
  }
  for (const line of left) comment(`left alone: ${line}`);
}
