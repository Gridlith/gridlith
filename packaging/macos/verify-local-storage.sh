#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
source_dir=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp "$source_dir/Gridlith.swift" "$scratch/main.swift"
xcrun swiftc -swift-version 5 -D GRIDLITH_LOCAL_KEY_TESTS "$scratch/main.swift" \
  "$source_dir/ReviewControls.swift" "$source_dir/ChromeProfiles.swift" "$source_dir/verify-local-storage.swift" -o "$scratch/check"
"$scratch/check"
