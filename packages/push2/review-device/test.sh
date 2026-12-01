#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
xcrun --sdk macosx clang -arch arm64 -mmacosx-version-min=13.0 -fobjc-arc -fblocks \
  -Wall -Wextra -Werror -Wno-deprecated-declarations \
  "$here/test.m" "$here/controls.m" "$here/display.m" "$here/usb.c" \
  -framework Foundation -framework CoreText -framework CoreGraphics \
  -framework IOKit -framework CoreFoundation -o "$out/test"
"$out/test"
xcrun --sdk macosx clang -arch arm64 -mmacosx-version-min=13.0 -fobjc-arc -fblocks \
  -Wall -Wextra -Werror -Wno-deprecated-declarations \
  "$here/midi-test.m" "$here/controls.m" "$here/display.m" "$here/usb.c" \
  -framework Foundation -framework CoreMIDI -framework CoreText -framework CoreGraphics \
  -framework IOKit -framework CoreFoundation -o "$out/midi-test"
"$out/midi-test"
