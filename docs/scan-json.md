# `scan --json`

`quiet-your-agent scan --json` prints the scan as one JSON document on standard
output. Like `scan --check` it writes nothing, not even the record of the last
scan, so the output has no "since last scan" part.

## Stability

`schemaVersion` is an integer, currently `1`. A new field can appear without
changing it, so ignore fields you do not know. A field is removed or changes
meaning only with a new `schemaVersion`.

## Top level

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | number | version of this shape |
| `tool` | `{ name, version }` | the package that printed it |
| `listDate` | string | date the list of switches was checked |
| `platform` | string | `process.platform` |
| `platformMeasured` | boolean | false on systems other than Linux and macOS: states are read, costs are not confirmed |
| `agents` | array | one entry per agent, see below |
| `codexProfile` | string or null | the profile named in Codex's `config.toml`, which may override switches |
| `unreadableCompanyFiles` | array of strings | company settings files that could not be read |
| `items` | array | everything the list covers for the agents found, see below |
| `summary` | `{ on, off, unknown, noSwitch }` | counts; the first three cover items that have a switch |

## `agents[]`

`id` (`claude`, `codex`, `gemini` or `qwen`), `name`, `present` (installed or has a settings
folder), `installed` (found on `PATH`), `version` (string or null),
`measuredVersion`, `listCheck` (`measured`, `checked` by the daily watch, or
`not-measured`), `checkedOn` (`{ date, summary }` or null), `settingsFile`,
`settingsError` (string or null).

## `items[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | stable id, such as `claude-survey` or `addon-vercel` |
| `kind` | string | `setting`, `addon`, or `no-switch` (seen in measurements, no switch found) |
| `agent` | string | `claude`, `codex`, `gemini` or `qwen` |
| `title` | string | what it does unasked |
| `state` | string | `on`, `off`, or `unknown` (its file cannot be read) |
| `note` | string or null | why, for example "set by your organization" |
| `byShell` | boolean | off only through a variable in the scanning shell |
| `group` | string | `default`, `telemetry` (needs `--telemetry`) or `updates` (needs `--updates`) when quiet writes it |
| `cost`, `costMeasured` | string, boolean | the cost, and whether a measurement produced it |
| `measuredVersion`, `date` | string | where and when it was measured or listed |
| `sideEffect` | string or null | what turning it off costs (settings only) |
| `source` | string or null | where the switch is described |
| `switch` | object or null | `{ file, keys, value, wholeAddon }`: the file, the key path, and the value that turns it off; null for `no-switch` |

Add-ons also carry `addon`, `how`, `disclosed`, `installedVersion`,
`checkedVersion`, `checkedCurrent`, `projectOnly` and `code`.
