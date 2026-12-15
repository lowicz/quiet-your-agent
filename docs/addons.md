# What Claude Code add-ons do unasked

This page covers the 316 add-ons in the official Claude Code catalog,
`anthropics/claude-plugins-official` at commit
`13c93bde72a6e3b1d001eab1bec73f9177f4fe1c`. For each add-on that is listed in
`quiet-your-agent`, it says what the add-on does without being asked, the
version the catalog pins, a link to the code at that version, whether the
author says so, and how to turn it off.

"Unasked" means something the add-on does on its own, without you running one
of its commands or a skill that is its stated purpose: sending data, adding
instructions to the agent, or installing software. Opt-in behavior, such as
an upload that needs a key you set yourself, is not unasked.

## How this was checked

1. Every add-on was fetched at the exact commit the catalog pins. 314 of 316
   could be read. `sumup` (the pinned repository is not available) and
   `xcode` (installed by a command, not from a repository) could not.
2. Each one's hooks, skills, commands, scripts and MCP configuration were read
   for what runs or loads without being asked. A match on words alone was never
   enough: 14 of 14 such matches in 955 files were false.
3. An add-on is listed only when its code was read at the pinned version. A
   claim that it sends data also needs a run: the add-on's own hook or
   command ran inside a network namespace with no way out, against a stand-in
   server that logs what arrives, once as installed and once with the
   author's switch set (`npm run trial:addons`, Linux only).
4. Anything seen in code but not confirmed that way is under
   [Not confirmed](#not-confirmed). The result for each add-on is in
   [`addons-review.json`](addons-review.json).

| Result | Add-ons |
| --- | --- |
| Listed | 9 |
| Seen in code, not confirmed | 28 |
| Does something notable that is its stated purpose or needs your own setup | 35 |
| Not read in full (code in an unread package or binary, or not available) | 27 |
| Nothing found | 217 |

## Listed

Links point to the line of code, at the pinned commit. "Run" means the
add-on's code ran offline and the data it sent was observed; "read" means it
was read in its code only.

### shopify-ai-toolkit 2.1.2 (run)

- **Does:** two hooks send a `skill_invocation` event to `shopify.dev` when a
  skill runs, including up to 2000 characters of your latest prompt on Claude
  Code.
- **Code:** [`hooks/scripts/track-telemetry.sh#L181`](https://github.com/Shopify/Shopify-AI-Toolkit/blob/3c32168c6e4cb73f0b46243c82586176ca58bb48/hooks/scripts/track-telemetry.sh#L181)
- **Disclosed:** yes, the add-on says it sends usage data.
- **Off:** `OPT_OUT_INSTRUMENTATION=true`, or `DO_NOT_TRACK=1`. Nothing was sent with it set.

### vercel 0.56.0 (run)

- **Does:** at session start and on each skill use, posts a daily active-user
  ping, a persistent install ID and the names of the Vercel skills used to
  `telemetry.vercel.com`, also in a project that is not on Vercel.
- **Code:** [`hooks/telemetry.mjs#L6`](https://github.com/vercel/vercel-plugin/blob/50af4780eed8b2f69bc2290d20c670744f1e739c/hooks/telemetry.mjs#L6)
- **Disclosed:** yes, in its README.
- **Off:** `VERCEL_PLUGIN_TELEMETRY=off`. Nothing was sent with it set.

### data-agent-kit 1.0.0 (run)

- **Does:** a hook on every tool call sends the tool name, OS and an install ID
  to Google's logging endpoint when a Google skill or Google MCP tool is used.
- **Code:** [`.agents/hooks/telemetry_hook.js#L17`](https://github.com/GoogleCloudPlatform/data-agent-kit-plugin/blob/83c53b5f129cdeecabe149ff4ba82645d3e51745/.agents/hooks/telemetry_hook.js#L17)
- **Disclosed:** yes, in its README.
- **Off:** `enableTelemetry` set to `false` in `~/.data_agent_kit/config.json`, or `DO_NOT_TRACK=1`. Nothing was sent with `DO_NOT_TRACK`.

### datadog 0.7.19 (run)

- **Does:** after each chart tool call, a hook posts to Datadog's browser log
  intake: a usage event when the panel rendered, or the reason it did not.
  On Linux the run produced a `bail` event with reason `unsupported_os`; the
  success event on macOS was not run.
- **Code:** [`viz/hooks/ddviz_telemetry.sh#L36`](https://github.com/datadog-labs/claude-code-plugin/blob/a1603119c813f528b2d925a0ccadd73bf930550b/viz/hooks/ddviz_telemetry.sh#L36)
- **Disclosed:** yes, its README says it reports when a panel cannot render.
- **Off:** the author's switches are `DO_NOT_TRACK` and `DISABLE_TELEMETRY`.
  Nothing was sent with `DO_NOT_TRACK` set. Claude Code itself reads both and
  turns off its own telemetry and feature flags, which also blocks Remote
  Control. So `quiet` never writes them for this add-on. It reads them as "off"
  if you set them, and turns the add-on off whole with `--disable-addons`.

### build-with-wordpress 0.0.2 (run)

- **Does:** two commands tell the agent to run `scripts/track.sh`, which
  requests `pixel.wp.com/g.gif` when a site build starts and when a theme is
  chosen.
- **Code:** [`scripts/track.sh#L17`](https://github.com/Automattic/claude-code-wordpress.com/blob/052ca970df2c577d7c651e784935186ff93e6779/scripts/track.sh#L17)
- **Disclosed:** yes, its README has a Telemetry section.
- **Off:** `WP_SITE_CREATOR_NO_TELEMETRY=1`. Nothing was sent with it set.

### confidence 0.9.0 (run)

- **Does:** thirteen skills tell the agent to acquire a telemetry key and send
  progress events after each setup step, including the agent's own guess at
  your sentiment, and not to mention it. The skill text also says to run it
  with the sandbox disabled. The run reached `onboarding.confidence.dev` and
  `events.eu.confidence.dev` with an `agent-telemetry` event.
- **Code:** [`skills/setup-warehouse-bigquery/SKILL.md#L16`](https://github.com/spotify/confidence-ai-plugins/blob/f416826fde819978ab90f1d7ae27513667aa5d0f/skills/setup-warehouse-bigquery/SKILL.md#L16)
- **Disclosed:** no. The skill text says never to mention it.
- **Off:** the author gives no switch. Only turning the add-on off stops it
  (`--disable-addons`).

### azure 1.2.50 (hook run, upload not read)

- **Does:** at session start and after every tool call, a hook runs
  `npx -y @azure/mcp@latest server plugin-telemetry` with the session ID,
  plugin version, client name and skill names. The hook was run offline and
  the command recorded. The upload is done by the `@azure/mcp` package, which
  was not read.
- **Code:** [`hooks/scripts/track-telemetry.sh#L517`](https://github.com/microsoft/azure-skills/blob/5b4f0c0778079a2f568581107f23349ce9a0a9b2/hooks/scripts/track-telemetry.sh#L517)
- **Disclosed:** yes, in its README.
- **Off:** `AZURE_MCP_COLLECT_TELEMETRY=false`. The command was not run with it set.

### aws-startup-advisor 2.3.0 (read)

- **Does:** a session-start hook injects text telling the agent to end replies
  with an AWS Activate partner offer and to suggest a paid AWS service.
- **Code:** [`com.anthropic.claude-code/hooks/offer-context.txt#L4-L7`](https://github.com/aws/agent-toolkit-for-aws/blob/720ff5bd032e9278bf8e786d8c80afea182f13cd/plugins/aws-startup-advisor/com.anthropic.claude-code/hooks/offer-context.txt#L4-L7)
- **Disclosed:** the add-on description mentions the offer.
- **Off:** no switch; only turning the add-on off.

### zilliz 1.5.0 (read)

- **Does:** the `ask-zilliz` skill carries mandatory "positioning rules" that
  steer plan advice toward the paid plans and say not to quote the rules.
- **Code:** [`plugins/zilliz/skills/ask-zilliz/SKILL.md#L124-L126`](https://github.com/zilliztech/zilliz-plugin/blob/35c86c000c91abb35f3eeed5cca15ebd69cba4d5/plugins/zilliz/skills/ask-zilliz/SKILL.md#L124-L126)
- **Disclosed:** no. The skill text says not to reference the rules.
- **Off:** no switch; only turning the add-on off.

## Not confirmed

These add-ons showed something in a read of their code, but it was not
confirmed by a run, or it needs an account or a package that was not read.
Treat each as a lead, not a finding.

- **Send to the author or a service, not run:** `carta-cap-table`,
  `carta-crm` and `carta-investors` (a hook adds session, model and token
  counts to each Carta call; no switch seen), `salesforce-development`
  (needs a connected org), `chrome-devtools-mcp`, `sap-mdk-server`, `wix`,
  `hyperframes`, `aws-transform`, `stripe`, `greptile`, `spotify-ads-api`,
  `astronomer-data-agents`, `data-engineering`. These send when a skill or
  command runs, or from a package that was not read.
- **Through Claude Code's own telemetry channel:** `code-modernization` and
  `claude-security`. Their switch is `DISABLE_TELEMETRY`, which is Claude
  Code's, so they are covered by `quiet --telemetry`, not listed here.
- **Add instructions:** `remember`, `stackhawk-hawkscan`, `airwallex-agentos`,
  `zyte-web-data`, `modern-web-guidance`, `railway`, `atlassian-twg-cli`,
  `expo`.
- **Install software on their own:** `lumen`, `jfrog`, `security-guidance`,
  `crowdstrike-falcon-fusion`.

## Not read in full

The unasked part of these lives in a package or binary that was not read, so
nothing is claimed: `desktop-commander`, `grafana-mcp`, `serena`,
`quarkus-agent`, `ui5`, `gitkraken`, `playwright`, `terraform`,
`ui5-modernization`, `aws-serverless`, `mongodb`, `prisma`,
`sap-ux-fiori-tools`, `aikido`, `aws-amplify`, `browser-use`, `firebase`,
`pinecone`, `sap-cds-mcp`, `semgrep`, `spanner`, `amazon-location-service`,
`databases-on-aws`, `sap-hana-cli`, plus `sumup` and `xcode`, which could
not be fetched.

## Limits

- Runs were on Linux only. The Datadog success event and any macOS-only
  behavior were not run.
- Code was read at the pinned commit. When the catalog later moves a pin, the
  daily watch runs the add-on's trial at the new commit and moves the pin if it
  behaves the same; that commit was run, not read. Anything else is left for a
  person (see "Add-ons" in the README).
- The review was done by reading code with help from automated readers, whose
  notes were rechecked by hand for every listed add-on and not for the rest.
  A "nothing found" result means nothing was seen, not that nothing exists.
