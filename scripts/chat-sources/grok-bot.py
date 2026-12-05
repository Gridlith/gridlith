# SPDX-License-Identifier: Apache-2.0
"""Export the active local Grok Bot account's visible roster as Gridlith metadata."""

import argparse
import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import stat
import tempfile
import time
from urllib.parse import quote
import uuid

ACCOUNT_SLOT = "sand.client.slice.client-meta.account-slot"
SCOPE_KEYS = ("origin", "companyId", "projectId", "userId")


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_value(root, key, version, limit):
    filename = base64.b32encode(key.encode()).decode().lower().rstrip("=") + ".blob"
    with os.fdopen(os.open(root / filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
        if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
            raise ValueError("Expected a regular roster metadata file")
        contents = file.read(limit + 1)
        if len(contents) > limit:
            raise ValueError("Roster metadata exceeds the supported size")
    wrapper = json.loads(contents)
    if not isinstance(wrapper, dict) or type(wrapper.get("schemaVersion")) is not int or wrapper["schemaVersion"] != version:
        raise ValueError("Unsupported roster metadata version")
    return wrapper.get("value")


def collect(root, now):
    account = read_value(root, ACCOUNT_SLOT, 1, 4096)
    if not isinstance(account, str) or not account.strip():
        raise ValueError("No active Grok Bot account")
    key = "sand.client.slice.account." + quote(account, safe="!~*'()") + ".roster.last-roster"
    roster = read_value(root, key, 4, 16 * 1024 * 1024)
    if not isinstance(roster, dict) or not isinstance(roster.get("rows"), list):
        raise ValueError("Unsupported Grok Bot roster")
    result = {}
    for row in roster["rows"]:
        if not isinstance(row, dict) or row.get("isHiddenFromSidebar") is not False or row.get("isRemovedFromSidebar") is not False:
            continue
        sid, title, millis = row.get("id"), row.get("name"), row.get("lastActivityAt")
        if not isinstance(sid, str) or not 0 < len(sid) <= 160 or sid.strip() != sid:
            continue
        if not isinstance(title, str) or not title.strip() or type(millis) is not int or not 0 < millis <= (now + 60) * 1000:
            continue
        if sid in result:
            raise ValueError("Duplicate visible identifier in Grok Bot roster")
        title = " ".join(title.split())[:160]
        result[sid] = {
            "source": "grok-bot", "id": sid, "title": title, "updatedAt": iso(millis / 1000),
            "state": "attention" if row.get("awaitingUserResponse") is True else "stale",
            "nativeProject": {"id": "grok-bot:" + sid, "name": title},
        }
        if row.get("awaitingUserResponse") is True:
            result[sid]["open"] = True
        elif "awaitingUserResponse" in row and (row["awaitingUserResponse"] is False or row["awaitingUserResponse"] is None):
            result[sid]["open"] = False
    if read_value(root, ACCOUNT_SLOT, 1, 4096) != account:
        raise ValueError("The active Grok Bot account changed during import")
    return list(result.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope-file", type=Path, required=True)
    parser.add_argument("--store", type=Path, default=Path.home() / "Library/Application Support/Grok Bot/sand-client-persistence")
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        portfolio = json.loads(args.scope_file.read_bytes())
        scope = portfolio.get("scope", portfolio)
        if not isinstance(scope, dict) or not all(isinstance(scope.get(k), str) and scope[k] for k in SCOPE_KEYS):
            raise ValueError("Invalid Gridlith scope")
        chats = collect(args.store, time.time())
        fragment = {"version": 1, "scope": {k: scope[k] for k in SCOPE_KEYS}, "observedAt": iso(time.time()),
                    "chats": chats, "bindings": []}
        destination = args.output_dir / ("gridlith-grok-bot-" + str(uuid.uuid4()) + ".json")
        with tempfile.NamedTemporaryFile(mode="w", dir=args.output_dir, prefix=".grok-import-", delete=False) as file:
            try:
                json.dump(fragment, file, ensure_ascii=True, allow_nan=False)
                file.write("\n")
                file.flush()
                os.fsync(file.fileno())
                os.replace(file.name, destination)
            finally:
                Path(file.name).unlink(missing_ok=True)
    except (ValueError, OSError, AttributeError):
        parser.exit(1, "Could not verify the active Grok Bot roster or write the private fragment.\n")
    print(f"{len(chats)} bots saved to {destination}")


if __name__ == "__main__":
    main()
