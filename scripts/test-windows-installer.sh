#!/bin/sh
# Installs the packaged app on Windows without questions, runs the smoke test on the
# installed app, updates it while its daemon runs, and removes it. Run it in Git Bash on a
# computer without sessionhub: it replaces and removes the sessionhub of the current user.
# Usage: scripts/test-windows-installer.sh <path of the installer>
set -eu
setup=$1
app="$(cygpath "$LOCALAPPDATA")/Programs/sessionhub"
launcher="$app/resources/bin/sessionhub"

fail() {
  echo "installer test failed: $1" >&2
  exit 1
}

# Git Bash would turn the option /S into a path.
silently() {
  MSYS2_ARG_CONV_EXCL='*' "$@" /S
}

[ ! -e "$app" ] || fail "sessionhub is already installed in $app"
silently "$setup" || fail "the installation failed"
"$(dirname "$0")/smoke-test-package.sh" "$launcher"
[ -d "$app/resources/app/node_modules/sherpa-onnx-win-x64" ] || fail "the speech library is missing"

"$launcher" daemon start || fail "the daemon did not start"
powershell -NoProfile -Command "& '$(cygpath -w "$launcher.cmd")' daemon status; exit \$LASTEXITCODE" ||
  fail "sessionhub.cmd does not run in PowerShell"
silently "$setup" || fail "the update failed"
if "$launcher" daemon status; then fail "the update left the old daemon running"; fi
"$launcher" daemon start || fail "the daemon did not start after the update"

# The uninstaller copies itself to a temporary folder, and its first process ends at once.
silently "$app/Uninstall sessionhub.exe" || fail "the removal failed"
tries=0
while [ -e "$app/sessionhub.exe" ]; do
  tries=$((tries + 1))
  [ "$tries" -le 60 ] || fail "the removal left the app"
  sleep 1
done
echo "installer test passed"
