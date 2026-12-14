#!/bin/sh
# Smoke test of a packaged app: runs its bundled CLI with the Node.js inside Electron,
# starts the daemon, opens a session in a real terminal, and stops the daemon.
# Usage: scripts/smoke-test-package.sh <path of the launcher in the package>
set -eu
launcher=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export SESSIONHUB_RUNTIME_DIR="$work/run" SESSIONHUB_STATE_DIR="$work/state" SESSIONHUB_CONFIG_DIR="$work/config"
mkdir -p "$work/config/sessionhub" "$work/repo"
cat > "$work/config/sessionhub/config.json" <<'JSON'
{ "agents": { "smoke": { "command": "true", "resume": null } }, "defaultAgent": "smoke", "github": { "enabled": false } }
JSON

fail() {
  echo "smoke test failed: $1" >&2
  cat "$work/state/daemon.log" >&2 2>/dev/null || true
  "$launcher" daemon stop >/dev/null 2>&1 || true
  exit 1
}

"$launcher" daemon start || fail "the daemon did not start"
"$launcher" open "$work/repo" || fail "no session opened"
"$launcher" status | grep -q repo || fail "the session is not listed"
"$launcher" daemon stop || fail "the daemon did not stop"
echo "smoke test passed"
