// A TOML 1.0 reader that remembers where every entry sits, so a single key can
// be changed without rewriting the file. Anything it cannot read is refused.
import { Unreadable } from './json-doc.js';

const BARE_KEY = /[A-Za-z0-9_-]+/y;
const SCALARS = [
  /\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([Tt ]([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)?)?/y,
  /([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?/y,
  /[+-]?(inf|nan)/y,
  /0x[0-9A-Fa-f](_?[0-9A-Fa-f])*|0o[0-7](_?[0-7])*|0b[01](_?[01])*/y,
  /[+-]?(0|[1-9](_?\d)*)(\.\d(_?\d)*)?([eE][+-]?\d(_?\d)*)?/y,
  /true|false/y,
];
const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };

const table = (kind, extra = {}) => ({ type: 'table', kind, map: new Map(), ...extra });

function parse(text) {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (why) => {
    throw new Unreadable(`not valid TOML: ${why} on line ${text.slice(0, at).split('\n').length}`);
  };
  const space = () => { while (text[at] === ' ' || text[at] === '\t') at++; };
  const comment = () => {
    if (text[at] !== '#') return;
    while (at < text.length && text[at] !== '\n' && !(text[at] === '\r' && text[at + 1] === '\n')) {
      const code = text.charCodeAt(at);
      if ((code < 32 && code !== 9) || code === 127) fail('control character in a comment');
      at++;
    }
  };
  const newline = () => {
    if (text[at] === '\n') { at++; return true; }
    if (text[at] === '\r' && text[at + 1] === '\n') { at += 2; return true; }
    return false;
  };
  const blank = () => { do { space(); comment(); } while (newline()); };
  const endOfLine = () => {
    space();
    comment();
    if (at < text.length && !newline()) fail('unexpected text');
  };

  const string = () => {
    const quote = text[at];
    const literal = quote === "'";
    const multi = text.startsWith(quote.repeat(3), at);
    at += multi ? 3 : 1;
    if (multi) newline();
    let out = '';
    for (;;) {
      if (at >= text.length) fail('unterminated string');
      if (text[at] === quote) {
        if (!multi) { at++; return out; }
        let run = 0;
        while (text[at + run] === quote) run++;
        if (run >= 3) {
          if (run > 5) fail('too many quotes');
          at += run;
          return out + quote.repeat(run - 3);
        }
        out += quote.repeat(run);
        at += run;
        continue;
      }
      if (text[at] === '\\' && !literal) {
        at++;
        const c = text[at];
        if (c === 'u' || c === 'U') {
          const size = c === 'u' ? 4 : 8;
          const hex = text.slice(at + 1, at + 1 + size);
          const point = parseInt(hex, 16);
          if (!new RegExp(`^[0-9A-Fa-f]{${size}}$`).test(hex) || point > 0x10ffff || (point >= 0xd800 && point < 0xe000)) {
            fail('bad unicode escape');
          }
          out += String.fromCodePoint(point);
          at += size + 1;
        } else if (c in ESCAPES) {
          out += ESCAPES[c];
          at++;
        } else if (multi && /^[ \t]*\r?\n/.test(text.slice(at, at + 200))) {
          while (/[ \t\r\n]/.test(text[at] ?? '')) at++;
        } else {
          fail('bad escape');
        }
        continue;
      }
      if (text[at] === '\n' || (text[at] === '\r' && text[at + 1] === '\n')) {
        if (!multi) fail('unterminated string');
        out += '\n';
        newline();
        continue;
      }
      const code = text.charCodeAt(at);
      if ((code < 32 && code !== 9) || code === 127) fail('control character in a string');
      out += text[at++];
    }
  };

  const keyPath = () => {
    const keys = [];
    for (;;) {
      space();
      if (text[at] === '"' || text[at] === "'") {
        if (text.startsWith(text[at].repeat(3), at)) fail('multi-line key');
        keys.push(string());
      } else {
        BARE_KEY.lastIndex = at;
        const match = BARE_KEY.exec(text);
        if (!match) fail('expected a key');
        keys.push(match[0]);
        at = BARE_KEY.lastIndex;
      }
      space();
      if (text[at] !== '.') return keys;
      at++;
    }
  };

  const value = () => {
    const start = at;
    if (text[at] === '"' || text[at] === "'") {
      const data = string();
      return { type: 'value', data, start, end: at };
    }
    if (text[at] === '[') {
      at++;
      const data = [];
      for (;;) {
        blank();
        if (text[at] === ']') break;
        data.push(plain(value()));
        blank();
        if (text[at] === ',') { at++; continue; }
        if (text[at] !== ']') fail('expected , or ]');
      }
      at++;
      return { type: 'value', data, start, end: at };
    }
    if (text[at] === '{') {
      const node = table('inline', { start });
      at++;
      space();
      if (text[at] !== '}') {
        for (;;) {
          const entryStart = at;
          const keys = keyPath();
          if (text[at] !== '=') fail('expected =');
          at++;
          space();
          const child = value();
          define(node, keys, child, { start: entryStart, end: at, inline: node });
          space();
          if (text[at] === ',') { at++; space(); continue; }
          break;
        }
      }
      if (text[at] !== '}') fail('expected }');
      at++;
      node.end = at;
      return node;
    }
    for (const pattern of SCALARS) {
      pattern.lastIndex = at;
      const match = pattern.exec(text);
      if (!match) continue;
      at = pattern.lastIndex;
      if (at < text.length && !/[ \t\r\n,\]}#]/.test(text[at])) { at = start; continue; }
      const raw = match[0];
      const data = raw === 'true' ? true : raw === 'false' ? false : raw;
      return { type: 'value', data, start, end: at };
    }
    return fail('expected a value');
  };

  // Dotted keys may only extend tables that dotted keys (or an implicit parent) made.
  const define = (into, keys, node, entry) => {
    let current = into;
    for (const key of keys.slice(0, -1)) {
      let next = current.map.get(key);
      if (!next) {
        next = table('dotted', { entries: [] });
        current.map.set(key, next);
      } else if (next.type !== 'table' || !(next.kind === 'dotted' || next.kind === 'implicit')) {
        fail(`"${key}" cannot be extended`);
      }
      next.entries ??= [];
      next.entries.push(entry);
      current = next;
    }
    const last = keys.at(-1);
    if (current.map.has(last)) fail(`"${last}" is defined twice`);
    node.entry = entry;
    current.map.set(last, node);
  };

  const root = table('header', { section: { headerStart: null, entries: [] } });
  let section = root.section;
  let current = root;

  for (;;) {
    blank();
    if (at >= text.length) break;
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    if (text[at] === '[') {
      const array = text[at + 1] === '[';
      at += array ? 2 : 1;
      const keys = keyPath();
      if (!text.startsWith(array ? ']]' : ']', at)) fail('unterminated table header');
      at += array ? 2 : 1;
      endOfLine();
      let parent = root;
      for (const key of keys.slice(0, -1)) {
        let next = parent.map.get(key);
        if (!next) {
          next = table('implicit');
          parent.map.set(key, next);
        }
        if (next.type === 'array') next = next.items.at(-1);
        if (next.type !== 'table' || next.kind === 'inline') fail(`"${key}" is not a table`);
        parent = next;
      }
      const last = keys.at(-1);
      let node = parent.map.get(last);
      section = { headerStart: lineStart, headerEnd: at, entries: [] };
      if (array) {
        if (!node) {
          node = { type: 'array', items: [] };
          parent.map.set(last, node);
        }
        if (node.type !== 'array') fail(`"${last}" is not a list of tables`);
        current = table('header', { section });
        node.items.push(current);
      } else {
        if (!node) {
          node = table('header', { section });
          parent.map.set(last, node);
        } else if (node.type === 'table' && node.kind === 'implicit') {
          node.kind = 'header';
          node.section = section;
        } else {
          fail(`"${last}" is defined twice`);
        }
        current = node;
      }
      continue;
    }
    const start = at;
    const keys = keyPath();
    if (text[at] !== '=') fail('expected =');
    at++;
    space();
    const node = value();
    const entry = { start, valueEnd: at, lineStart, section };
    endOfLine();
    entry.end = at;
    section.entries.push(entry);
    define(current, keys, node, entry);
  }
  return root;
}

function plain(node) {
  if (node.type === 'value') return node.data;
  if (node.type === 'array') return node.items.map(plain);
  return Object.fromEntries([...node.map].map(([key, child]) => [key, plain(child)]));
}

function walk(root, path) {
  let node = root;
  const chain = [root];
  for (let depth = 0; depth < path.length; depth++) {
    const next = node.map.get(path[depth]);
    if (!next) return { chain, depth };
    if (depth === path.length - 1) return { chain, depth, found: next };
    if (next.type !== 'table') throw new Unreadable(`"${path.slice(0, depth + 1).join('.')}" is not a table`);
    node = next;
    chain.push(node);
  }
  return { chain, depth: 0 };
}

const keyText = (key) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));
const dotted = (keys) => keys.map(keyText).join('.');
const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const splice = (text, from, to, insert) => text.slice(0, from) + insert + text.slice(to);

function addLine(text, index, line) {
  const eol = eolOf(text);
  const lead = index > 0 && text[index - 1] !== '\n' ? eol : '';
  return splice(text, index, index, lead + line + eol);
}

/** Where a root key goes when the file has none: above the first table and its comment block. */
function rootInsertion(text, root) {
  const headers = [];
  const visit = (node) => {
    if (node.type === 'array') node.items.forEach(visit);
    if (node.type !== 'table') return;
    if (node.section && node.section.headerStart !== null) headers.push(node.section.headerStart);
    node.map.forEach(visit);
  };
  visit(root);
  if (!headers.length) return { index: text.length, gap: false };
  const lines = text.slice(0, Math.min(...headers)).split('\n');
  lines.pop();
  let keep = lines.length;
  while (keep > 0 && lines[keep - 1].trimStart().startsWith('#')) keep--;
  return { index: lines.slice(0, keep).reduce((sum, line) => sum + line.length + 1, 0), gap: true };
}

export const tomlDoc = {
  empty: '',

  check(text) {
    parse(text);
  },

  data(text) {
    return plain(parse(text));
  },

  get(text, path) {
    const { found } = walk(parse(text), path);
    if (!found) return null;
    const value = plain(found);
    const raw = found.start === undefined ? JSON.stringify(value) : text.slice(found.start, found.end);
    return { raw, value };
  },

  set(text, path, raw) {
    const root = parse(text);
    const { chain, depth, found } = walk(root, path);
    if (found) {
      if (found.start === undefined || found.kind === 'inline') throw new Unreadable(`"${dotted(path)}" is a table`);
      return { text: splice(text, found.start, found.end, raw), created: [] };
    }
    const holder = chain.at(-1);
    const rest = path.slice(depth);
    const inline = chain.find((node) => node.kind === 'inline');
    let out;
    let created = [];
    if (inline) {
      const line = `${dotted(rest)} = ${raw}`;
      // A dotted table inside the braces has no entry of its own; its keys do.
      const members = [...holder.map.values()].flatMap((node) => (node.entry ? [node.entry] : node.entries ?? []));
      if (holder.kind !== 'inline') throw new Unreadable(`cannot add to "${dotted(path.slice(0, depth))}"`);
      if (members.length) {
        const end = Math.max(...members.map((entry) => entry.end));
        out = splice(text, end, end, `, ${line}`);
      } else {
        out = splice(text, holder.start, holder.end, `{ ${line} }`);
      }
    } else if (holder === root && rest.length === 1) {
      const last = root.section.entries.at(-1);
      if (last) {
        out = addLine(text, last.end, `${keyText(rest[0])} = ${raw}`);
      } else {
        const { index, gap } = rootInsertion(text, root);
        out = addLine(text, index, `${keyText(rest[0])} = ${raw}${gap ? eolOf(text) : ''}`);
      }
    } else if (rest.length === 1 && holder.kind === 'header') {
      const { entries, headerEnd } = holder.section;
      const after = entries.length ? entries.at(-1).end : headerEnd;
      out = addLine(text, after, `${keyText(rest[0])} = ${raw}`);
    } else if (holder.kind === 'dotted') {
      // The table only exists through dotted keys, so the new key is dotted too.
      const entry = holder.entries.at(-1);
      const base = chain.findLast((node) => node.section === entry.section && node.kind === 'header');
      const from = base ? chain.indexOf(base) : 0;
      const relative = path.slice(from);
      out = addLine(text, entry.end, `${dotted(relative)} = ${raw}`);
    } else {
      const eol = eolOf(text);
      const parent = path.slice(0, -1);
      const gap = text.length === 0 ? '' : text.endsWith('\n') ? eol : eol + eol;
      out = `${text}${gap}[${dotted(parent)}]${eol}${keyText(path.at(-1))} = ${raw}${eol}`;
      created = [parent];
    }
    parse(out);
    return { text: out, created };
  },

  remove(text, path) {
    const { found } = walk(parse(text), path);
    if (!found?.entry) return text;
    const { entry } = found;
    let out;
    if (entry.inline) {
      const holder = entry.inline;
      const before = text.slice(holder.start, entry.start);
      const comma = /,\s*$/.exec(before);
      if (comma) out = splice(text, holder.start + comma.index, entry.end, '');
      else {
        const after = /^\s*,\s*/.exec(text.slice(entry.end));
        out = after ? splice(text, entry.start, entry.end + after[0].length, '') : splice(text, holder.start, holder.end, '{}');
      }
    } else {
      out = splice(text, entry.lineStart, entry.end, '');
    }
    parse(out);
    return out;
  },

  removeIfEmpty(text, path) {
    const { found } = walk(parse(text), path);
    if (!found || found.type !== 'table' || found.map.size || found.kind !== 'header') return text;
    const { headerStart, headerEnd } = found.section;
    let end = headerEnd;
    while (end < text.length && /[ \t\r\n]/.test(text[end])) end++;
    // A comment left under the header is the person's; keep the header with it.
    if (end < text.length && text[end] !== '[') return text;
    let start = headerStart;
    if (end >= text.length) {
      const before = text.slice(0, headerStart);
      start = before.replace(/(\r?\n)(\r?\n)+$/, '$1').length;
    }
    const out = splice(text, start, end, '');
    parse(out);
    return out;
  },
};
