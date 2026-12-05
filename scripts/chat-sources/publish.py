# SPDX-License-Identifier: Apache-2.0
"""Combine complete source snapshots for one local portfolio."""
from contextlib import contextmanager
import fcntl
import argparse
import json
import os
import re
import stat
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

SOURCES = {"grok-bot", "claude-desktop", "claude-code"}


def private_json(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, encoding="utf-8") as handle:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Expected an owner-only metadata file")
        if info.st_size > 32 * 1024 * 1024:
            raise ValueError("Metadata exceeds the supported size")
        return json.load(handle)


def group_metadata(value):
    return {key: value[key] for key in ("id", "name")}


def chat_metadata(chat, fresh):
    row = {key: chat[key] for key in ("id", "source", "title", "updatedAt", "state")}
    if fresh and chat.get("open") is True and (row["source"] == "claude-code" or
            (row["source"] == "grok-bot" and row["state"] == "attention")):
        row["open"] = True
    if fresh and chat.get("open") is False and row["source"] in ("claude-code", "grok-bot"):
        row["open"] = False
    if not fresh:
        row["state"] = "stale"
    if chat.get("priority") in ("regular", "high"):
        row["priority"] = chat["priority"]
    for key in ("nativeProject", "nativeWorkstream"):
        if key in chat:
            row[key] = group_metadata(chat[key])
    if row["source"] == "claude-desktop":
        chat_id = row["id"]
        route = None
        if re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", chat_id):
            route = "chat"
        elif re.fullmatch(r"cse_[a-zA-Z0-9]+", chat_id):
            route = "cowork"
        if route and chat.get("url") == f"https://claude.ai/{route}/{chat_id}":
            row["url"] = chat["url"]
    return row


@contextmanager
def locked_directory(directory):
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Expected an owner-only Gridlith directory")
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def publish(directory, fragments):
    with locked_directory(directory):
        publish_locked(directory, fragments)


def publish_locked(directory, fragments):
    portfolio = private_json(directory / "portfolio.json")
    scope = {key: portfolio[key] for key in ("origin", "companyId", "projectId", "userId")}
    now = datetime.now(timezone.utc)
    chats, bindings, times = [], [], {}
    for source, path in fragments.items():
        snapshot = private_json(path)
        if snapshot["version"] != 1 or snapshot["scope"] != scope:
            raise ValueError("Source portfolio mismatch")
        observed = datetime.fromisoformat(snapshot["observedAt"].replace("Z", "+00:00"))
        times[source] = snapshot["observedAt"]
        fresh = -timedelta(minutes=1) <= now - observed <= timedelta(minutes=15)
        ids = set()
        for chat in snapshot["chats"]:
            if chat["source"] != source or not chat["id"] or chat["id"] in ids:
                raise ValueError("Unexpected or duplicate source identity")
            ids.add(chat["id"])
            chats.append(chat_metadata(chat, fresh))
        for binding in snapshot["bindings"]:
            if binding["source"] != source or binding["id"] not in ids:
                raise ValueError("Unknown binding identity")
            entry = {"source": source, "id": binding["id"], "project": group_metadata(binding["project"])}
            if "workstream" in binding:
                entry["workstream"] = group_metadata(binding["workstream"])
            bindings.append(entry)
    output = {"version": 1, "scope": scope, "observedAt": now.isoformat(), "sourceObservedAt": times, "chats": chats, "bindings": bindings}
    write_snapshot(directory, output)
    print(f"Published {len(chats)} chats")


def write_snapshot(directory, output):
    scripts = Path(__file__).resolve().parent
    bundled_node = scripts.parent / "bin/node"
    if bundled_node.is_file():
        node = bundled_node
        validator = scripts.parent / "runtime/scripts/chat-sources/validate.mjs"
    else:
        node = "node"
        validator = scripts / "validate.mjs"
    fd, name = tempfile.mkstemp(dir=directory)
    temp = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(output, handle, ensure_ascii=False)
        subprocess.run([node, validator, temp], check=True)
        os.replace(temp, directory / "external-chats.json")
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", required=True, type=Path)
    for source in sorted(SOURCES):
        parser.add_argument("--" + source, required=True, type=Path)
    args = vars(parser.parse_args())
    directory = args.pop("directory")
    publish(directory, {key.replace("_", "-"): path for key, path in args.items()})
