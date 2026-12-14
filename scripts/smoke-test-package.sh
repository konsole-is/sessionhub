#!/bin/sh
# Smoke test of a packaged app: runs its bundled CLI with the Node.js inside Electron,
# starts the daemon, opens a session whose agent runs in a real terminal, runs a hook,
# and stops the daemon. Every path holds a space, and one run goes through a symlink.
# Usage: scripts/smoke-test-package.sh <path of the launcher in the package>
set -eu
launcher=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
base=$(mktemp -d)
trap 'rm -rf "$base"' EXIT
work="$base/smoke test"
export SESSIONHUB_RUNTIME_DIR="$work/run" SESSIONHUB_STATE_DIR="$work/state" SESSIONHUB_CONFIG_DIR="$work/config"
mkdir -p "$work/config" "$work/repo" "$work/bin"
ln -s "$launcher" "$work/bin/sessionhub"
cat > "$work/config/config.json" <<JSON
{
  "agents": { "smoke": { "command": "touch '$work/agent-ran'", "resume": null } },
  "defaultAgent": "smoke",
  "github": { "enabled": false }
}
JSON

fail() {
  echo "smoke test failed: $1" >&2
  cat "$work/state/daemon.log" >&2 2>/dev/null || true
  "$launcher" daemon stop >/dev/null 2>&1 || true
  exit 1
}

milliseconds() {
  perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'
}

cd "$work"
"$launcher" daemon start || fail "the daemon did not start"
"$work/bin/sessionhub" daemon status || fail "the launcher does not run through a symlink"
"$launcher" open "$work/repo" || fail "no session opened"
"$launcher" status | grep -q repo || fail "the session is not listed"
tries=0
until [ -e "$work/agent-ran" ]; do
  tries=$((tries + 1))
  [ "$tries" -le 50 ] || fail "the smoke agent did not run"
  sleep 0.2
done

start=$(milliseconds)
echo '{}' | "$launcher" hook claude Stop || fail "the hook failed"
elapsed=$(($(milliseconds) - start))
[ "$elapsed" -lt 1500 ] || fail "the hook took $elapsed ms"

"$launcher" daemon stop || fail "the daemon did not stop"
if "$launcher" daemon status >/dev/null; then fail "the daemon still answers after stop"; fi
echo "smoke test passed"
