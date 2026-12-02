# SPDX-License-Identifier: Apache-2.0
"""Refresh live evidence for an already imported, owner-scoped chat inventory."""

import argparse
import importlib
import json
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True  # The helper modules can reside inside a signed app bundle.

from publish import locked_directory, private_json, write_snapshot

code = importlib.import_module("claude-code")
grok = importlib.import_module("grok-bot")
SCOPE_FIELDS = ("origin", "companyId", "projectId", "userId")
READ_ERRORS = (OSError, ValueError, TypeError, OverflowError, RecursionError, subprocess.TimeoutExpired)


def refresh_code(existing, home, now):
    live = code.live_sessions(home / ".claude", now)
    result = []
    for old in existing:
        chat = dict(old)
        entry = live.pop(chat["id"], None)
        if entry:
            updated = max(chat["updatedAt"], entry["updatedAt"])
            chat.update(entry, updatedAt=updated)
        else:
            chat.pop("open", None)
            chat["state"] = "stale"
        result.append(chat)
    for sid, entry in live.items():
        result.append({"title": f"Claude session {sid[:8]}", **entry})
    return result


def refresh_grok(existing, home, now):
    live = grok.collect(home / "Library/Application Support/Grok Bot/sand-client-persistence", now)
    prior = {chat["id"]: chat for chat in existing}
    result = []
    for row in live:
        if row["id"] in prior:
            chat = {**prior[row["id"]], **row}
            if not row.get("open"):
                chat.pop("open", None)
            result.append(chat)
    if existing and not result:
        # The cache may now belong to a different active Grok account.
        raise ValueError("No enrolled bot matches the active account")
    return result


def refresh(directory, scope, home, now):
    if not isinstance(scope, dict) or set(scope) != set(SCOPE_FIELDS) or not all(
            isinstance(v, str) and v.strip() for v in scope.values()):
        raise ValueError("Invalid scope")
    with locked_directory(directory):
        target = directory / "external-chats.json"
        if not target.exists():
            return
        portfolio = private_json(directory / "portfolio.json")
        snapshot = private_json(target)
        if (snapshot.get("version") != 1 or snapshot.get("scope") != scope or
                any(portfolio.get(k) != scope[k] for k in scope)):
            return
        rows = snapshot["chats"]
        observed = dict(snapshot.get("sourceObservedAt", {}))
        for row in rows:
            observed.setdefault(row["source"], snapshot["observedAt"])
        stamp = code.iso(now)
        changed = False
        for source, collect in (("claude-code", refresh_code), ("grok-bot", refresh_grok)):
            if source not in observed:
                continue
            old = [chat for chat in rows if chat["source"] == source]
            try:
                current = collect(old, home, now)
            except READ_ERRORS:
                continue
            rows = [chat for chat in rows if chat["source"] != source] + current
            observed[source] = stamp
            changed = True
        if changed:
            keys = {(c["source"], c["id"]) for c in rows}
            bindings = [b for b in snapshot["bindings"] if (b["source"], b["id"]) in keys]
            output = {**snapshot, "observedAt": stamp, "sourceObservedAt": observed,
                      "chats": rows, "bindings": bindings}
            write_snapshot(directory, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", required=True, type=Path)
    parser.add_argument("--scope-json", required=True)
    args = parser.parse_args()
    try:
        refresh(args.directory, json.loads(args.scope_json), Path.home(), time.time())
    except (KeyError, ValueError, OSError, TypeError, subprocess.SubprocessError):
        parser.exit(1, "Could not refresh the scoped local chat inventory.\n")
