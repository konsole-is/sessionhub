#!/bin/sh
# Lets the Electron of a source checkout start with its sandbox on Ubuntu 24.04 and later.
#
# Those systems allow user namespaces, which the Chromium sandbox needs, only to programs
# that an AppArmor profile names. The installed package brings a profile for
# /opt/sessionhub, but the Electron that pnpm installs lives in node_modules. This
# profile names that Electron in every pnpm node_modules under the home folders, so it
# stays valid after a reinstall, an Electron upgrade or in a new worktree.
#
#   dev-sandbox.sh --check   exit 1 with a hint when the profile is needed and missing
#   dev-sandbox.sh           install the profile (runs apparmor_parser with sudo)
set -eu

PROFILE=/etc/apparmor.d/sessionhub-dev
RESTRICT=/proc/sys/kernel/apparmor_restrict_unprivileged_userns

needed() {
  [ -r "$RESTRICT" ] && [ "$(cat "$RESTRICT")" = 1 ]
}

if [ "${1:-}" = --check ]; then
  if needed && [ ! -e "$PROFILE" ]; then
    echo "This system lets Electron use its sandbox only with an AppArmor profile." >&2
    echo "Run 'make dev-sandbox' once (it asks for sudo), then run this target again." >&2
    exit 1
  fi
  exit 0
fi

if ! needed; then
  echo "This system does not restrict user namespaces, so Electron needs no profile."
  exit 0
fi

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
cat >"$TMP" <<'EOF'
# Installed by `make dev-sandbox` in a sessionhub checkout. Lets the Electron that pnpm
# installs use user namespaces, which its sandbox needs. Remove this file and run
# `sudo apparmor_parser -R sessionhub-dev` to undo it.
abi <abi/4.0>,
include <tunables/global>

profile sessionhub-dev @{HOME}/**/node_modules/.pnpm/electron@*/node_modules/electron/dist/electron flags=(unconfined) {
  userns,

  include if exists <local/sessionhub-dev>
}
EOF
sudo install -m 0644 "$TMP" "$PROFILE"
sudo apparmor_parser --replace --write-cache --skip-read-cache "$PROFILE"
echo "Installed $PROFILE. make start and make dev now run Electron with its sandbox."
