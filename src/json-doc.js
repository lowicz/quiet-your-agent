// Claude Code ignores a settings file that has comments or trailing commas, so
// only strict JSON (a leading BOM is accepted) counts as readable here. Gemini CLI
// does accept comments; editing such a file would have to keep them, so it is refused too.
export class Unreadable extends Error {}

/** Gemini CLI reads its settings with comments taken out; this does the same, leaving strings alone. */
export function withoutComments(text) {
  let out = '';
  for (let at = 0; at < text.length; at++) {
    const c = text[at];
    if (c === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(at, end + 1);
      at = end;
    } else if (c === '/' && text[at + 1] === '/') {
      while (at < text.length && text[at] !== '\n') at++;
      out += '\n';
    } else if (c === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2);
      at = end === -1 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  return out;
}

const WS = new Set([' ', '\t', '\n', '\r']);

function scan(text) {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skip = () => { while (WS.has(text[at])) at++; };
  const string = () => {
    const start = at;
    for (at++; text[at] !== '"'; at++) if (text[at] === '\\') at++;
    at++;
    return JSON.parse(text.slice(start, at));
  };
  const value = () => {
    skip();
    const node = { start: at };
    if (text[at] === '{' || text[at] === '[') {
      const object = text[at] === '{';
      const close = object ? '}' : ']';
      node.type = object ? 'object' : 'array';
      if (object) node.members = [];
      const keys = new Set();
      at++;
      skip();
      while (text[at] !== close) {
        if (object) {
          const keyStart = at;
          const key = string();
          if (keys.has(key)) throw new Unreadable(`the key "${key}" appears twice`);
          keys.add(key);
          skip();
          at++;
          node.members.push({ key, keyStart, value: value() });
        } else {
          value();
        }
        skip();
        if (text[at] === ',') { at++; skip(); }
      }
      at++;
    } else if (text[at] === '"') {
      node.type = 'scalar';
      string();
    } else {
      node.type = 'scalar';
      while (at < text.length && !WS.has(text[at]) && !',]}'.includes(text[at])) at++;
    }
    node.end = at;
    return node;
  };
  return value();
}

function parse(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    let hint = '';
    try {
      JSON.parse(withoutComments(text).replace(/^\uFEFF/, ''));
      hint = '; it has comments, which are not edited here';
    } catch {
      // Something other than comments is wrong with it.
    }
    throw new Unreadable(`not valid JSON (${error.message}${hint})`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Unreadable('the file does not hold a JSON object');
  }
  return { data, root: scan(text) };
}

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

function lineIndent(text, index) {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, index))[0];
}

function walk(root, path) {
  let node = root;
  for (let i = 0; i < path.length; i++) {
    if (node.type !== 'object') throw new Unreadable(`"${path.slice(0, i).join('.')}" is not an object`);
    const member = node.members.find((m) => m.key === path[i]);
    if (!member) return { node, depth: i };
    if (i === path.length - 1) return { node, depth: i, member };
    node = member.value;
  }
  return { node, depth: 0 };
}

function insert(text, object, key, raw) {
  const eol = eolOf(text);
  const pretty = (indent) => raw.replace(/\n/g, eol + indent);
  const entry = (indent) => `${JSON.stringify(key)}: ${pretty(indent)}`;
  const last = object.members.at(-1);
  const multiline = text.slice(object.start, object.end).includes('\n');
  if (!last) {
    const outer = lineIndent(text, object.start);
    const inner = outer + '  ';
    return text.slice(0, object.start) + `{${eol}${inner}${entry(inner)}${eol}${outer}}` + text.slice(object.end);
  }
  const indent = lineIndent(text, last.keyStart);
  const added = multiline ? `,${eol}${indent}${entry(indent)}` : `, ${entry('')}`;
  return text.slice(0, last.value.end) + added + text.slice(last.value.end);
}

export const jsonDoc = {
  empty: '{}\n',

  check(text) {
    parse(text);
  },

  data(text) {
    return parse(text).data;
  },

  /** The value at `path` as { raw, value }, or null when absent. */
  get(text, path) {
    const { root } = parse(text);
    const { member } = walk(root, path);
    if (!member) return null;
    const raw = text.slice(member.value.start, member.value.end);
    return { raw, value: JSON.parse(raw) };
  },

  /** Writes `raw` at `path`; `created` lists the objects that had to be added. */
  set(text, path, raw) {
    const { root } = parse(text);
    const { node, depth, member } = walk(root, path);
    if (member) {
      return { text: text.slice(0, member.value.start) + raw + text.slice(member.value.end), created: [] };
    }
    let nested = raw;
    for (let i = path.length - 1; i > depth; i--) {
      nested = `{\n  ${JSON.stringify(path[i])}: ${nested.replace(/\n/g, '\n  ')}\n}`;
    }
    const created = path.slice(depth + 1).map((_, i) => path.slice(0, depth + 1 + i));
    return { text: insert(text, node, path[depth], nested), created };
  },

  remove(text, path) {
    const { root } = parse(text);
    const { node, member } = walk(root, path);
    if (!member) return text;
    const index = node.members.indexOf(member);
    if (node.members.length === 1) return text.slice(0, node.start) + '{}' + text.slice(node.end);
    if (index === node.members.length - 1) {
      return text.slice(0, node.members[index - 1].value.end) + text.slice(member.value.end);
    }
    return text.slice(0, member.keyStart) + text.slice(node.members[index + 1].keyStart);
  },

  removeIfEmpty(text, path) {
    const current = this.get(text, path);
    return current && JSON.stringify(current.value) === '{}' ? this.remove(text, path) : text;
  },
};
