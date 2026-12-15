# quiet-your-agent

See and turn off what your coding agents do unasked.

In a measured session of three prompts and a pause, Claude Code 2.1.346 sent 9
model requests with factory settings and 4 after `quiet`. Codex 0.177.4 left 3
processes running after it was closed, and 0 after `quiet`. In both cases the
agent still did the task.

```
quiet-your-agent scan    # what runs unasked, what it costs, and whether it is on
quiet-your-agent quiet   # show every change, ask, then write it
quiet-your-agent undo    # take back what quiet changed
```

The package is not published yet. From a checkout, with Node 18 or later:

```
node bin/quiet-your-agent.js scan
```

## What it covers

- Claude Code: next-prompt suggestions, the recap written while you are away,
  the session title, subagent progress summaries, the feedback survey, spinner
  tips, idle and precomputed compaction, and feedback drafts.
- Codex: the background server, tool suggestions, setup wizards, pets, the
  recap and tooltips.
- Nine Claude Code add-ons from the official catalog, when they are installed:
  `shopify-ai-toolkit`, `aws-startup-advisor`, `vercel`, `data-agent-kit`,
  `azure`, `datadog`, `build-with-wordpress`, `confidence` and `zilliz`. The
  [report](docs/addons.md) covers all 316 add-ons in the catalog.

`scan` says for each one what was measured and what was not. For Claude Code and
Codex a cost is shown only where a measurement produced one. Of the add-ons, six
sent data when run offline, `azure` ran its hook offline, and `scan` shows each one's code at the pinned
version; the two that only add instructions are marked as read. `scan` also lists what changed since your last
`scan`, such as a new add-on or a switch that is on again.

## What quiet writes

Only the keys it shows you, in these files:

| File | For |
| --- | --- |
| `settings.json` in `CLAUDE_CONFIG_DIR` or `~/.claude` | Claude Code and add-on switches |
| `config.toml` in `CODEX_HOME` or `~/.codex` | Codex |
| `~/.data_agent_kit/config.json` | the `data-agent-kit` add-on |

Comments and the order of your keys are kept. A file it cannot read is left as it
is. Company settings, project settings and the files of add-ons are never
written.

Telemetry and update checks stay as they are unless you ask:

- `--telemetry` turns off usage data and error reports. In Claude Code this also
  stops feature-flag downloads, so features such as Remote Control can disappear.
- `--updates` turns off update checks in Codex, and stops the Codex desktop app
  updating itself. You are then not told about new versions, security fixes
  included.

An add-on with no switch of its own (`aws-startup-advisor`) can only be turned
off whole. `quiet` asks about that separately, or takes `--disable-addons`.

`undo` restores a file byte for byte when nothing has edited it since. Otherwise
it puts back only the keys that still hold what `quiet` wrote, and names the ones
you changed. To do that, the earlier content of each file is kept, readable only
by you, in `$XDG_STATE_HOME/quiet-your-agent` or
`~/.local/state/quiet-your-agent` until you run `undo`.

`scan` writes one thing: its own record of the last result, in that same folder.

The tool itself never connects to the internet. The list of switches ships inside
the package.

## Limits

- Measured on Linux and macOS. On other systems `scan` reads your settings, and
  `quiet` writes only with `--unmeasured-system`.
- Windows is supported only inside WSL. Desktop apps and other agents are not
  covered, apart from the desktop updater that `--updates` turns off.
- No switch was found for the Codex session title request or for its download of
  announcements.
- Switches the measured session did not set off are listed without a cost.
- Of the add-ons, `aws-startup-advisor` and `zilliz` were read, not run. For
  `azure` the hook was run but not the npm package that uploads.
- A Codex profile, a command line option or a project's own settings can
  override what `scan` reports.
- Company settings are read from managed settings files only, not from a macOS
  device management profile or a vendor's admin console.
- The measurements used a stand-in model server, short sessions and no account.

## Tests

`npm test` needs only Node.

`npm run trial` runs the real agents against a local stand-in server, with
factory settings and after `quiet`. It needs `tmux`, `openssl`, Claude Code
2.1.346 and Codex 0.177.4 (other paths: `QYA_TRIAL_CLAUDE`, `QYA_TRIAL_CODEX`).
On Linux the agents run in a network namespace with no way out; on macOS a
sandbox profile blocks everything but the local machine. Claude Code downloads
the Shopify add-on before the network is cut. The run takes about five minutes
and writes its evidence to `trial-results/`.

`npm run trial:addons` runs each listed add-on that sends data, as installed and
with its switch set, offline on Linux, and checks what reached a stand-in
server. It fetches the pinned code with `git` before the network is cut.
