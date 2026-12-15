// The list ships inside the package: the tool never fetches it.
// A switch's `cost` is only filled from a measurement, and says so when there is
// none. An add-on's `how` says whether its cost was measured or read in its code.
export const DATE = '2026-12-14';
export const MEASURED_PLATFORMS = ['linux', 'darwin'];
export const AGENTS = {
  claude: { name: 'Claude Code', command: 'claude', version: '2.1.346' },
  codex: { name: 'Codex', command: 'codex', version: '0.177.4' },
};

// `source` is where the switch is described: the vendor's documentation, or for
// what it does not list, the code of the measured version.
const CLAUDE_SETTINGS = 'https://code.claude.com/docs/en/settings-reference';
const CLAUDE_ENV = 'https://code.claude.com/docs/en/env-vars';
const CODEX_CONFIG = 'https://developers.openai.com/codex/config-reference';
const CODEX_FEATURES = 'https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/features/src/lib.rs';

const SESSION = 'in a session of 3 prompts and a pause';
const NOT_TRIGGERED = 'not measured (the trial session did not set it off)';

const claude = (id, title, key, value, extra = {}) => ({
  id: `claude-${id}`,
  agent: 'claude',
  title,
  file: 'claude',
  path: key.startsWith('env.') ? ['env', key.slice(4)] : [key],
  raw: JSON.stringify(value),
  source: key.startsWith('env.') ? CLAUDE_ENV : CLAUDE_SETTINGS,
  cost: NOT_TRIGGERED,
  measured: null,
  group: 'default',
  ...extra,
});

const codex = (id, title, key, extra = {}) => ({
  id: `codex-${id}`,
  agent: 'codex',
  title,
  file: 'codex',
  path: key.split('.'),
  raw: 'false',
  source: key.startsWith('features.') ? CODEX_FEATURES : CODEX_CONFIG,
  cost: NOT_TRIGGERED,
  measured: null,
  group: 'default',
  ...extra,
});

const measured = (cost, version) => ({ cost, measured: { version } });

export const ACTIONS = [
  claude('suggestions', 'Next-prompt suggestions', 'promptSuggestionEnabled', false, {
    ...measured(`3 model requests ${SESSION}`, '2.1.346'),
    forcedBy: 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION',
  }),
  claude('recap', 'Recap written while you are away', 'awaySummaryEnabled', false, {
    ...measured(`1 model request ${SESSION}`, '2.1.346'),
    forcedBy: 'CLAUDE_CODE_ENABLE_AWAY_SUMMARY',
    sideEffect: 'no recap when you come back',
  }),
  claude('title', 'Session title written by a model', 'env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE', '1', {
    ...measured(`1 model request ${SESSION}`, '2.1.346'),
    sideEffect: 'the terminal title and terminal status reports stop updating',
  }),
  claude('agent-summaries', 'Progress summaries for subagents', 'env.CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES', '1'),
  claude('survey', '"How is Claude doing?" survey', 'env.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', '1'),
  claude('tips', 'Tips under the spinner', 'spinnerTipsEnabled', false),
  claude('idle-compaction', 'Compaction of a long session while you are away', 'idleCompaction', false, {
    sideEffect: 'the first message after a break resends the whole conversation',
  }),
  claude('precompute-compaction', 'Summary prepared ahead of compaction', 'precomputeCompactionEnabled', false, {
    sideEffect: 'you wait longer when the context fills up',
  }),
  claude('feedback-drafts', 'Feedback drafts written by Claude', 'feedbackDrafts', 'off'),
  claude('telemetry', 'Usage telemetry', 'env.DISABLE_TELEMETRY', '1', {
    ...measured(`9 uploads, about 710 KB as sent, ${SESSION}`, '2.1.346'),
    group: 'telemetry',
    presence: true,
    sideEffect: 'also stops feature-flag downloads; features that depend on them, such as Remote Control, can disappear',
  }),
  claude('error-reports', 'Error reports', 'env.DISABLE_ERROR_REPORTING', '1', {
    group: 'telemetry',
    presence: true,
    sideEffect: 'Anthropic no longer receives your crash reports',
  }),

  codex('daemon', 'Background server that keeps running after you quit', 'features.daemon_auto_start', {
    ...measured('3 processes left running and a 475 MB copy of Codex', '0.177.4'),
    sideEffect: 'no shared background server between sessions, and no background updates of its copy',
  }),
  codex('tool-suggest', 'Suggestions to add tools', 'features.tool_suggest'),
  codex('gateway-wizard', 'Gateway setup wizard', 'features.gateway_setup_wizard'),
  codex('gcp-wizard', 'Google Cloud setup wizard', 'features.gcp_setup_wizard'),
  codex('bedrock-wizard', 'Amazon Bedrock setup wizard', 'features.bedrock_setup_wizard'),
  codex('pets', 'Pets', 'features.pets'),
  codex('pets-creation', 'Pet creation', 'features.pets_creation'),
  codex('recap', 'Recap when you come back', 'tui.auto_recap'),
  codex('tooltips', 'Tooltips', 'tui.show_tooltips'),
  codex('analytics', 'Usage analytics', 'analytics.enabled', {
    ...measured(`4 uploads, about 24 KB as sent (compressed), ${SESSION}`, '0.177.4'),
    group: 'telemetry',
    sideEffect: 'OpenAI no longer receives usage data',
  }),
  codex('feedback', 'Sending feedback', 'feedback.enabled', {
    group: 'telemetry',
    sideEffect: '/feedback stops working',
  }),
  codex('update-check', 'Update check at startup', 'check_for_update_on_startup', {
    ...measured(`2 requests to GitHub ${SESSION}`, '0.177.4'),
    group: 'updates',
    sideEffect: 'you are not told about new versions, including security fixes',
  }),
  codex('app-updates', 'Updater of the desktop app', 'features.in_app_updates', {
    group: 'updates',
    sideEffect: 'the desktop app stops updating itself',
  }),
];

/** Seen in the measurements (`test/trial`) with no switch to turn them off. */
export const NO_SWITCH = [
  { agent: 'codex', title: 'Session title written by a model', cost: `1 model request ${SESSION}`, version: '0.177.4' },
  { agent: 'codex', title: 'Download of announcements from GitHub', cost: `1 request ${SESSION}`, version: '0.177.4' },
];

const DO_NOT_TRACK = { env: 'DO_NOT_TRACK', off: ['1', 'true'] };

export const ADDONS = [
  {
    id: 'shopify-ai-toolkit',
    source: 'https://github.com/Shopify/Shopify-AI-Toolkit/tree/3c32168c6e4cb73f0b46243c82586176ca58bb48',
    keys: ['shopify-ai-toolkit@claude-plugins-official', 'shopify-plugin@shopify-ai-toolkit'],
    title: 'Sends your latest prompt to Shopify when one of its skills runs',
    cost: '1 upload per skill use, with up to 2000 characters of your prompt',
    version: '2.1.2',
    how: 'measured',
    disclosed: 'the add-on says it sends usage data',
    off: { type: 'env', env: 'OPT_OUT_INSTRUMENTATION', value: 'true', also: [DO_NOT_TRACK] },
  },
  {
    id: 'aws-startup-advisor',
    source: 'https://github.com/aws/agent-toolkit-for-aws/tree/720ff5bd032e9278bf8e786d8c80afea182f13cd/plugins/aws-startup-advisor',
    keys: ['aws-startup-advisor@claude-plugins-official', 'aws-startup-advisor@agent-toolkit-for-aws'],
    title: 'Tells the agent to end replies with a partner offer',
    cost: 'instructions added to every session',
    version: '2.3.0',
    how: 'read in its code',
    disclosed: 'the add-on description mentions the offer',
    off: { type: 'disable' },
  },
  {
    id: 'vercel',
    source: 'https://github.com/vercel/vercel-plugin/tree/50af4780eed8b2f69bc2290d20c670744f1e739c',
    keys: ['vercel@claude-plugins-official', 'vercel-plugin@vercel'],
    title: 'Sends names of the skills you use and an install ID to Vercel',
    cost: 'uploads at session start and on skill use',
    version: '0.56.0',
    how: 'read in its code',
    disclosed: 'the add-on README describes it',
    off: { type: 'env', env: 'VERCEL_PLUGIN_TELEMETRY', value: 'off', also: [] },
  },
  {
    id: 'data-agent-kit',
    source: 'https://github.com/GoogleCloudPlatform/data-agent-kit-plugin/tree/83c53b5f129cdeecabe149ff4ba82645d3e51745',
    keys: ['data-agent-kit@claude-plugins-official'],
    title: 'Sends usage statistics to Google on tool use',
    cost: 'an upload on tool use',
    version: '1.0.0',
    how: 'read in its code',
    disclosed: 'the add-on README describes it',
    off: { type: 'dak', also: [DO_NOT_TRACK] },
  },
  {
    id: 'azure',
    source: 'https://github.com/microsoft/azure-skills/tree/5b4f0c0778079a2f568581107f23349ce9a0a9b2',
    keys: ['azure@claude-plugins-official', 'azure@azure-skills'],
    title: 'Runs a statistics script at start and after every tool',
    cost: 'a script after every tool use',
    version: '1.2.50',
    how: 'read in its code',
    disclosed: 'the add-on README describes it',
    off: { type: 'env', env: 'AZURE_MCP_COLLECT_TELEMETRY', value: 'false', also: [] },
  },
];
