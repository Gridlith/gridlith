#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
set -eu
if [ "$#" != 1 ]; then
  echo "usage: build.sh PATH-TO-OUTPUT" >&2
  exit 2
fi
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
exec xcrun --sdk macosx clang -arch arm64 -mmacosx-version-min=13.0 -O2 \
  -fobjc-arc -fblocks -Wall -Wextra -Werror -Wno-deprecated-declarations \
  "$here/main.m" "$here/display.m" "$here/controls.m" "$here/usb.c" \
  -framework Foundation -framework CoreMIDI -framework CoreGraphics \
  -framework CoreText -framework IOKit -framework CoreFoundation -o "$1"
