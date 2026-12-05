#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Called at package build time, before the app is sealed.
set -euo pipefail
resources=${1:?expected app resources path}
modules="$resources/runtime/node_modules"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

# Extract only reviewed paths from authenticated archives. A supplied archive
# directory is strictly offline: missing or mismatched files abort the build.
unpack() {
  local name=$1 version=$2 digest=$3 dest=$4
  shift 4
  local archive="${name##*/}-$version.tgz"
  local file="$scratch/$archive"
  if [[ -n ${GRIDLITH_CONCORD_ARCHIVES:-} ]]; then
    file="$GRIDLITH_CONCORD_ARCHIVES/$archive"
  else
    curl --fail --location --proto '=https' --proto-redir '=https' --retry 2 \
      --silent --show-error --output "$file" "https://registry.npmjs.org/$name/-/$archive"
  fi
  local actual
  actual=$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)
  if [[ "$actual" != "$digest" ]]; then
    echo "$archive checksum mismatch" >&2
    exit 1
  fi
  mkdir -p "$dest"
  tar -xzf "$file" -C "$dest" --strip-components 1 "$@"
}

concord="$modules/@concord-ai/concord-mcp"
unpack @concord-ai/concord-mcp 0.23.0 \
  'nQSLIWVhwPqS1Em06waKUjhvEZK69tVxDPZH7klub+1Y2OIVxgd8scZEwEe1zKPufSaD/jiSAvjkgU5PpSt6Nw==' \
  "$concord" package/{package.json,LICENSE} \
  package/dist/db/{connection,index,message-rows,messaging-v2-migration,project-scope-migration,rows,schema}.js \
  package/dist/db/repositories/{agent-endpoints,agent-messages,agents,events,handoffs,ownership-events,reviews,search,task-updates,tasks}.js \
  package/dist/domain/{delivery,harness-config,identity,presence}.js \
  package/dist/tools/{agent-messages,register-agent}.js
cp "$concord/LICENSE" "$resources/licenses/Concord-LICENSE"

# Keep these dependencies private to Concord, including its single arm64 addon.
private="$concord/node_modules"
unpack better-sqlite3 13.2.0 \
  'Z8Q/9x/uNyKxA1v4FNodyItRVRw1TeKBrmj32JhxhR0ceNcBY+wMobt/Bv7M7TzwPAXjnZRtNaEsATnUZSKWZQ==' \
  "$private/better-sqlite3" package/{package.json,LICENSE,lib} package/prebuilds/darwin-arm64.node
cp "$private/better-sqlite3/LICENSE" "$resources/licenses/better-sqlite3-LICENSE"
# The precompiled SQLite binding uses node-addon-api's inline MIT headers.
unpack node-addon-api 8.5.0 \
  '/bRZty2mXUIFY/xU5HLvveNHlswNJej+RnxBjOMkidWfwZzgTbPG1E3K5TOxRLOR+5hX7bSofy8yf1hZevMS8A==' \
  "$scratch/node-addon-api" package/LICENSE.md
cp "$scratch/node-addon-api/LICENSE.md" "$resources/licenses/node-addon-api-LICENSE"
unpack zod 4.6.7 \
  'g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==' \
  "$private/zod" package/{package.json,LICENSE,index.js,v4}
cp "$private/zod/LICENSE" "$resources/licenses/Zod-LICENSE"
codesign --force --sign - "$private/better-sqlite3/prebuilds/darwin-arm64.node"
