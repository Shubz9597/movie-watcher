#!/usr/bin/env bash
# Puts libmpv-2.dll (the desktop player) into electron-app/mpv-sdk.
#
# Pinned to one shinchiro mpv-winbuild-cmake build, checked by SHA-256. The
# first run copies it to this repo's own release (libmpv-<date>), because
# shinchiro deletes old builds; later runs download our copy.
set -euo pipefail
cd "$(dirname "$0")/../.."

NAME=mpv-dev-x86_64-20261102-git-2137d21b2e.7z
SHA256=5ca801552661c18fa0b1edfd41dba6e5d9aa9d6d3d6c42dbe3fb91a45eb79f16
UPSTREAM=https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261102/$NAME
TAG=libmpv-20261102

work="${RUNNER_TEMP:-/tmp}/libmpv"
mkdir -p "$work"
if ! gh release download "$TAG" -p "$NAME" -D "$work" --clobber 2>/dev/null; then
  curl -fsSL --retry 3 -o "$work/$NAME" "$UPSTREAM"
  fresh=1
fi
echo "$SHA256  $work/$NAME" | sha256sum -c -
if [ "${fresh:-0}" = 1 ]; then
  gh release create "$TAG" "$work/$NAME" --title "libmpv 20261102 (Windows player)" \
    --notes "Copy of shinchiro/mpv-winbuild-cmake $NAME for the Windows build. SHA-256 $SHA256." \
    --latest=false || echo "::warning::Could not keep a copy of $NAME"
fi
mkdir -p mpv-sdk
7z e -y -o"mpv-sdk" "$work/$NAME" libmpv-2.dll >/dev/null
ls -l mpv-sdk/libmpv-2.dll
