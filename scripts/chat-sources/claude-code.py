# SPDX-License-Identifier: Apache-2.0
"""Build a private, local fragment of Claude Code session metadata."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time

UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
MAX_RECORD = 2 * 1024 * 1024
DAY = 86400


def label(value):
    if isinstance(value, str):
        return " ".join(value.split())[:160]
    return ""


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def live_process(record):
    pid, started = record.get("pid"), record.get("procStart")
    if type(pid) is not int or pid <= 1 or not isinstance(started, str) or not started.strip():
        return False
    result = subprocess.run(
        ["/bin/ps", "-p", str(pid), "-o", "uid=", "-o", "lstart="], capture_output=True, text=True,
        timeout=2, env={**os.environ, "LC_ALL": "C"},
    )
    if result.returncode and (result.returncode != 1 or result.stderr.strip()):
        raise OSError("Process registry unavailable")
    return result.returncode == 0 and result.stdout.split() == [str(os.getuid()), *started.split()]


def project(cwd):
    if not isinstance(cwd, str) or not os.path.isabs(cwd):
        return None
    path = Path(os.path.normpath(cwd))
    return {"id": hashlib.sha256(os.fsencode(path)).hexdigest(), "name": label(path.name) or "Filesystem root"}


def session_metadata(file):
    # Transcript records may contain large tool results. Bound memory and parse
    # only session identity/project metadata and explicitly declared titles.
    cwd = auto = custom = None
    top_level = False
    with file.open("rb") as stream:
        while line := stream.readline(MAX_RECORD):
            if len(line) == MAX_RECORD and not line.endswith(b"\n"):
                while line and not line.endswith(b"\n"):
                    line = stream.readline(MAX_RECORD)
                continue
            if not (b'"customTitle"' in line or b'"aiTitle"' in line or
                    (not top_level and b'"isSidechain"' in line)):
                continue
            try:
                record = json.loads(line)
            except (ValueError, UnicodeError, RecursionError):
                continue
            if not isinstance(record, dict) or record.get("sessionId") != file.stem:
                continue
            kind = record.get("type")
            if kind == "custom-title":
                custom = label(record.get("customTitle"))
            elif kind == "ai-title":
                auto = label(record.get("aiTitle"))
            elif kind in {"user", "assistant", "system"} and not top_level:
                if record.get("isSidechain") is False:
                    top_level = True
                    cwd = record.get("cwd")
    return (cwd, custom or auto) if top_level else None


def live_sessions(root, now, check_process=live_process):
    sessions = {}
    registry = root / "sessions"
    info = registry.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise ValueError("Expected an owned session registry")
    for file in registry.iterdir():
        if file.suffix != ".json":
            continue
        try:
            with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_size > MAX_RECORD:
                    raise ValueError("Invalid session registry entry")
                record = json.loads(stream.read(MAX_RECORD + 1))
        except FileNotFoundError:
            continue
        if not isinstance(record, dict) or record.get("kind") != "interactive":
            continue
        sid = record.get("sessionId")
        if not isinstance(sid, str) or not UUID.fullmatch(sid) or not check_process(record):
            continue
        millis = record.get("updatedAt")
        if type(millis) not in (int, float) or not 0 < millis <= (now + 60) * 1000:
            continue
        chat = {"source": "claude-code", "id": sid, "open": True, "updatedAt": iso(millis / 1000)}
        chat["state"] = {"busy": "working", "idle": "idle", "waiting": "attention", "waiting_for_permission": "attention"}.get(
            record.get("status"), "stale")
        if name := label(record.get("name")):
            chat["title"] = name
        if group := project(record.get("cwd")):
            chat["nativeProject"] = group
        if sid not in sessions or sessions[sid]["updatedAt"] < chat["updatedAt"]:
            sessions[sid] = chat
    return sessions


def collect(root, now, check_process=live_process):
    chats = {}
    for folder in sorted((root / "projects").glob("*")):
        if folder.is_symlink() or not folder.is_dir():
            continue
        for file in sorted(folder.glob("*.jsonl")):
            if not UUID.fullmatch(file.stem) or file.is_symlink() or not file.is_file():
                continue
            try:
                updated = file.stat().st_mtime
                if not now - 30 * DAY <= updated <= now + 60:
                    continue
                metadata = session_metadata(file)
            except FileNotFoundError:
                continue
            if not metadata:
                continue
            cwd, title = metadata
            stamp = iso(updated)
            old = chats.get(file.stem)
            if old and old["updatedAt"] >= stamp:
                continue
            chat = {"source": "claude-code", "id": file.stem, "title": title or f"Claude session {file.stem[:8]}",
                    "updatedAt": stamp, "state": "stale"}
            if group := project(cwd):
                chat["nativeProject"] = group
            chats[file.stem] = chat
    if (root / "sessions").is_dir():
        for sid, entry in live_sessions(root, now, check_process).items():
            chat = chats.setdefault(sid, {"title": f"Claude session {sid[:8]}"})
            stamp = max(chat.get("updatedAt", ""), entry["updatedAt"])
            chat.update(entry, updatedAt=stamp)
    return sorted(chats.values(), key=lambda chat: (chat["updatedAt"], chat["id"]), reverse=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope-file", type=Path, required=True, help="Existing scoped Gridlith portfolio or inventory")
    parser.add_argument("--claude-dir", type=Path, default=Path.home() / ".claude")
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    portfolio = json.loads(args.scope_file.read_bytes())
    scope = portfolio.get("scope", portfolio)
    keys = ("origin", "companyId", "projectId", "userId")
    if not isinstance(scope, dict) or not all(isinstance(scope.get(k), str) and scope[k] for k in keys):
        parser.error("Missing Gridlith scope")
    if not (args.claude_dir / "projects").is_dir():
        parser.error("Claude project catalog unavailable")
    chats = collect(args.claude_dir, time.time())
    fragment = {"version": 1, "scope": {k: scope[k] for k in keys}, "observedAt": iso(time.time()),
                "chats": chats, "bindings": []}
    with tempfile.NamedTemporaryFile(mode="w", dir=args.output_dir, prefix="gridlith-claude-code-",
                                     suffix=".json", delete=False) as output:
        json.dump(fragment, output, ensure_ascii=True, allow_nan=False)
        output.write("\n")
    print(f"{len(chats)} sessions saved to {output.name}")


if __name__ == "__main__":
    main()
