#!/bin/sh
# Installs the packaged app on Windows without questions, runs the smoke test on the
# installed app, updates it while its daemon runs, and removes it. It does this in the usual
# folder, and then in a folder with an apostrophe, as a user name can have. Run it in Git Bash
# on a computer without sessionhub: it replaces and removes the sessionhub of the current user.
# Usage: scripts/test-windows-installer.sh <path of the installer>
set -eu
setup=$1

fail() {
  echo "installer test failed: $1" >&2
  exit 1
}

# Git Bash would turn the option /S into a path.
silently() {
  MSYS2_ARG_CONV_EXCL='*' "$@"
}

# The programs of sessionhub that still run after a few seconds, or nothing.
left_running() {
  for _ in 1 2 3 4 5; do
    running=$(tasklist //FI "IMAGENAME eq sessionhub.exe" //NH | grep -i sessionhub || true)
    [ -n "$running" ] || return 0
    sleep 1
  done
  echo "$running"
}

# Installs the app, updates it and removes it. The app must end up in the folder $1, and the
# other arguments are for the first run of the installer.
test_installation() {
  app=$1
  shift
  launcher="$app/resources/bin/sessionhub"

  [ ! -e "$app" ] || fail "sessionhub is already installed in $app"
  silently "$setup" /S "$@" || fail "the installation failed"
  [ -e "$app/sessionhub.exe" ] || fail "the app is not in $app"
  "$(dirname "$0")/smoke-test-package.sh" "$launcher"
  [ -z "$(left_running)" ] || fail "the smoke test left a program running: $(left_running)"
  [ -d "$app/resources/app/node_modules/sherpa-onnx-win-x64" ] || fail "the speech library is missing"

  "$launcher" daemon start || fail "the daemon did not start"
  # PowerShell, not this shell, replaces the two variables.
  # shellcheck disable=SC2016
  LAUNCHER_CMD="$(cygpath -w "$launcher.cmd")" powershell -NoProfile \
    -Command '& $env:LAUNCHER_CMD daemon status; exit $LASTEXITCODE' ||
    fail "sessionhub.cmd does not run in PowerShell"
  silently "$setup" /S || fail "the update failed"
  [ -z "$(left_running)" ] || fail "the update left the old daemon running"
  "$launcher" daemon start || fail "the daemon did not start after the update"

  # The uninstaller copies itself to a temporary folder, and its first process ends at once.
  silently "$app/Uninstall sessionhub.exe" /S || fail "the removal failed"
  tries=0
  while [ -e "$app/sessionhub.exe" ]; do
    tries=$((tries + 1))
    [ "$tries" -le 60 ] || fail "the removal left the app"
    sleep 1
  done
  [ -z "$(left_running)" ] || fail "the removal left a program running"
}

programs="$(cygpath "$LOCALAPPDATA")/Programs"
test_installation "$programs/sessionhub"
test_installation "$programs/O'Connor/sessionhub" "/D=$(cygpath -w "$programs/O'Connor/sessionhub")"
echo "installer test passed"
