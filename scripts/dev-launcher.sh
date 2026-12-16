#!/bin/sh
# Shows the sessionhub icon for a source run in the dock and the window switcher.
#
# GNOME takes a window's icon from the launcher entry whose window class matches it.
# The installed package brings one, but a source run has none, so its window shows a
# generic icon. This writes a hidden entry for the class sessionhub-app and a copy of
# the icon, both under the home folder, so the entry stays valid when a checkout goes.
#
#   dev-launcher.sh             write the entry and the icon
#   dev-launcher.sh --refresh   on Linux only, write them again when the copy of the
#                               icon differs from the checkout's icon, and print nothing
#                               when they are current (make dev and make start run it)
set -eu

DATA=${XDG_DATA_HOME:-$HOME/.local/share}
ICON=$DATA/sessionhub/icon.png
ENTRY=$DATA/applications/sessionhub-dev.desktop
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SOURCE=$ROOT/apps/desktop/build/icon.png

if [ "${1:-}" = --refresh ]; then
  [ "$(uname -s)" = Linux ] || exit 0
  if [ -e "$ENTRY" ] && cmp -s "$SOURCE" "$ICON"; then
    exit 0
  fi
fi

mkdir -p "$(dirname "$ICON")" "$(dirname "$ENTRY")"
cp "$SOURCE" "$ICON"
cat >"$ENTRY" <<ENTRY_EOF
[Desktop Entry]
Type=Application
Name=sessionhub (source run)
Comment=Gives a sessionhub source run its icon. Written by make dev-launcher.
Exec=true
Icon=$ICON
StartupWMClass=sessionhub-app
NoDisplay=true
ENTRY_EOF
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$(dirname "$ENTRY")" || true
fi
echo "Wrote $ENTRY with the icon of this checkout."
