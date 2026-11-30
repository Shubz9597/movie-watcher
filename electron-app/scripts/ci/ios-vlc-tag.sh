#!/bin/bash
# Release tag of the patched MobileVLCKit for the current patches: the same
# patch fingerprint scripts/build-ios-vlc.mjs uses (sha256 over the patch
# files in name order), so a changed patch means a new build.
set -euo pipefail
cd "$(dirname "$0")/../../ios/App/VLCDependency/patches"
hash=$(LC_ALL=C ls | grep -E '^[0-9]{4}-.*\.patch$' | LC_ALL=C sort | xargs cat | shasum -a 256 | cut -c1-12)
echo "vlckit-3.7.3-torwatch-$hash"
