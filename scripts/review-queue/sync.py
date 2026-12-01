#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Mirror requested GitHub PR reviews to a dedicated local Paperclip project."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request


TRACKING = "gridlith-track-until-closed"


class SyncError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise SyncError(message)


def check_pr(pr):
    node = pr.get("node_id")
    url = pr.get("html_url", "")
    match = re.fullmatch(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/([1-9]\d*)", url)
    require(match and isinstance(node, str) and re.fullmatch(r"[A-Za-z0-9_=-]+", node)
            and len(node) <= 200 and pr.get("number") == int(match[2])
            and isinstance(pr.get("title"), str) and pr["title"].strip(), "Unexpected GitHub PR.")
    return dict(node=node, repo=match[1], number=int(match[2]), url=url, title=pr["title"])


def github(path, **fields):
    command = ["gh", "api", "--hostname", "github.com", "--method", "GET", path]
    for key, value in fields.items():
        command.extend(["-f", f"{key}={value}"])
    result = subprocess.run(command, capture_output=True, timeout=45, check=False)
    require(result.returncode == 0, "GitHub read failed; verify the local gh sign-in and repository access.")
    return json.loads(result.stdout)


def snapshot(read):
    rows = {}
    expected = None
    for page in range(1, 11):
        data = read("search/issues", q="is:open is:pr review-requested:@me",
                    sort="created", order="asc", per_page=100, page=page)
        total = data.get("total_count")
        require(isinstance(total, int) and 0 <= total <= 1000
                and data.get("incomplete_results") is False and isinstance(data.get("items"), list)
                and (expected is None or total == expected), "Incomplete or changing GitHub search.")
        expected = total
        for raw in data["items"]:
            require(raw.get("state") == "open" and raw.get("pull_request"), "Unexpected GitHub search row.")
            pr = check_pr(raw)
            require(pr["node"] not in rows, "Duplicate PR across GitHub pages; retry next poll.")
            rows[pr["node"]] = pr
        if len(rows) == expected:
            return rows
        require(len(data["items"]) == 100 and len(rows) < expected, "Truncated GitHub search.")
    raise SyncError("GitHub search exceeded its result limit.")


def tracked_open_pr(read, record):
    detail = read(f'repos/{record["repo"]}/pulls/{record["number"]}')
    pr = check_pr(detail)
    require(pr["node"] == record["node"] and detail.get("state") in {"open", "closed"},
            "GitHub did not confirm the tracked PR identity and state.")
    return pr if detail["state"] == "open" else None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Board:
    def __init__(self, config):
        self.config = config
        origin = urllib.parse.urlsplit(config["origin"])
        require(origin.scheme == "http" and ipaddress.ip_address(origin.hostname).is_loopback
                and origin.port and not origin.username and not origin.password
                and not origin.path.strip("/") and not origin.query and not origin.fragment,
                "Paperclip must use a literal loopback origin and explicit port.")
        for key in ("companyId", "projectId", "userId"):
            require(re.fullmatch(r"[\w-]{1,160}", config[key]), "Invalid local scope.")
        self.origin = origin.scheme + "://" + origin.netloc
        self.open = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def call(self, path, method="GET", data=None):
        token = self.config["token"]
        require(isinstance(token, str) and token and not any(c.isspace() for c in token), "Invalid local credential.")
        req = urllib.request.Request(self.origin + "/api/" + path, method=method,
            data=json.dumps(data).encode() if data is not None else None,
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                     "Accept": "application/json", "Origin": self.origin})
        try:
            with self.open.open(req, timeout=15) as response:
                require(response.headers.get_content_type() == "application/json", "Unexpected Paperclip response.")
                return json.load(response)
        except urllib.error.HTTPError as e:
            raise SyncError(f"Paperclip {method} failed (HTTP {e.code}).") from None


def mark(scope, node):
    return "gridlith-review-" + hashlib.sha256((scope + "\n" + node).encode()).hexdigest()


def verify_issue(issue, config, marker, expected=None):
    require(isinstance(issue, dict) and re.fullmatch(r"[\w-]+", issue.get("id", ""))
            and (expected is None or issue["id"] == expected)
            and issue.get("companyId") == config["companyId"] and issue.get("projectId") == config["projectId"]
            and marker in (issue.get("description") or "").splitlines(), "Paperclip issue ownership could not be verified.")


def recover_intent(board, marker):
    c = board.config
    offset, seen, matches = 0, set(), []
    while True:
        query = urllib.parse.urlencode({"projectId": c["projectId"], "limit": 100, "offset": offset})
        page = board.call(f'companies/{c["companyId"]}/issues?{query}')
        require(isinstance(page, list), "Local issue scan was incomplete.")
        if not page:
            break
        for row in page:
            issue_id = row.get("id")
            require(isinstance(issue_id, str) and re.fullmatch(r"[\w-]+", issue_id)
                    and issue_id not in seen, "Unstable local issue scan.")
            seen.add(issue_id)
            item = board.call("issues/" + issue_id)
            require(item.get("companyId") == c["companyId"] and item.get("projectId") == c["projectId"],
                    "Local issue scan exceeded its scope.")
            if marker in (item.get("description") or "").splitlines():
                matches.append(item)
        offset += len(page)
    require(len(matches) <= 1, "Duplicate local issue markers require review.")
    return matches[0] if matches else None


def sync(db, board, read=github):
    c = board.config
    viewer = read("user")
    require(isinstance(viewer.get("id"), int) and isinstance(viewer.get("login"), str), "Unexpected GitHub identity.")
    scope = json.dumps([board.origin, c["companyId"], c["projectId"], c["userId"], viewer["id"]])
    stored = db.execute("select scope from binding").fetchone()
    require(not stored or stored[0] == scope, "Profile or GitHub identity changed; this queue belongs to another scope.")
    project = board.call("projects/" + c["projectId"])
    require(project.get("id") == c["projectId"] and project.get("companyId") == c["companyId"], "Local project mismatch.")
    rows = snapshot(read)
    requested = len(rows)
    existing = {r["node"]: dict(r) for r in db.execute("select * from mapping")}
    observed = {}
    for node, record in existing.items():
        if not record["active"] and node not in rows:
            continue
        if node not in rows:
            pr = tracked_open_pr(read, record)
            if pr is not None:
                rows[node] = pr
        if record["issue"] is None:
            if node in rows:
                continue  # Replay the same server idempotency key after an uncertain create.
            item = recover_intent(board, mark(scope, node))
            if item is None:
                continue
            record["issue"] = item["id"]
        else:
            item = board.call("issues/" + record["issue"])
        verify_issue(item, c, mark(scope, node), record["issue"])
        observed[node] = item
    if not stored:
        db.execute("insert into binding values (?)", (scope,))
        db.commit()
    counts = {"requested": requested, "created": 0, "updated": 0, "retired": 0, "unchanged": 0}
    for node, pr in rows.items():
        marker = mark(scope, node)
        title = (f'Review {pr["repo"]}#{pr["number"]}: ' + pr["title"])[:240]
        key = existing.get(node)
        if key and key["issue"]:
            item = observed[node]
            change = {}
            if key["title"] != pr["title"] or key["repo"] != pr["repo"]:
                change["title"] = title
            if key["url"] != pr["url"]:
                change["description"] = item["description"].replace(key["url"], pr["url"], 1)
            description = change.get("description", item["description"])
            if description == f'{pr["url"]}\n\n{marker}':
                change["description"] = description + "\n" + TRACKING
            if not key["active"] or item.get("status") in {"done", "cancelled"}:
                change.update(status="in_review", assigneeUserId=c["userId"])
            if change:
                item = board.call("issues/" + key["issue"], "PATCH", change)
                verify_issue(item, c, marker, key["issue"])
                counts["updated"] += 1
            else:
                counts["unchanged"] += 1
        else:
            db.execute("insert or replace into mapping values (?,NULL,?,?,?,?,1)",
                       (node, pr["repo"], pr["number"], pr["url"], pr["title"]))
            db.commit()
            item = board.call("companies/" + c["companyId"] + "/issues", "POST", {
                "title": title, "description": f'{pr["url"]}\n\n{marker}\n{TRACKING}', "status": "in_review",
                "projectId": c["projectId"], "assigneeUserId": c["userId"], "idempotencyKey": marker})
            verify_issue(item, c, marker)
            require(item.get("assigneeUserId") == c["userId"], "Paperclip operator assignment was not verified.")
            counts["created"] += 1
        db.execute("insert or replace into mapping values (?,?,?,?,?,?,1)",
                   (node, item["id"], pr["repo"], pr["number"], pr["url"], pr["title"]))
        db.commit()
    for node, key in existing.items():
        if node in rows or not key["active"]:
            continue
        if node in observed:
            item = observed[node]
            change = {"status": "done"}
            if item["description"].endswith("\n" + TRACKING):
                change["description"] = item["description"].removesuffix("\n" + TRACKING)
            updated = board.call("issues/" + key["issue"], "PATCH", change)
            verify_issue(updated, c, mark(scope, node), key["issue"])
        db.execute("update mapping set active=0, issue=? where node=?", (key["issue"], node))
        db.commit()
        counts["retired"] += 1
    return counts


def init(db):
    db.row_factory = sqlite3.Row
    db.execute("create table if not exists binding (scope text not null)")
    db.execute("""create table if not exists mapping(node text primary key, issue text unique,
               repo text not null, number integer not null, url text not null, title text not null, active integer not null)""")


def write_status(directory, result):
    # A fresh file and atomic rename let readers observe a complete private status.
    result["timeUtc"] = datetime.now(timezone.utc).isoformat()
    with tempfile.NamedTemporaryFile("w", dir=directory, delete=False) as output:
        json.dump(result, output, sort_keys=True)
        output.write("\n")
        name = output.name
    os.replace(name, directory / "sync-status.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    profile = parser.parse_args().profile
    os.umask(0o077)
    for path in [profile.parent, profile]:
        s = path.lstat()
        require(s.st_uid == os.getuid() and not s.st_mode & 0o077 and not stat.S_ISLNK(s.st_mode),
                "The local queue directory and profile must be private.")
    require(profile.is_file(), "Invalid local profile.")
    with (profile.parent / "sync.lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Another sync is running.")
            return
        with sqlite3.connect(profile.parent / "review-queue.sqlite3") as db:
            init(db)
            try:
                counts = sync(db, Board(json.loads(profile.read_text())))
            except Exception:
                write_status(profile.parent, {"ok": False})
                raise
            write_status(profile.parent, {"ok": True, **counts})
            print(json.dumps(counts, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except SyncError as e:
        sys.exit(str(e))
    except (KeyError, TypeError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError):
        sys.exit("Sync stopped. Check the private profile, local board, GitHub session and storage.")
