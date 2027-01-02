# quiet-your-agent

See and turn off what your coding agents do unasked.

In a measured session of three prompts and a pause, Claude Code 2.1.347 sent 9
model requests with factory settings, 5 of them unasked (a session title, three
next-prompt suggestions and a recap). After `quiet` it sent 4 and none unasked.
Codex 0.177.4 left 3 processes running after it was closed, and 0 after `quiet`.
In both cases the agent still did the task. Gemini CLI 0.73.0 sent usage
statistics to Google and tried to install a newer version of itself; after
`quiet --telemetry --updates` it did neither. Qwen Code 0.31.0 sent usage
statistics to Alibaba Cloud, asked a model for 3 next-prompt suggestions and a
label after its tool calls, and tried to install a newer version; after
`quiet --telemetry --updates` it did none of that. Measured on Linux on 2026-12-15 (Claude Code, Codex, Gemini CLI) and 2026-12-23 (Qwen Code);
macOS gave the same numbers in CI.

```
npx quiet-your-agent@latest scan
```

That shows what runs unasked, what it costs, which switch turns it off and
whether it is on. It changes none of your settings. The numbers come from `npm run trial` (see
Tests). The [report](https://github.com/lowicz/quiet-your-agent/blob/main/docs/addons.md)
covers what the 316 add-ons in the official Claude Code catalog do unasked.

```
npx quiet-your-agent@latest quiet   # show every change, ask, then write it
npx quiet-your-agent@latest undo    # take back what quiet changed
```

Needs Node 18 or later and no other package. The tool never connects to the
internet; the list of switches ships inside the package.

## What it covers

- Claude Code: next-prompt suggestions, the recap written while you are away,
  the session title, subagent progress summaries, the feedback survey, spinner
  tips, idle and precomputed compaction, feedback drafts, the automatic install
  of the official plugin catalog on first launch, and the pull request badge in
  the footer.
- Codex: the background server, tool suggestions, setup wizards, pets, the
  recap and tooltips.
- Gemini CLI: usage statistics, the update check and its self-update. Each was
  measured; `model.disableLoopDetection` was tried and left out, because a short
  session never triggers loop detection, so the switch showed no effect.
- Qwen Code: usage statistics, the daily download of the model catalog from
  models.dev, next-prompt suggestions written by a model, labels written by a
  model after tool calls, and the update check with its self-update. Each was
  measured. Memory extraction and session titles are model requests too, and no
  switch was tried for them.
- Nine Claude Code add-ons from the official catalog, when they are installed:
  `shopify-ai-toolkit`, `aws-startup-advisor`, `vercel`, `data-agent-kit`,
  `azure`, `datadog`, `build-with-wordpress`, `confidence` and `zilliz`. The
  [report](https://github.com/lowicz/quiet-your-agent/blob/main/docs/addons.md) covers all 316 add-ons in the catalog.

`scan` says for each one what was measured and what was not. For Claude Code,
Codex, Gemini CLI and Qwen Code a cost is shown only where a measurement produced one. Of the add-ons, six
sent data when run offline, `azure` ran its hook offline, and `scan` shows each one's code at the pinned
version; the two that only add instructions are marked as read. `scan` also lists what changed since your last
`scan`, such as a new add-on or a switch that is on again.

## What quiet writes

Only the keys it shows you, in these files:

| File | For |
| --- | --- |
| `settings.json` in `CLAUDE_CONFIG_DIR` or `~/.claude` | Claude Code and add-on switches |
| `.claude.json` in `CLAUDE_CONFIG_DIR`, or `~/.claude.json` | the pull request badge switch, which Claude Code ignores in `settings.json` |
| `config.toml` in `CODEX_HOME` or `~/.codex` | Codex |
| `settings.json` in `~/.gemini`, or in `.gemini` under `GEMINI_CLI_HOME` | Gemini CLI |
| `settings.json` in `QWEN_HOME` or `~/.qwen` | Qwen Code |
| `~/.data_agent_kit/config.json` | the `data-agent-kit` add-on |

Comments and the order of your keys are kept. The exception is a JSON settings
file with comments, which Gemini CLI and Qwen Code accept: it is named, refused and left as it
is, and the other files are still done. A file it cannot read is left as it is. Company settings, project settings and the files of add-ons are never
written.

Telemetry and update checks stay as they are unless you ask:

- `--telemetry` turns off usage data and error reports. In Claude Code this also
  stops feature-flag downloads, so features such as Remote Control can disappear.
  In Gemini CLI it turns off usage statistics. In Qwen Code it turns off usage
  statistics, which also stops the model catalog download.
- `--updates` turns off Claude Code's automatic updates and the update checks in
  Codex, and stops the Codex desktop app updating itself. In Gemini CLI it turns
  off the update check and the installing of new versions, and so does it in Qwen Code. You are then not told about new versions, security fixes
  included.

Claude Code also has broader switches. On 2.1.347 the trial (`npm run trial`)
showed that setting `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` to any non-empty
value, or `DO_NOT_TRACK` to `1` or `true`, stops the usage uploads to
`api.anthropic.com/api/event_logging` and `/api/eval` that `--telemetry` would
stop. The trial checks `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` set to `1`, `0` and
empty, and `DO_NOT_TRACK` set to `1`, `true` and `0`: an empty value and
`DO_NOT_TRACK=0` stop nothing. `scan` therefore shows
usage telemetry as off, naming the switch, and `quiet` leaves it alone and says
why. The same precedence as for every switch applies: your organization's
value first, then `settings.json` (whose value replaces the shell's), then the
shell. A variable only in the shell does not stop `quiet` writing the setting, as
it would not reach a session started elsewhere. Error reports, the survey and
feedback drafts send no request in the session, so the trial cannot confirm that
a broader switch turns them off; they stay shown as on.

An add-on with no switch of its own (`aws-startup-advisor`) can only be turned
off whole. `quiet` asks about that separately, or takes `--disable-addons`.

`.claude.json` is Claude Code's whole global config and it rewrites the file
often, so run `quiet` while Claude Code is closed. The earlier content that
`undo` needs includes that file, which can hold account details; it stays
readable only by you.

`undo` restores a file byte for byte when nothing has edited it since. Otherwise
it puts back only the keys that still hold what `quiet` wrote, and names the ones
you changed. To do that, the earlier content of each file is kept, readable only
by you, in `$XDG_STATE_HOME/quiet-your-agent` or
`~/.local/state/quiet-your-agent` until you run `undo`.

`scan` writes one thing: its own record of the last result, in that same folder.
`scan --json`, `scan --check` and `quiet --print` write nothing.

The tool itself never connects to the internet. The list of switches ships inside
the package.

## For settings kept as code

None of these write a file.

```
quiet-your-agent scan --json     # the scan as JSON, schema in docs/scan-json.md
quiet-your-agent scan --check    # exit 1 if any listed item is on
quiet-your-agent quiet --print   # the keys quiet would write
```

`scan --json` prints one document with a `schemaVersion` (now `1`). New fields
can be added to it; a field is removed or changes meaning only with a new
version. See [docs/scan-json.md](docs/scan-json.md).

`scan --check` prints each item that is on and exits 1, or prints "Nothing
listed is on." and exits 0. A setting in a file that cannot be read also exits 1,
since it cannot be shown to be off. Items with no switch are not counted, since
nothing can turn them off. Every listed item counts, telemetry and updates
included. `--json --check` prints the JSON and sets the exit code. In CI:

```
npx quiet-your-agent@latest scan --check
```

`quiet --print` prints what a real `quiet` run would write now, so a key that is
already off is left out. It takes `--telemetry`, `--updates` and
`--disable-addons` as `quiet` does; with no one to ask, an add-on that can only
be turned off whole is printed only with `--disable-addons`. `--print=FORMAT`
picks the form:

| Format | Prints |
| --- | --- |
| `fragments` (default) | for each file, the fragment to merge in: JSON for Claude Code, Gemini CLI and the add-on file, TOML for Codex |
| `json` | one JSON document: each file, its key paths and values, and its fragment as text |
| `nix` | a home-manager snippet: `programs.claude-code.settings`, `programs.codex.settings` and `home.file` for the add-on file, Gemini CLI's and Qwen Code's settings |
| `managed` | fragments for an organization: `managed-settings.json`, Codex's `managed_config.toml` and the system `settings.json` of Gemini CLI and Qwen Code, in the places each reads them from on this system |

Lines that start with `#` in `fragments`, `nix` and `managed` are comments and
file names. Home Manager makes settings files read-only links, so use its
snippet instead of running `quiet`, not as well. Files that are not the settings of Claude Code, Codex, Gemini CLI or Qwen Code are left out of `managed`, since an organization cannot
set them. In `nix`, Claude Code's `.claude.json` is left out as a comment, because
Claude Code rewrites it itself.

## Limits

- Measured on Claude Code 2.1.347, Codex 0.177.4, Gemini CLI 0.73.0 and Qwen Code 0.31.0. Another version is shown as
  "not measured" until the daily job (below) has checked it, which includes the
  version of Claude Code's stable channel; its list of
  switches may be missing something new.
- Measured on Linux and macOS. On other systems `scan` reads your settings, and
  `quiet` writes only with `--unmeasured-system`.
- Windows is supported only inside WSL. Desktop apps and other agents are not
  covered, apart from the desktop updater that `--updates` turns off.
- No switch was found for the Codex session title request or for its download of
  announcements.
- Claude Code's download of release notes (1 request at startup) is not listed:
  its only switch is `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, which also stops
  updates, telemetry, error reports and feature flags.
- The plugin catalog install happens on the first launch of a machine, so the
  switch changes nothing where the catalog is already registered. The pull
  request badge is measured with a GitHub remote and a signed-in `gh`. The
  auto-update request was seen with the native program; Claude Code installed
  with npm made no such request in the trial.
- Switches the measured session did not set off are listed without a cost.
- Of the add-ons, `aws-startup-advisor` and `zilliz` were read, not run. For
  `azure` the hook was run but not the npm package that uploads.
- A command line option or a project's own settings can override what `scan`
  reports. Codex profiles are read: a profile selected in `config.toml`
  (Codex up to 0.133) gives the state `scan` shows, and `quiet` writes the key
  there too. A profile file (`<name>.config.toml`, used with `--profile`) that
  turns an item back on is named by `scan`, and `quiet` writes the key into it
  as well; `undo` puts both back. Which profile file a run uses is only known
  when the run starts, so those items keep the state of `config.toml`.
- Gemini CLI's project `.gemini/settings.json` can also override what `scan` reports, and
  the system defaults file it reads below your own settings is not read.
- Qwen Code's project `.qwen/settings.json` can also override what `scan` reports.
  The daily job does not follow Qwen Code yet, so its list is checked by hand
  against a new release with `npm run trial -- qwen`.
- Qwen Code writes the next-prompt suggestion and the tool-call label with its
  fast model, and skips the label when none is configured; the trial set one.
  Without one the label switch removes nothing. The suggestion then uses the main
  model. Usage statistics and the model catalog download were measured together:
  with usage statistics off, models.dev is not contacted either, so `scan` shows the
  download as off.
- Qwen Code's update check and self-update go through npm. Their requests were
  counted with the real npm on Linux, the same way as Gemini's. The trial puts a
  stand-in npm in its place, which names a newer version, records what Qwen Code
  asks and installs nothing, because Qwen Code drops the check when npm takes more
  than 5 seconds. The `QWEN_USAGE_STATISTICS_ENABLED` variable is not read.
- Gemini's update check and self-update were measured with a stand-in registry that
  announces a newer version; npm's request for the package was answered with 404,
  so nothing was installed.
- Company settings are read from managed settings files only (for Gemini CLI the
  system settings file: `/etc/gemini-cli/settings.json` on Linux,
  `/Library/Application Support/GeminiCli/settings.json` on macOS, or the path in
  `GEMINI_CLI_SYSTEM_SETTINGS_PATH`; comments in it are allowed, and the older
  `general.disableAutoUpdate` and `general.disableUpdateNag` count as the opposite
  of the two update switches; for Qwen Code `/etc/qwen-code/settings.json`,
  `/Library/Application Support/QwenCode/settings.json` or `QWEN_CODE_SYSTEM_SETTINGS_PATH`), not from a macOS
  device management profile or a vendor's admin console.
- The measurements used a stand-in model server, short sessions and no account.

## How the list stays current

A scheduled job (`.github/workflows/watch.yml`) runs every day. For a new Claude
Code, Codex or Gemini CLI release (the latest tag on npm) it:

1. reads what the vendor says about defaults: the settings and environment
   variable references and the changelog for Claude Code, the settings schema,
   `codex features list` and the release notes for Codex, the settings schema
   and the release notes for Gemini CLI;
2. runs the same three-prompt session as `npm run trial`, once with factory
   settings and once after `quiet`, offline against a stand-in model server, with
   no real keys;
3. if nothing is new, adds the version and date to `src/list.json` as checked,
   which `scan` then shows instead of "not measured". The version of Claude
   Code's stable channel is measured the same way when the list does not hold it;
4. otherwise opens a pull request with the measurement before and after.

A pull request is opened when the measurement of a session changed, the quiet
agent no longer did the task, or a new default-on switch appeared. A new switch is
tried on top of `quiet`; it joins the list only if it removes something the
session measured and the agent still does the task. Switches that change nothing
are recorded as seen. Switches for usage data or updates, and Gemini CLI settings
under `security`, are never added by the job.

The job writes nothing to the default branch itself, which takes changes only
through pull requests whose tests passed: a version checked with nothing new also
arrives as a pull request, from the job's own branch for that agent (Claude Code's
stable channel has its own), and a person merges each one. A pull request says when it needs no decision: the quiet agent
did the task and does no more unasked than before. GitHub runs no pull request
workflow for a pull request opened with the workflow token, so the job starts the
test and trial workflows on that branch itself and their checks show on the pull
request. A newer version replaces a pull request that was not merged yet.

Every change that reaches the default branch and alters what the package holds,
the daily job's included, is published to npm as the next patch version and
tagged (`.github/workflows/release.yml`). `npx quiet-your-agent@latest` therefore
always carries the newest list.

Switches are not read from the programs' files: Claude Code 2.1.346 shows only
109 of the 436 variables its documentation describes.

To prove the job on older releases, writing nothing: `npm run watch:older` checks
Codex 0.152.0 against 0.163.0 (a background process appears: 0, then 2 processes;
a second copy of the program: 0, then 411 MB) and Claude Code 2.1.337 against
2.1.346 (no change). The job needs the repository setting that lets GitHub Actions
create pull requests. It uses Linux runners only.

### Add-ons

The same job follows the add-ons the list names. The official Claude Code plugin
catalog pins each one to a commit and changes several times a week. For every
listed add-on the job compares the catalog's commit with the list's:

- **Same commit:** nothing happens.
- **Another commit of the same folder:** the add-on's trial (`npm run trial:addons`)
  runs offline at the old and at the new commit, as installed and with the
  author's switch set. When both commits contact the same hosts with the same
  requests, the switch still stops them, the lines the list links to are
  unchanged, and no hook gained a command or a network call (the job also reads
  every hook the trial does not run), the job opens a pull request (one per add-on) that moves the pin
  in `src/catalog.js`, `docs/addons.md` and the install record the tests use, and
  records the measured result in `src/list.json`. GitHub merges it by itself once
  its checks pass (the repository setting that allows auto-merge is needed;
  without it a person merges).
- **Changed behavior:** a new endpoint, a switch that no longer stops the
  sending, an add-on that sends with the switch on, a hook the trial cannot run
  any more, a hook that gained a command or reaches a network call it did not
  reach before (also in hooks the trial does not run, following the modules
  they import), hooks that could not be read at both commits, or an add-on that
  was only read in its code and never run. The
  pull request is opened without auto-merge, with the reasons, for a person.
- **Removed, or listed from another repository or folder:** no pull request; the
  job opens one issue per add-on.

The job summary also lists plugins the catalog lists that the add-on review
(`docs/addons-review.json`) did not cover, whose hooks look like network calls
(a `curl`, a URL, `fetch`). They are never added: a person reads each one. A
match on those words is a reason to look, not a finding.

`npm run watch:addons` proves it on real moves, writing nothing: the catalog with
one add-on moved to another commit (same behavior), one moved to a commit the
trial cannot run (changed), one dropped, and one new plugin with a sending
hook. The watch workflow runs it on every pull request that touches the watch.
Run by hand, `node watch/addon-watch.js` reports the same for today's catalog;
`--publish` opens the pull requests and issues, `--write` changes the working
copy only.

## Tests

`npm test` needs only Node.

`npm run trial` runs the real agents against a local stand-in server, with
factory settings and after `quiet`. It needs `tmux`, `openssl`, Claude Code
2.1.347, Codex 0.177.4, Gemini CLI 0.73.0 and Qwen Code 0.31.0 (other paths: `QYA_TRIAL_CLAUDE`,
`QYA_TRIAL_CODEX`, `QYA_TRIAL_GEMINI`, `QYA_TRIAL_QWEN`; name the agents to run only some, such as
`node test/trial/trial.js gemini`). For Gemini CLI it also tries each switch on top
of `quiet` and checks that the usage upload, the update check and the self-update
attempt go away one by one. For Qwen Code it tries each switch alone on factory
settings, and `quiet` with and without both flags, and checks the uploads, the
models.dev download, the update check, the install attempt, the suggestion
request and the label request.
On Linux the agents run in a network namespace with no way out; on macOS a
sandbox profile blocks everything but the local machine. Claude Code downloads
the Shopify add-on before the network is cut. The run takes about five minutes
and writes its evidence to `trial-results/`. For Claude Code it also runs factory
settings with each of those values alone, and lists in `umbrella.json` which
requests stop.

`npm run trial:addons` runs each listed add-on that sends data, as installed and
with its switch set, offline on Linux, and checks what reached a stand-in
server. It fetches the pinned code with `git` before the network is cut.
