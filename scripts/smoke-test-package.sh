#!/bin/sh
# Smoke test of a packaged app: runs its bundled CLI with the Node.js inside Electron,
# starts the daemon, opens a session in a real terminal, and stops the daemon.
# Usage: scripts/smoke-test-package.sh <path of the launcher in the package>
# HOOK_LIMIT_MS (default 1500) is the time in milliseconds that the second hook run
# must take less than. The first hook run is not timed.
set -eu
launcher=$(CDPATH='' cd "$(dirname "$1")" && pwd)/$(basename "$1")
tests=$(CDPATH='' cd "$(dirname "$0")/../test" && pwd)
project_test="$tests/packaged-project.ts"
base=$(mktemp -d)
trap 'rm -rf "$base"' EXIT
# The work folder name holds a space, so that each path below it does.
work="$base/smoke test"
mkdir -p "$work/config" "$work/repo" "$work/bin" "$work/run"
export SESSIONHUB_RUNTIME_DIR="$work/run" SESSIONHUB_CONFIG_DIR="$work/config"
SESSIONHUB_STATE_DIR="$(CDPATH='' cd "$work" && pwd -P)/state"
export SESSIONHUB_STATE_DIR
# Git Bash copies the file instead of making a symlink, and no installation makes one there.
case "$(uname -s)" in
  MINGW* | MSYS*) linked="$launcher" ;;
  *)
    linked="$work/bin/sessionhub"
    ln -s "$launcher" "$linked"
    ;;
esac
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
node "$project_test" share || fail "the packaged daemon could not share or repair a project file"
"$launcher" daemon stop || fail "the daemon did not stop before the recovery test"
node "$project_test" interrupt || fail "could not prepare an interrupted project file repair"
"$launcher" daemon start || fail "the daemon did not restart"
node "$project_test" recover || fail "the packaged daemon could not recover or remove project files"
"$linked" daemon status || fail "the launcher does not run through a symlink"
(cd "$(dirname "$(dirname "$launcher")")" && CDPATH=/ bin/sessionhub daemon status) ||
  fail "the launcher does not run by a relative path with CDPATH set"
"$launcher" open "$work/repo" || fail "no session opened"
"$launcher" status | grep -q repo || fail "the session is not listed"
tries=0
until [ -e "$work/agent-ran" ]; do
  tries=$((tries + 1))
  [ "$tries" -le 50 ] || fail "the smoke agent did not run"
  sleep 0.2
done

# A cold start of the app can take seconds, such as for the x64 app under Rosetta 2.
echo '{}' | "$launcher" hook claude Stop || fail "the first hook failed"
start=$(milliseconds)
echo '{}' | "$launcher" hook claude Stop || fail "the hook failed"
elapsed=$(($(milliseconds) - start))
[ "$elapsed" -lt "${HOOK_LIMIT_MS:-1500}" ] || fail "the hook took $elapsed ms"

node "$tests/packaged-cleanup.ts" || fail "the packaged daemon failed to isolate or stop detached servers"
"$launcher" daemon stop || fail "the daemon did not stop"
if "$launcher" daemon status >/dev/null; then fail "the daemon still answers after stop"; fi
echo "smoke test passed"
