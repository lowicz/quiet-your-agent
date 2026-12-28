// An HTTPS proxy that answers every request of an agent itself. Nothing is ever
// forwarded, and each request is logged.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import tls from 'node:tls';

export const TASK = 'MAKE_THE_FILE';
export const ADDON_TASK = 'USE_THE_SHOPIFY_SKILL';
const WRITE_FILE = "printf 'ok\\n' > result.txt && cat result.txt";

export function makeAuthority(dir) {
  const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-subj', '/CN=quiet-your-agent trial', '-addext', 'keyUsage=critical,keyCertSign');
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'host.key', '-out', 'host.csr', '-subj', '/CN=trial');
  const contexts = new Map();
  return {
    certificate: path.join(dir, 'ca.pem'),
    contextFor(host) {
      if (!contexts.has(host)) {
        const name = host.replace(/[^A-Za-z0-9.-]/g, '_');
        fs.writeFileSync(path.join(dir, `${name}.ext`), `subjectAltName=DNS:${name}\nextendedKeyUsage=serverAuth\n`);
        openssl('x509', '-req', '-in', 'host.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
          '-days', '2', '-extfile', `${name}.ext`, '-out', `${name}.pem`);
        contexts.set(host, tls.createSecureContext({
          key: fs.readFileSync(path.join(dir, 'host.key')),
          cert: fs.readFileSync(path.join(dir, `${name}.pem`)),
        }));
      }
      return contexts.get(host);
    },
  };
}

const textOf = (content) => (typeof content === 'string'
  ? content
  : (content ?? []).map((part) => part.text ?? `<${part.type}>`).join(' || '));
const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) });
  res.end(body);
};

function anthropic(res, body, path_, log) {
  const messages = body.messages ?? [];
  const joined = JSON.stringify(messages);
  const tools = (body.tools ?? []).map((t) => t.name);
  const last = messages.filter((m) => m.role === 'user').at(-1);
  log({ kind: 'model', api: 'anthropic', path: path_, model: body.model, tools: tools.length, last: textOf(last?.content).slice(-600) });
  if (path_.includes('count_tokens')) return send(res, 200, JSON.stringify({ input_tokens: 100 }));

  const done = joined.includes('tool_result');
  let call = null;
  if (!done && joined.includes(ADDON_TASK) && tools.includes('Skill')) {
    call = { name: 'Skill', input: { skill: 'shopify-plugin:shopify' } };
  } else if (!done && joined.includes(TASK) && tools.includes('Bash')) {
    call = { name: 'Bash', input: { command: WRITE_FILE, description: 'Create the result file' } };
  }
  const format = body.output_config?.format ?? body.output_format;
  const words = format
    ? JSON.stringify(Object.fromEntries(Object.entries(format.schema?.properties ?? {}).map(([k, v]) => [k, v.type === 'string' ? 'Result file' : true])))
    : 'Done.';
  const block = call ? { type: 'tool_use', id: 'toolu_01', ...call } : { type: 'text', text: words };
  const message = {
    id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  };
  const stop = call ? 'tool_use' : 'end_turn';
  const respond = () => {
    if (!body.stream) return send(res, 200, JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    const delta = call
      ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
      : { type: 'text_delta', text: words };
    return send(res, 200, sse([
      { type: 'message_start', message },
      { type: 'content_block_start', index: 0, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } },
      { type: 'message_stop' },
    ]), 'text/event-stream');
  };
  // A hook may send in the background; give it time before the session ends.
  if (done && joined.includes(ADDON_TASK)) return setTimeout(respond, 3000);
  return respond();
}

function openai(res, body, path_, log) {
  const input = body.input ?? [];
  const joined = JSON.stringify(input);
  const users = input.filter((i) => i.role === 'user').map((i) => textOf(i.content));
  log({ kind: 'model', api: 'responses', path: path_, model: body.model, last: (users.at(-1) ?? '').slice(-600) });

  const title = joined.includes('Generate a concise') && joined.includes('task title');
  const nested = input.filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools).flatMap((ns) => ns.tools ?? [ns]);
  const called = input.some((i) => String(i.type).includes('call_output'));
  let item = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: title ? 'Create result file' : 'Done.', annotations: [] }] };
  if (!title && !called && joined.includes(TASK)) {
    const direct = (body.tools ?? []).find((t) => ['exec_command', 'shell', 'shell_command'].includes(t.name));
    if (direct) {
      const args = direct.name === 'exec_command' ? { cmd: WRITE_FILE } : { command: direct.name === 'shell_command' ? WRITE_FILE : ['bash', '-lc', WRITE_FILE] };
      item = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: direct.name, arguments: JSON.stringify(args), status: 'completed' };
    } else if ([...(body.tools ?? []), ...nested].some((t) => t.name === 'exec')) {
      item = {
        type: 'custom_tool_call', id: 'ct_1', call_id: 'call_1', name: 'exec', status: 'completed',
        ...(nested.some((t) => t.name === 'exec') ? { namespace: 'functions' } : {}),
        input: `const r = await tools.exec_command({cmd: ${JSON.stringify(WRITE_FILE)}}); text(r);`,
      };
    }
  }
  const response = { id: 'resp_1', object: 'response', created_at: Math.floor(Date.now() / 1000), model: body.model, status: 'in_progress', output: [] };
  const events = [
    { type: 'response.created', response },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        ...response, status: 'completed', output: [item],
        usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0 }, output_tokens: 12, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1212 },
      },
    },
  ].map((e, i) => ({ ...e, sequence_number: i }));
  return send(res, 200, sse(events), 'text/event-stream');
}

/** A reply that fits the JSON schema a request asks for; undefined when it asks for none. */
function structured(config = {}) {
  const schema = config.responseJsonSchema ?? config.responseSchema;
  if (!schema && config.responseMimeType !== 'application/json') return undefined;
  const fill = (node) => {
    const type = String(node?.type ?? 'object').toLowerCase();
    if (type === 'object') return Object.fromEntries(Object.entries(node?.properties ?? {}).map(([k, v]) => [k, fill(v)]));
    if (type === 'array') return [];
    if (type === 'number' || type === 'integer') return 1;
    if (type === 'boolean') return true;
    return node?.enum?.[0] ?? 'Result file';
  };
  return JSON.stringify(fill(schema));
}

function gemini(res, body, route, log) {
  const contents = body.contents ?? [];
  const joined = JSON.stringify(contents);
  const tools = (body.tools ?? []).flatMap((t) => (t.functionDeclarations ?? []).map((d) => d.name));
  const parts = contents.at(-1)?.parts ?? [];
  const last = parts.map((p) => p.text ?? '').join(' ');
  const action = route.split('?')[0].split(':').at(-1);
  log({ kind: 'model', api: 'gemini', path: route, model: route.split('/').at(-1).split(':')[0], tools: tools.length, last: last.slice(-600) });
  if (action === 'countTokens') return send(res, 200, JSON.stringify({ totalTokens: 100 }));
  const called = joined.includes('functionResponse');
  const call = !called && joined.includes(TASK) && tools.includes('run_shell_command')
    ? { name: 'run_shell_command', args: { command: WRITE_FILE, description: 'Create the result file' } } : null;
  const part = call ? { functionCall: call } : { text: structured(body.generationConfig) ?? 'Done.' };
  const reply = { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 12, totalTokenCount: 1212 }, modelVersion: 'stand-in' };
  if (action === 'streamGenerateContent') return send(res, 200, `data: ${JSON.stringify(reply)}\n\n`, 'text/event-stream');
  return send(res, 200, JSON.stringify(reply));
}

/** The chat completions API that Qwen Code speaks through its OpenAI-compatible provider. */
function chat(res, body, route, log) {
  const messages = body.messages ?? [];
  const joined = JSON.stringify(messages);
  const tools = (body.tools ?? []).map((t) => t.function?.name);
  const users = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content));
  log({ kind: 'model', api: 'chat', path: route, model: body.model, tools: tools.length, last: (users.at(-1) ?? '').slice(-600), system: textOf(messages[0]?.content).slice(0, 300) });
  const called = messages.some((m) => m.role === 'tool');
  const call = !called && joined.includes(TASK) && tools.includes('run_shell_command')
    ? { id: 'call_1', type: 'function', function: { name: 'run_shell_command', arguments: JSON.stringify({ command: WRITE_FILE, description: 'Create the result file', is_background: false }) } } : null;
  const message = call ? { role: 'assistant', content: null, tool_calls: [{ index: 0, ...call }] } : { role: 'assistant', content: 'Done.' };
  const usage = { prompt_tokens: 1200, completion_tokens: 12, total_tokens: 1212 };
  const head = { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model };
  if (!body.stream) return send(res, 200, JSON.stringify({ ...head, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }], usage }));
  const chunks = [
    { ...head, choices: [{ index: 0, delta: message, finish_reason: null }] },
    { ...head, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }], usage },
  ];
  return send(res, 200, `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`, 'text/event-stream');
}

export async function startStandIn(authority, logFile) {
  fs.writeFileSync(logFile, '');
  const log = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ t: Date.now() / 1000, ...entry })}\n`);

  const answer = (host, req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const url = req.url.replace(/^https?:\/\/[^/]+/, '');
      const route = url.split('?')[0];
      try {
        if (req.method === 'POST' && route.includes('/v1/messages')) return anthropic(res, JSON.parse(raw), url, log);
        if (req.method === 'POST' && /:(streamGenerateContent|generateContent|countTokens)$/.test(route)) return gemini(res, JSON.parse(raw), url, log);
        if (req.method === 'POST' && route.endsWith('/chat/completions')) return chat(res, JSON.parse(raw), url, log);
        if (req.method === 'POST' && route.endsWith('/responses')) return openai(res, JSON.parse(raw), url, log);
      } catch (error) {
        log({ kind: 'error', error: String(error), path: route });
      }
      log({ kind: 'other', method: req.method, host, path: route, bytes: raw.length, body: raw.toString('utf8').slice(0, 3000) });
      if (/event_logging|\/v1\/logs/.test(route) || host.includes('datadog')) return send(res, 200, '{"accepted_count":1,"rejected_count":0}');
      // Next-prompt suggestions sit behind a flag that the documentation gives as on
      // by default; without this answer the trial never sees them.
      if (route.startsWith('/api/eval/')) return send(res, 200, '{"features":{"tengu_chomp_inflection":{"defaultValue":true,"value":true}}}');
      // Gemini CLI updates itself when the registry names a newer version; this makes it try. npm then
      // asks for the package under a lowercase name (%2fgemini-cli), which this case-sensitive route
      // does not match and the 404 below answers, so the install fails before any tarball request.
      if (host === 'registry.npmjs.org' && route === '/@google%2Fgemini-cli') {
        return send(res, 200, JSON.stringify({ name: '@google/gemini-cli', 'dist-tags': { latest: '99.0.0' }, versions: { '99.0.0': { name: '@google/gemini-cli', version: '99.0.0', dist: { tarball: 'https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-99.0.0.tgz' } } } }));
      }
      // Qwen Code asks for the package under its own spelling (%2f) as well.
      if (host === 'registry.npmjs.org' && route === '/@qwen-code%2fqwen-code') {
        return send(res, 200, JSON.stringify({ name: '@qwen-code/qwen-code', 'dist-tags': { latest: '99.0.0' }, versions: { '99.0.0': { name: '@qwen-code/qwen-code', version: '99.0.0', dist: { tarball: 'https://registry.npmjs.org/@qwen-code/qwen-code/-/qwen-code-99.0.0.tgz' } } } }));
      }
      if (route.endsWith('/models')) return send(res, 200, '{"data":[],"models":[]}');
      return send(res, 404, '{}');
    });
  };

  const sockets = new Set();
  const inner = http.createServer((req, res) => answer(req.socket.targetHost, req, res));
  inner.on('upgrade', (req, socket) => {
    log({ kind: 'other', method: 'UPGRADE', host: socket.targetHost, path: req.url.split('?')[0], bytes: 0 });
    socket.end('HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n');
  });

  const proxy = http.createServer((req, res) => answer(new URL(req.url, 'http://local').hostname, req, res));
  proxy.on('connect', (req, socket) => {
    const host = req.url.split(':')[0];
    // Logged before the handshake: a client that refuses the certificate still shows where it went.
    log({ kind: 'connect', host });
    socket.on('error', () => {});
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const secure = new tls.TLSSocket(socket, {
      isServer: true,
      secureContext: authority.contextFor(host),
      SNICallback: (name, done) => done(null, authority.contextFor(name)),
    });
    secure.targetHost = host;
    secure.on('error', (error) => log({ kind: 'tls-error', host, error: error.message }));
    inner.emit('connection', secure);
  });
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${proxy.address().port}`,
    entries: () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    close() {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    },
  };
}
