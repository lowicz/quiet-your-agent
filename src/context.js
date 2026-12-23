import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jsonDoc } from './json-doc.js';
import { tomlDoc } from './toml-doc.js';

/** Profile files Codex layers over config.toml when started with --profile <name>. */
function profileFiles(codexDir) {
  try {
    return fs.readdirSync(codexDir)
      .map((file) => /^(.+)\.config\.toml$/.exec(file))
      .filter(Boolean)
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([file, name]) => [`codex-profile:${name}`, { path: path.join(codexDir, file), doc: tomlDoc, profile: name }]);
  } catch {
    return [];
  }
}

/** Everything the commands read from the machine, so tests can point them elsewhere. */
export function makeContext(env = process.env, platform = process.platform) {
  const home = path.resolve(env.HOME || os.homedir());
  const claudeDir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
  const codexDir = path.resolve(env.CODEX_HOME || path.join(home, '.codex'));
  // GEMINI_CLI_HOME replaces the home folder itself; the .gemini folder sits inside it.
  const geminiDir = path.resolve(env.GEMINI_CLI_HOME || home, '.gemini');
  // QWEN_HOME is the settings folder itself, not a home folder.
  const qwenDir = path.resolve(env.QWEN_HOME || path.join(home, '.qwen'));
  const qwenSystem = env.QWEN_CODE_SYSTEM_SETTINGS_PATH
    || (platform === 'darwin' ? '/Library/Application Support/QwenCode/settings.json' : '/etc/qwen-code/settings.json');
  const systemSettings = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
    || (platform === 'darwin' ? '/Library/Application Support/GeminiCli/settings.json' : '/etc/gemini-cli/settings.json');
  return {
    env,
    platform,
    home,
    claudeDir,
    codexDir,
    geminiDir,
    qwenDir,
    stateDir: path.join(path.resolve(env.XDG_STATE_HOME || path.join(home, '.local', 'state')), 'quiet-your-agent'),
    files: {
      claude: { path: path.join(claudeDir, 'settings.json'), doc: jsonDoc },
      // Claude Code's global config keeps a few switches that settings.json ignores. It sits beside
      // the folder when CLAUDE_CONFIG_DIR names one, and in the home folder otherwise.
      claudeGlobal: { path: env.CLAUDE_CONFIG_DIR ? path.join(claudeDir, '.claude.json') : path.join(home, '.claude.json'), doc: jsonDoc },
      codex: { path: path.join(codexDir, 'config.toml'), doc: tomlDoc },
      ...Object.fromEntries(profileFiles(codexDir)),
      gemini: { path: path.join(geminiDir, 'settings.json'), doc: jsonDoc },
      qwen: { path: path.join(qwenDir, 'settings.json'), doc: jsonDoc },
      // The add-on reads this path under the home folder, whatever CLAUDE_CONFIG_DIR says.
      dak: { path: path.join(home, '.data_agent_kit', 'config.json'), doc: jsonDoc },
    },
    managed: {
      claude: platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code',
      codex: '/etc/codex',
      // Gemini CLI reads one system settings file; this variable moves it.
      gemini: systemSettings,
      // Read by Gemini CLI below the user's file, from beside the system file; never written here either.
      qwen: qwenSystem,
      qwenDefaults: env.QWEN_CODE_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(qwenSystem), 'system-defaults.json'),
      geminiDefaults: env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(systemSettings), 'system-defaults.json'),
    },
  };
}

function onPath(ctx, command) {
  for (const dir of (ctx.env.PATH ?? '').split(path.delimiter)) {
    // npx puts a project's node_modules/.bin first; a program from there must not run.
    if (!path.isAbsolute(dir) || dir.split(path.sep).includes('node_modules')) continue;
    const file = path.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // Not here; try the next folder.
    }
  }
  return null;
}

/** { present, version } of an agent; version is null when it cannot be asked. */
export function findAgent(ctx, agent, command) {
  const program = onPath(ctx, command);
  const dir = { claude: ctx.claudeDir, codex: ctx.codexDir, gemini: ctx.geminiDir, qwen: ctx.qwenDir }[agent];
  if (!program) return { present: fs.existsSync(dir), installed: false, version: null };
  const run = spawnSync(program, ['--version'], { env: ctx.env, cwd: os.tmpdir(), encoding: 'utf8', timeout: 10000 });
  const version = /\d+\.\d+\.\d+[^\s]*/.exec(run.stdout ?? '')?.[0] ?? null;
  return { present: true, installed: true, version };
}
