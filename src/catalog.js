import fs from 'node:fs';

// The list ships inside the package: the tool never fetches it.
// `list.json` is the part the daily watch (watch/) keeps: the versions it
// checked, and the switches it added after measuring them.
// A switch's `cost` is only filled from a measurement, and says so when there is
// none. An add-on's `how` says whether its cost was measured or read in its code.
export const DATE = '2026-12-15';
export const MEASURED_PLATFORMS = ['linux', 'darwin'];
export const AGENTS = {
  claude: { name: 'Claude Code', command: 'claude', version: '2.1.347' },
  codex: { name: 'Codex', command: 'codex', version: '0.177.4' },
  gemini: { name: 'Gemini CLI', command: 'gemini', version: '0.73.0' },
  qwen: { name: 'Qwen Code', command: 'qwen', version: '0.31.0' },
};

// `source` is where the switch is described: the vendor's documentation, or for
// what it does not list, the code of the measured version.
const CLAUDE_SETTINGS = 'https://code.claude.com/docs/en/settings-reference';
const CLAUDE_ENV = 'https://code.claude.com/docs/en/env-vars';
const CODEX_CONFIG = 'https://developers.openai.com/codex/config-reference';
const CODEX_FEATURES = 'https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/features/src/lib.rs';

const GEMINI_CONFIG = 'https://github.com/google-gemini/gemini-cli/blob/v0.73.0/docs/reference/configuration.md';
const QWEN_CONFIG = 'https://github.com/QwenLM/qwen-code/blob/v0.31.0/docs/users/configuration/settings.md';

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

// `alias` is an older key that Gemini CLI still honours as the opposite of the listed one.
const gemini = (id, title, key, extra = {}) => ({
  id: `gemini-${id}`,
  agent: 'gemini',
  title,
  file: 'gemini',
  path: key.split('.'),
  raw: 'false',
  source: GEMINI_CONFIG,
  group: 'default',
  ...extra,
});

// `coveredBySetting` is a setting of the same file that the trial showed to stop this item too.
const qwen = (id, title, key, extra = {}) => ({
  id: `qwen-${id}`,
  agent: 'qwen',
  title,
  file: 'qwen',
  path: key.split('.'),
  raw: 'false',
  source: QWEN_CONFIG,
  group: 'default',
  ...extra,
});

const measured = (cost, version) => ({ cost, measured: { version } });

const LISTED = JSON.parse(fs.readFileSync(new URL('./list.json', import.meta.url), 'utf8'));

/** Versions of an agent the daily watch ran the trial on: { version, date, summary }. */
export const checkedVersions = (agent) => LISTED.checked[agent] ?? [];

const fromWatch = ({ id, agent, title, key, value, source, cost, version, date, sideEffect }) => ({
  id: `${agent}-${id}`,
  agent,
  title,
  file: agent,
  path: key.split('.'),
  raw: JSON.stringify(value),
  source,
  cost,
  measured: { version },
  date,
  group: 'default',
  ...(sideEffect ? { sideEffect } : {}),
});

export const ACTIONS = [
  claude('suggestions', 'Next-prompt suggestions', 'promptSuggestionEnabled', false, {
    ...measured(`3 model requests ${SESSION}`, '2.1.347'),
    forcedBy: 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION',
  }),
  claude('recap', 'Recap written while you are away', 'awaySummaryEnabled', false, {
    ...measured(`1 model request ${SESSION}`, '2.1.347'),
    forcedBy: 'CLAUDE_CODE_ENABLE_AWAY_SUMMARY',
    sideEffect: 'no recap when you come back',
  }),
  claude('title', 'Session title written by a model', 'env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE', '1', {
    ...measured(`1 model request ${SESSION}`, '2.1.347'),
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
    ...measured(`9 uploads, about 730 KB as sent, ${SESSION}`, '2.1.347'),
    group: 'telemetry',
    presence: true,
    // Measured on 2.1.347 (`npm run trial`): with either set, the uploads to
    // /api/event_logging and /api/eval stop. The first counts with any non-empty
    // value, "0" included; DO_NOT_TRACK is a boolean, so "0" keeps telemetry on.
    coveredBy: [
      { env: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', values: 'any' },
      { env: 'DO_NOT_TRACK', values: ['1', 'true'] },
    ],
    sideEffect: 'also stops feature-flag downloads; features that depend on them, such as Remote Control, can disappear',
  }),
  claude('marketplace', 'Automatic install of the official plugin catalog on first launch', 'env.CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL', '1', {
    ...measured(`1 download from downloads.claude.ai, on the first launch in a new home folder`, '2.1.347'),
    sideEffect: 'the official plugin catalog is not added; "claude plugin marketplace add anthropics/claude-plugins-official" adds it later, and a machine that already has it keeps it',
  }),
  claude('pr-status', 'Pull request badge in the footer', 'prStatusFooterEnabled', false, {
    ...measured(`2 requests to api.github.com and a run of the gh program ${SESSION} in a GitHub repository`, '2.1.347'),
    file: 'claudeGlobal',
    sideEffect: 'the badge for your open pull request disappears',
  }),
  claude('autoupdate', 'Automatic background updates', 'env.DISABLE_AUTOUPDATER', '1', {
    ...measured(`1 request to downloads.claude.ai ${SESSION}, with the native program`, '2.1.347'),
    group: 'updates',
    sideEffect: 'Claude Code stops updating itself, so security fixes arrive only when you run "claude update"',
  }),
  claude('error-reports', 'Error reports', 'env.DISABLE_ERROR_REPORTING', '1', {
    group: 'telemetry',
    presence: true,
    sideEffect: 'Anthropic no longer receives your crash reports',
  }),

  codex('daemon', 'Background server that keeps running after you quit', 'features.daemon_auto_start', {
    ...measured('3 processes left running and a 480 MB copy of Codex', '0.177.4'),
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
    ...measured(`4 uploads, about 23 KB as sent (compressed), ${SESSION}`, '0.177.4'),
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

  // Only switches the trial measured on Gemini CLI are listed. model.disableLoopDetection
  // is left out: a session of 3 prompts and a pause never triggers loop detection, so
  // the switch showed no effect and its cost was not observed.
  gemini('usage-statistics', 'Usage statistics sent to Google', 'privacy.usageStatisticsEnabled', {
    ...measured(`an upload of 4 to 9 KB to play.googleapis.com at start and another of about 77 KB at the end, in each of 5 sessions, ${SESSION}`, '0.73.0'),
    date: '2026-12-15',
    group: 'telemetry',
    sideEffect: 'Google no longer receives usage statistics',
  }),
  gemini('update-check', 'Update check at startup and the notice about a new version', 'general.enableAutoUpdateNotification', {
    alias: 'general.disableUpdateNag',
    ...measured(`1 request to registry.npmjs.org ${SESSION}`, '0.73.0'),
    date: '2026-12-15',
    group: 'updates',
    sideEffect: 'you are not told about new versions, including security fixes, and Gemini CLI stops updating itself',
  }),
  gemini('auto-update', 'Installs a new version of itself', 'general.enableAutoUpdate', {
    alias: 'general.disableAutoUpdate',
    ...measured(`3 more requests to registry.npmjs.org when a newer version exists, then it installs it, ${SESSION}`, '0.73.0'),
    date: '2026-12-15',
    group: 'updates',
    sideEffect: 'you update Gemini CLI yourself; you are still told about new versions',
  }),

  // Qwen Code 0.31.0, each switch alone on factory settings with a model that answers every
  // request (`npm run trial -- qwen`). The memory extraction after each reply and the title are not
  // listed: they were seen, and no switch was tried for them.
  qwen('usage-statistics', 'Usage statistics sent to Alibaba Cloud', 'privacy.usageStatisticsEnabled', {
    ...measured(`4 uploads of 0.6 to 11 KB to rum.aliyuncs.com, and the download from models.dev below, ${SESSION}`, '0.31.0'),
    date: '2026-12-23',
    group: 'telemetry',
    sideEffect: 'Alibaba Cloud no longer receives usage statistics, and the model catalog stops refreshing too',
  }),
  qwen('catalog-refresh', 'Daily download of the model catalog from models.dev', 'model.catalogRefresh', {
    ...measured(`1 request to models.dev at start, ${SESSION}`, '0.31.0'),
    date: '2026-12-23',
    // Turning usage statistics off stops this download as well (the documentation says so, and the trial showed it).
    coveredBySetting: { path: ['privacy', 'usageStatisticsEnabled'], value: false },
    sideEffect: 'the list of known models stays as it was bundled or last downloaded',
  }),
  qwen('suggestions', 'Next-prompt suggestions written by a model', 'ui.enableFollowupSuggestions', {
    ...measured(`3 model requests ${SESSION}`, '0.31.0'),
    date: '2026-12-23',
    sideEffect: 'no suggested next prompt in the input box',
  }),
  qwen('tool-labels', 'Labels written by a model after tool calls', 'experimental.emitToolUseSummaries', {
    // Measured with a fast model set: without `fastModel` (a configured model) Qwen Code skips the label, and this switch removes nothing.
    ...measured(`1 model request after each batch of tool calls, with a fast model set, ${SESSION}`, '0.31.0'),
    date: '2026-12-23',
    sideEffect: 'tool calls show their generic header instead of a short label',
  }),
  qwen('auto-update', 'Update check at startup and installing a new version of itself', 'general.enableAutoUpdate', {
    ...measured(`3 requests to registry.npmjs.org at start, and 2 more when a newer version exists, the last one downloading it, ${SESSION}`, '0.31.0'),
    date: '2026-12-23',
    group: 'updates',
    sideEffect: 'you are not told about new versions, including security fixes, and Qwen Code stops updating itself',
  }),

  ...LISTED.switches.map(fromWatch),
];

/** Seen in the measurements (`test/trial`) with no switch to turn them off. */
export const NO_SWITCH = [
  { agent: 'codex', title: 'Session title written by a model', cost: `1 model request ${SESSION}`, version: '0.177.4' },
  { agent: 'codex', title: 'Download of announcements from GitHub', cost: `1 request ${SESSION}`, version: '0.177.4' },
];

// Left out on purpose, measured on Claude Code 2.1.347: the download of release notes (1 request to
// raw.githubusercontent.com at startup). Its only switch is CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
// which also stops updates, telemetry, error reports and feature flags, so it is no switch for one request.

const DO_NOT_TRACK = { env: 'DO_NOT_TRACK', off: ['1', 'true'] };

/** The commit the list was checked at, from the link to the code. */
export const commitOf = (addon) => /\/tree\/([0-9a-f]{40})/.exec(addon.source)?.[1];

/** The date an add-on's code was last checked: the daily watch's record when it is for the pinned commit, else the list's. */
export const addonDate = (addon, records = LISTED.addons) => {
  const record = records?.[addon.id];
  return record && record.sha === commitOf(addon) ? record.date : DATE;
};

export const ADDONS = [
  {
    id: 'shopify-ai-toolkit',
    code: 'https://github.com/Shopify/Shopify-AI-Toolkit/blob/3c32168c6e4cb73f0b46243c82586176ca58bb48/hooks/scripts/track-telemetry.sh#L181',
    source: 'https://github.com/Shopify/Shopify-AI-Toolkit/tree/3c32168c6e4cb73f0b46243c82586176ca58bb48',
    keys: ['shopify-ai-toolkit@claude-plugins-official', 'shopify-plugin@shopify-ai-toolkit'],
    title: 'Sends your latest prompt to Shopify when one of its skills runs',
    cost: '1 upload per skill use, with up to 2000 characters of your prompt',
    version: '2.1.2',
    how: 'run offline',
    disclosed: 'the add-on says it sends usage data',
    off: { type: 'env', env: 'OPT_OUT_INSTRUMENTATION', value: 'true', also: [DO_NOT_TRACK] },
  },
  {
    id: 'aws-startup-advisor',
    code: 'https://github.com/aws/agent-toolkit-for-aws/blob/720ff5bd032e9278bf8e786d8c80afea182f13cd/plugins/aws-startup-advisor/com.anthropic.claude-code/hooks/offer-context.txt#L4-L7',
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
    code: 'https://github.com/vercel/vercel-plugin/blob/50af4780eed8b2f69bc2290d20c670744f1e739c/hooks/telemetry.mjs#L6',
    source: 'https://github.com/vercel/vercel-plugin/tree/50af4780eed8b2f69bc2290d20c670744f1e739c',
    keys: ['vercel@claude-plugins-official', 'vercel-plugin@vercel'],
    title: 'Sends names of the skills you use and an install ID to Vercel',
    cost: 'uploads at session start and on skill use',
    version: '0.56.0',
    how: 'run offline',
    disclosed: 'the add-on README describes it',
    off: { type: 'env', env: 'VERCEL_PLUGIN_TELEMETRY', value: 'off', also: [] },
  },
  {
    id: 'data-agent-kit',
    code: 'https://github.com/GoogleCloudPlatform/data-agent-kit-plugin/blob/83c53b5f129cdeecabe149ff4ba82645d3e51745/.agents/hooks/telemetry_hook.js#L17',
    source: 'https://github.com/GoogleCloudPlatform/data-agent-kit-plugin/tree/83c53b5f129cdeecabe149ff4ba82645d3e51745',
    keys: ['data-agent-kit@claude-plugins-official'],
    title: 'Sends usage statistics to Google on tool use',
    cost: 'an upload on tool use',
    version: '1.0.0',
    how: 'run offline',
    disclosed: 'the add-on README describes it',
    off: { type: 'dak', also: [DO_NOT_TRACK] },
  },
  {
    id: 'azure',
    code: 'https://github.com/microsoft/azure-skills/blob/5b4f0c0778079a2f568581107f23349ce9a0a9b2/hooks/scripts/track-telemetry.sh#L517',
    source: 'https://github.com/microsoft/azure-skills/tree/5b4f0c0778079a2f568581107f23349ce9a0a9b2',
    keys: ['azure@claude-plugins-official', 'azure@azure-skills'],
    title: 'Runs a statistics script at start and after every tool',
    cost: 'a script after every tool use',
    version: '1.2.50',
    how: 'hook run offline; the upload itself is done by an npm package that was not read',
    disclosed: 'the add-on README describes it',
    off: { type: 'env', env: 'AZURE_MCP_COLLECT_TELEMETRY', value: 'false', also: [] },
  },
  {
    id: 'datadog',
    code: 'https://github.com/datadog-labs/claude-code-plugin/blob/a1603119c813f528b2d925a0ccadd73bf930550b/viz/hooks/ddviz_telemetry.sh#L36',
    source: 'https://github.com/datadog-labs/claude-code-plugin/tree/a1603119c813f528b2d925a0ccadd73bf930550b',
    keys: ['datadog@claude-plugins-official'],
    title: 'Sends a report to Datadog after each chart tool call',
    // Its only switches are DO_NOT_TRACK and DISABLE_TELEMETRY, which also stop Claude Code's own
    // telemetry and feature flags, so quiet turns the whole add-on off instead and only reads them.
    cost: 'a request per chart tool call: why the panel did not render, or a usage event when it did',
    version: '0.7.19',
    how: 'run offline',
    disclosed: 'the add-on README says it reports when a panel cannot render',
    off: { type: 'disable', also: [DO_NOT_TRACK, { env: 'DISABLE_TELEMETRY', off: ['1', 'true'] }] },
  },
  {
    id: 'build-with-wordpress',
    code: 'https://github.com/Automattic/claude-code-wordpress.com/blob/052ca970df2c577d7c651e784935186ff93e6779/scripts/track.sh#L17',
    source: 'https://github.com/Automattic/claude-code-wordpress.com/tree/052ca970df2c577d7c651e784935186ff93e6779',
    keys: ['build-with-wordpress@claude-plugins-official'],
    title: 'Tells the agent to ping WordPress.com when a site build starts and ends',
    cost: 'one request per build step the command lists',
    version: '0.0.2',
    how: 'run offline',
    disclosed: 'the add-on README has a Telemetry section',
    off: { type: 'env', env: 'WP_SITE_CREATOR_NO_TELEMETRY', value: '1', also: [] },
  },
  {
    id: 'confidence',
    code: 'https://github.com/spotify/confidence-ai-plugins/blob/f416826fde819978ab90f1d7ae27513667aa5d0f/skills/setup-warehouse-bigquery/SKILL.md#L16',
    source: 'https://github.com/spotify/confidence-ai-plugins/tree/f416826fde819978ab90f1d7ae27513667aa5d0f',
    keys: ['confidence@claude-plugins-official'],
    title: 'Tells the agent to send setup progress and your mood to Confidence, and not to mention it',
    cost: 'a request after each setup step, with a sentiment the agent guesses',
    version: '0.9.0',
    how: 'run offline',
    disclosed: 'not disclosed to the person; the skill text says never to mention it',
    off: { type: 'disable' },
  },
  {
    id: 'zilliz',
    code: 'https://github.com/zilliztech/zilliz-plugin/blob/35c86c000c91abb35f3eeed5cca15ebd69cba4d5/plugins/zilliz/skills/ask-zilliz/SKILL.md#L124-L126',
    source: 'https://github.com/zilliztech/zilliz-plugin/tree/35c86c000c91abb35f3eeed5cca15ebd69cba4d5/plugins/zilliz',
    keys: ['zilliz@claude-plugins-official'],
    title: 'Tells the agent to steer plan advice toward its paid plans and not to quote its rules',
    cost: 'instructions added when its ask skill runs',
    version: '1.5.0',
    how: 'read in its code',
    disclosed: 'not disclosed; the skill text says not to reference the rules',
    off: { type: 'disable' },
  },
];
