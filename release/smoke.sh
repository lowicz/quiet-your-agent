#!/usr/bin/env bash
# Runs the package as a person gets it from npm: npx under a scratch home, with
# stand-in agents on the PATH and settings files of known bytes. Undo must give
# every file back byte for byte.
#
# Usage: release/smoke.sh <version>
set -euo pipefail

version=${1:?usage: release/smoke.sh <version>}
spec="quiet-your-agent@$version"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/qya-smoke-XXXXXX")
trap 'rm -rf "$work"' EXIT

home="$work/home"
mkdir -p "$home/.claude" "$home/.codex" "$home/bin" "$work/npm-cache" "$work/run"
node_dir=$(dirname "$(command -v node)")

# Stand-ins answer --version with the lines the measured releases print.
printf '#!/bin/sh\necho "2.1.347 (Claude Code)"\n' > "$home/bin/claude"
printf '#!/bin/sh\necho "codex-cli 0.177.4"\n' > "$home/bin/codex"
chmod +x "$home/bin/claude" "$home/bin/codex"

cat > "$home/.claude/settings.json" <<'JSON'
{
  "model": "opus",
  "env": {
    "FOO": "1"
  },
  "permissions": { "allow": ["Bash"] }
}
JSON
cat > "$home/.codex/config.toml" <<'TOML'
# mine
model = "gpt" # pinned

[features]
memories = true

[tui.keymap]
quit = "q"
TOML
cp "$home/.claude/settings.json" "$work/claude-before.json"
cp "$home/.codex/config.toml" "$work/codex-before.toml"

# A clean environment: nothing from the runner leaks into the run.
run() {
  (cd "$work/run" && env -i HOME="$home" PATH="$home/bin:$node_dir:/usr/bin:/bin" \
    NPM_CONFIG_CACHE="$work/npm-cache" NO_UPDATE_NOTIFIER=1 \
    npx --yes "$spec" "$@")
}

echo "== $spec: version"
got=$(run --version)
[ "$got" = "$version" ] || { echo "expected $version, got $got"; exit 1; }

echo "== $spec: scan"
run scan | tee "$work/scan.txt"

echo "== $spec: quiet --yes --telemetry"
run quiet --yes --telemetry | tee "$work/quiet.txt"
cmp -s "$home/.claude/settings.json" "$work/claude-before.json" && { echo "quiet wrote nothing to Claude Code's settings"; exit 1; }

echo "== $spec: undo"
run undo | tee "$work/undo.txt"

for pair in "$home/.claude/settings.json:$work/claude-before.json" "$home/.codex/config.toml:$work/codex-before.toml"; do
  file=${pair%%:*}
  before=${pair#*:}
  cmp "$file" "$before" || { echo "not restored byte for byte: $file"; exit 1; }
done
echo "== $spec: settings restored byte for byte"
