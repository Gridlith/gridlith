#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
if [[ $# != 1 || $(uname -sm) != 'Darwin arm64' ]]; then
  echo 'Usage on an Apple Silicon Mac: build.sh /path/to/output.pkg' >&2
  exit 2
fi
out="$1"
if [[ -e "$out" ]]; then
  echo 'Choose a new output filename.' >&2
  exit 1
fi
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
app="$scratch/root/Gridlith.app"
bin="$app/Contents/Resources/bin"
resources="$app/Contents/Resources"
runtime="$resources/runtime"
mkdir -p "$app/Contents/MacOS" "$bin" "$resources/licenses" "$runtime/packages"

# Pinned to the official darwin-arm64 archive in Node's release SHASUMS256.txt.
release=node-v22.23.1-darwin-arm64
archive=${GRIDLITH_NODE_ARCHIVE:-"${NVM_DIR:-$HOME/.nvm}/.cache/bin/$release/$release.tar.xz"}
if [[ ! -f "$archive" ]]; then
  archive="$scratch/$release.tar.xz"
  curl --fail --location --proto '=https' --output "$archive" \
    "https://nodejs.org/dist/v22.23.1/$release.tar.xz"
fi
digest=$(shasum -a 256 "$archive" | cut -d' ' -f1)
[[ "$digest" == fb526811860f81dcac7dd8b2b55eca4accfc5d61c3b7c2508f2639faee8a738d ]] || {
  echo 'Node runtime archive checksum mismatch' >&2; exit 1;
}
tar -xf "$archive" -C "$scratch" "$release/bin/node" "$release/LICENSE"
cp "$scratch/$release/bin/node" "$bin/node"
cp "$scratch/$release/LICENSE" "$resources/licenses/Node-LICENSE"
cp "$repo/LICENSE" "$repo/NOTICE" "$resources/licenses/"
mkdir -p "$resources/review-queue"
cp "$repo/scripts/review-queue/"{sync,install_macos}.py "$resources/review-queue/"

mkdir -p "$runtime/scripts/chat-inventory"
cp "$repo/scripts/chat-inventory/import.mjs" "$runtime/scripts/chat-inventory/"

mkdir -p "$resources/chat-sources" "$runtime/scripts/chat-sources"
cp "$repo/scripts/chat-sources/validate.mjs" "$runtime/scripts/chat-sources/"
cp "$repo/scripts/chat-sources/"{claude-code.py,grok-bot.py,publish.py,refresh.py,README.md} "$resources/chat-sources/"

# Ship only runtime files from the reviewed project. Preserve relative imports.
mkdir -p "$runtime/packages/reference-ui/review" "$runtime/packages/paperclip"
cp -R "$repo/packages/reference-ui/brand" "$runtime/packages/reference-ui/"
cp "$repo/packages/reference-ui/fixture.mjs" "$runtime/packages/reference-ui/"
for file in "$repo"/packages/reference-ui/review/*; do
  case "$file" in
    *.test.mjs) ;;
    *.mjs|*.html|*.css|*.js) cp "$file" "$runtime/packages/reference-ui/review/" ;;
  esac
done
for file in "$repo"/packages/paperclip/review*.mjs; do
  case "$file" in *.test.mjs) ;; *) cp "$file" "$runtime/packages/paperclip/" ;; esac
done
# Ship the pinned WebSocket client for a locally registered Codex app server.
ws="$repo/packages/reference-ui/node_modules/ws"
mkdir -p "$runtime/node_modules/ws"
cp -R "$ws/lib" "$ws/index.js" "$ws/wrapper.mjs" "$ws/package.json" "$ws/LICENSE" "$runtime/node_modules/ws/"
cp "$ws/LICENSE" "$resources/licenses/ws-LICENSE"
bash "$here/bundle-concord.sh" "$resources"
test -f "$runtime/packages/reference-ui/review/server.mjs"
bash "$repo/packages/push2/review-device/build.sh" "$bin/gridlith-push2-device"
cp "$here/ChromeReview.js" "$here/Gridlith.icns" "$resources/"
cp "$here/Info.plist" "$app/Contents/Info.plist"
cp "$here/Gridlith.swift" "$scratch/main.swift"
xcrun swiftc -swift-version 5 -O -target arm64-apple-macos13.0 \
  -module-cache-path "$scratch/modules" "$scratch/main.swift" "$here/ReviewControls.swift" "$here/ChromeProfiles.swift" -o "$app/Contents/MacOS/Gridlith"
xcrun clang -O2 -Wall -Wextra -Werror -target arm64-apple-macos13.0 "$here/CodexOwnerProbe.c" -lproc -o "$resources/codex-owner-probe"
codesign --force --sign - "$resources/codex-owner-probe"
codesign --force --sign - "$bin/gridlith-push2-device"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
pkgbuild --analyze --root "$scratch/root" "$scratch/components.plist"
/usr/libexec/PlistBuddy -c 'Set :0:BundleIsRelocatable false' "$scratch/components.plist"
pkgbuild --root "$scratch/root" --component-plist "$scratch/components.plist" \
  --identifier dev.gridlith.operator.pkg --version 0.1.0 --install-location /Applications "$out"
