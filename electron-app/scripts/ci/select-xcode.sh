#!/bin/bash
# The newest released (not beta) Xcode on the GitHub Mac. App Store Connect
# only takes builds made with a current SDK.
set -euo pipefail
xcode=$(ls -d /Applications/Xcode_*.app 2>/dev/null | grep -viE 'beta|rc' | sort -V | tail -1)
[ -n "$xcode" ] || { echo "No Xcode found" >&2; exit 1; }
sudo xcode-select -s "$xcode/Contents/Developer"
xcodebuild -version
