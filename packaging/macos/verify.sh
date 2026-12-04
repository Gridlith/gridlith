#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
if [[ $# != 1 ]]; then
  echo 'Usage: verify.sh /path/to/Gridlith.pkg' >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
"$here/verify-local-storage.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
pkgutil --expand-full "$1" "$scratch/expanded"
app="$scratch/expanded/Payload/Gridlith.app"
resources="$app/Contents/Resources"
codesign --verify --deep --strict "$app"
icon=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" "$app/Contents/Info.plist")
iconutil -c iconset "$resources/$icon" -o "$scratch/verified.iconset"
test -s "$scratch/verified.iconset/icon_16x16@2x.png"
for binary in "$app/Contents/MacOS/Gridlith" "$resources/bin/node" "$resources/bin/gridlith-push2-device" "$resources/codex-owner-probe"; do
  [[ $(lipo -archs "$binary") == arm64 ]]
done
# A second owner must never be assumed absent when another process has the rollout open.
probe="$resources/codex-owner-probe"
probe_file="$scratch/rollout.jsonl"
touch "$probe_file"
"$probe" "$probe_file"
(
  exec 9<"$probe_file"
  status=0
  "$probe" "$probe_file" || status=$?
  [[ $status == 1 ]]
)
[[ $("$resources/bin/node" -p 'process.version') == v22.23.1 ]]
concord="$resources/runtime/node_modules/@concord-ai/concord-mcp"
addon="$concord/node_modules/better-sqlite3/prebuilds/darwin-arm64.node"
[[ $(lipo -archs "$addon") == arm64 ]]
codesign --verify --strict "$addon"
for license in Concord better-sqlite3 node-addon-api Zod; do
  test -s "$resources/licenses/$license-LICENSE"
done
(
  cd "$resources/runtime"
  "$resources/bin/node" --input-type=module < "$here/verify-concord.mjs"
)
test -s "$resources/licenses/Node-LICENSE"
test -s "$resources/licenses/LICENSE"
test -s "$resources/licenses/NOTICE"
queue_source="$(dirname "$0")/../../scripts/review-queue"
for script in sync.py install_macos.py; do
  cmp "$queue_source/$script" "$resources/review-queue/$script"
done
GRIDLITH_TEST_QUEUE_TOOLS="$resources/review-queue" python3 -B "$queue_source/test_install_macos.py"
# Paperclip actor IDs are opaque. Exercise the same profile parser as the launcher.
cat > "$scratch/sample.json" <<'JSON'
{"origin":"http://127.0.0.1:3100","companyId":"example-company","projectId":"example-project","issueId":"example-issue","userId":"exampleOperator123","interactionId":"question-1","companyPrefix":"EX"}
JSON
"$app/Contents/MacOS/Gridlith" --check-project-settings "$scratch/sample.json"
sed 's/127\.0\.0\.1/\[::1\]/' "$scratch/sample.json" > "$scratch/ipv6.json"
"$app/Contents/MacOS/Gridlith" --check-project-settings "$scratch/ipv6.json"
sed 's/127\.0\.0\.1/\[::2\]/' "$scratch/sample.json" > "$scratch/nonlocal.json"
if "$app/Contents/MacOS/Gridlith" --check-project-settings "$scratch/nonlocal.json" >/dev/null 2>&1; then
  echo 'Unexpected acceptance of non-loopback HTTP settings' >&2
  exit 1
fi
mkdir -m 700 "$scratch/home"
# Exercise the packaged host with an empty home, no provider credential and no device.
python3 - "$resources" "$scratch/home" <<'PY'
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time
from urllib.parse import urljoin, urlsplit
from urllib.request import build_opener, ProxyHandler

resources = Path(sys.argv[1])
host = subprocess.Popen(
    [resources / "bin/node", "packages/reference-ui/review/server.mjs"],
    cwd=resources / "runtime",
    env={"HOME": sys.argv[2], "PATH": "/usr/bin:/bin", "TMPDIR": sys.argv[2]},
    stdout=subprocess.PIPE,
)
opener = build_opener(ProxyHandler({}))

def next_url():
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if not select.select([host.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
            break
        line = host.stdout.readline()
        if not line:
            raise RuntimeError("Packaged host exited before pairing")
        message = json.loads(line)
        if "url" in message:
            url = message["url"]
            parts = urlsplit(url)
            if parts.scheme != "http" or parts.hostname != "127.0.0.1" or not parts.port:
                raise RuntimeError("Unexpected pairing origin")
            return url
    raise RuntimeError("Packaged host did not offer pairing")

try:
    first = next_url()
    with opener.open(first, timeout=5) as page:
        if page.status != 200 or b'href="/favicon.ico"' not in page.read():
            raise RuntimeError("Packaged browser view unavailable")
    with opener.open(urljoin(first, "/favicon.ico"), timeout=5) as icon:
        if icon.headers.get_content_type() != "image/x-icon" or icon.read(4) != bytes([0, 0, 1, 0]):
            raise RuntimeError("Packaged favicon unavailable")
    host.send_signal(signal.SIGUSR1)
    if first == next_url():
        raise RuntimeError("Host did not rotate the pairing link")
finally:
    host.terminate()
    try:
        host.wait(6)
    except subprocess.TimeoutExpired:
        host.kill()
        host.wait()
        raise
if host.returncode != 0:
    raise SystemExit("Packaged host did not shut down cleanly")
print("Installer payload, code seal, arm64 binaries, bundled runtime, demo, pairing and shutdown passed")
PY
