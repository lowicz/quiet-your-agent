import { createInterface } from 'node:readline';
import { makeContext } from './context.js';
import { FORMATS } from './print.js';
import { print, quiet } from './quiet.js';
import { packageVersion } from './report.js';
import { scan, scanData } from './scan.js';
import { undo } from './undo.js';

const USAGE = `quiet-your-agent - see and turn off what your coding agents do unasked

Usage:
  quiet-your-agent scan           what Claude Code, Codex, Gemini CLI, Qwen Code and listed add-ons do unasked
  quiet-your-agent quiet          show each change, ask, then write it
  quiet-your-agent undo           take back what quiet changed

Options for scan (these write nothing, not even the record of the last scan):
  --json               print the scan as JSON (schema: docs/scan-json.md)
  --check              print what is on and exit 1 if anything listed is on, for CI

Options for quiet:
  --print[=FORMAT]     print the keys it would write and write nothing; FORMAT is
                       fragments (default), json, nix (home-manager) or managed (organizations)
  --telemetry          also turn off usage data and error reports
                       (in Claude Code this also stops feature flags and can remove Remote Control)
  --updates            also turn off update checks and stop the Codex desktop app updating itself
                       (you miss new versions, security fixes included)
  --disable-addons     turn off whole add-ons that have no switch of their own
  --yes                do not ask
  --unmeasured-system  write on a system the list was not measured on

It reads CLAUDE_CONFIG_DIR, CODEX_HOME, GEMINI_CLI_HOME and QWEN_HOME. It never connects to the internet.`;

const SCAN_FLAGS = { '--json': 'json', '--check': 'check' };
const PRINT = /^--print(?:=(.*))?$/;
const FLAGS = {
  '--telemetry': 'telemetry',
  '--updates': 'updates',
  '--disable-addons': 'disableAddons',
  '--yes': 'yes',
  '--unmeasured-system': 'unmeasuredSystem',
};

function asker(input, output) {
  let lines;
  let reader;
  return {
    async ask(question) {
      reader ??= createInterface({ input, terminal: false });
      lines ??= reader[Symbol.asyncIterator]();
      output.write(question);
      const { value = '', done } = await lines.next();
      if (done || !input.isTTY) output.write(`${value}\n`);
      return ['y', 'yes'].includes(value.trim().toLowerCase());
    },
    close: () => reader?.close(),
  };
}

export async function main(argv, { env = process.env, platform = process.platform, input = process.stdin, output = process.stdout } = {}) {
  const out = (line) => output.write(`${line}\n`);
  const [command, ...rest] = argv;
  if (command === '--version' || command === '-v') {
    out(packageVersion());
    return 0;
  }
  if (!command || command === 'help' || argv.includes('--help') || argv.includes('-h')) {
    out(USAGE);
    return command ? 0 : 2;
  }
  const printFormat = (arg) => {
    const match = PRINT.exec(arg);
    return match && (match[1] ?? 'fragments');
  };
  const known = (arg) => (command === 'quiet' && (Object.hasOwn(FLAGS, arg) || FORMATS.includes(printFormat(arg))))
    || (command === 'scan' && Object.hasOwn(SCAN_FLAGS, arg));
  const unknown = rest.find((arg) => !known(arg));
  if (!['scan', 'quiet', 'undo'].includes(command) || unknown) {
    out(`Unknown ${unknown ? `option ${unknown}` : `command ${command}`}.\n\n${USAGE}`);
    return 2;
  }
  if (platform === 'win32') {
    out('Windows is not supported; use it inside WSL.');
    return 1;
  }
  const ctx = makeContext(env, platform);
  const prompt = asker(input, output);
  try {
    if (command === 'scan') {
      const flags = Object.fromEntries(rest.map((arg) => [SCAN_FLAGS[arg], true]));
      return flags.json || flags.check ? scanData(ctx, out, flags) : scan(ctx, out);
    }
    if (command === 'undo') return undo(ctx, out);
    const options = Object.fromEntries(rest.filter((arg) => Object.hasOwn(FLAGS, arg)).map((arg) => [FLAGS[arg], true]));
    const format = rest.map(printFormat).find(Boolean);
    if (format) return print(ctx, out, options, format);
    return await quiet(ctx, out, prompt.ask, options);
  } catch (error) {
    out(`Stopped: ${error.message}`);
    return 1;
  } finally {
    prompt.close();
  }
}
