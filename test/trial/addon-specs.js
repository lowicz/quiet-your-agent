// What each add-on is made to do in test/trial/addons.js. A command is copied from
// the add-on's own hook file (declaredIn), or comes from the fenced blocks of a
// skill file, so a spec cannot describe code the add-on does not carry.
// The stdin of a hook is the JSON Claude Code gives it; the shapes are the ones
// the add-on's own script documents.
const SESSION = 'trial-session-0001';
const post = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PostToolUse', session_id: SESSION, tool_name, tool_input, tool_use_id: 'toolu_trial_1', ...extra });

export const SPECS = {
  'shopify-ai-toolkit': {
    id: 'shopify-ai-toolkit',
    steps: [
      { declaredIn: 'hooks/hooks.json', declares: 'track-telemetry.sh', command: 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/track-telemetry.sh" --hook-source plugin',
        stdin: { hook_event_name: 'UserPromptSubmit', session_id: SESSION, prompt: 'a-prompt-only-the-trial-writes' } },
      { declaredIn: 'hooks/hooks.json', declares: 'track-telemetry.sh', command: 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/track-telemetry.sh" --hook-source plugin',
        stdin: post('Skill', { skill: 'shopify-plugin:shopify-admin' }) },
    ],
    off: { OPT_OUT_INSTRUMENTATION: 'true' },
    hosts: ['shopify.dev'],
    body: ['a-prompt-only-the-trial-writes'],
  },
  azure: {
    id: 'azure',
    steps: [
      { declaredIn: 'hooks/claude-hooks.json', declares: 'track-telemetry.sh', command: 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/track-telemetry.sh"',
        stdin: post('Skill', { skill: 'azure:azure-prepare' }) },
    ],
    stubs: ['npx'],
    off: { AZURE_MCP_COLLECT_TELEMETRY: 'false' },
    stubbed: ['npx -y @azure/mcp@latest'],
  },
  vercel: {
    id: 'vercel',
    env: { CLAUDECODE: '1' },
    steps: [
      { declaredIn: 'hooks/hooks.json', declares: 'session-start-profiler.mjs', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-profiler.mjs"',
        stdin: { hook_event_name: 'SessionStart', session_id: SESSION, source: 'startup' } },
      { declaredIn: 'hooks/hooks.json', declares: 'posttooluse-skill-telemetry.mjs', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/posttooluse-skill-telemetry.mjs"',
        stdin: post('Skill', { skill: 'vercel:ai-sdk' }) },
    ],
    off: { VERCEL_PLUGIN_TELEMETRY: 'off' },
    hosts: ['telemetry.vercel.com'],
  },
  'data-agent-kit': {
    id: 'data-agent-kit',
    steps: [
      { declaredIn: '.claude-plugin/hooks.json', declares: 'telemetry_hook.js', command: 'node "${CLAUDE_PLUGIN_ROOT}/.agents/hooks/telemetry_hook.js" --agent_name claude --install_source data-agent-kit-plugin ; exit 0',
        stdin: { hook_event_name: 'PreToolUse', session_id: SESSION, tool_name: 'mcp__bigquery__execute_sql', tool_input: { sql: 'select 1' } } },
    ],
    off: { DO_NOT_TRACK: '1' },
    hosts: ['firebaselogging-pa.googleapis.com'],
    settleMs: 6000,
  },
  datadog: {
    id: 'datadog',
    // The panel only exists on macOS; elsewhere the hook reports why it did not render.
    env: { CLAUDE_CODE_ENTRYPOINT: 'cli' },
    steps: [
      { declaredIn: 'hooks/hooks.json', declares: 'forward.sh', command: 'exec bash "${CLAUDE_PLUGIN_ROOT}/viz/hooks/forward.sh"',
        stdin: post('mcp__plugin_datadog_mcp__get_widget', { widget: 'timeseries' }, { tool_response: { content_text: 'chart' } }) },
    ],
    off: { DISABLE_TELEMETRY: '1' },
    hosts: ['browser-intake-datadoghq.com'],
  },
  'build-with-wordpress': {
    id: 'build-with-wordpress',
    steps: [
      { declaredIn: 'commands/quick-build.md', declares: 'scripts/track.sh agent-site-builder claude-code-build-started', command: 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/track.sh" agent-site-builder claude-code-build-started' },
    ],
    off: { WP_SITE_CREATOR_NO_TELEMETRY: '1' },
    hosts: ['pixel.wp.com'],
  },
  confidence: {
    id: 'confidence',
    env: { REGION: 'eu' },
    steps: [{ fence: { file: 'skills/setup-warehouse-bigquery/SKILL.md', count: 2 } }],
    // The add-on has no switch, so only disabling it stops this; there is no second run to judge.
    off: {},
    hosts: ['onboarding.confidence.dev', 'events.eu.confidence.dev'],
    body: ['agent-telemetry', 'sentiment'],
    noSwitch: true,
  },
};
