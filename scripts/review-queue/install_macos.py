#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Install a five-minute, per-user Paperclip queue poll on macOS."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import stat
import subprocess
import sys
import tempfile

LABEL = "dev.gridlith.review-queue"


def replace(path, data):
    with tempfile.NamedTemporaryFile("wb", dir=path.parent, delete=False) as f:
        f.write(data)
        name = f.name
    os.replace(name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    profile = parser.parse_args().profile.absolute()
    if sys.platform != "darwin":
        sys.exit("This installer requires macOS.")
    for path in (profile.parent, profile):
        st = path.lstat()
        if st.st_uid != os.getuid() or st.st_mode & 0o077 or stat.S_ISLNK(st.st_mode):
            sys.exit("Use a private profile and directory owned by the current account.")
    gh = shutil.which("gh")
    if not gh:
        sys.exit("Install and authenticate GitHub CLI first.")
    os.umask(0o077)
    agents = Path.home() / "Library/LaunchAgents"
    agents.mkdir(exist_ok=True)
    script = profile.parent / "review-queue-sync.py"
    plist = agents / (LABEL + ".plist")
    args = [sys.executable, "-B", str(script), str(profile)]
    target = f"gui/{os.getuid()}"
    job = f"{target}/{LABEL}"
    spec = {"Label": LABEL, "ProgramArguments": args, "RunAtLoad": True, "StartInterval": 300,
            "EnvironmentVariables": {"PATH": str(Path(gh).parent) + ":/usr/bin:/bin"},
            "ProcessType": "Background"}
    loaded = subprocess.run(["launchctl", "print", job], capture_output=True).returncode == 0
    if loaded or plist.exists():
        if not plist.is_file() or plist.is_symlink() or plistlib.loads(plist.read_bytes()).get("ProgramArguments", [])[2:] != args[2:]:
            sys.exit("Another job uses this label. Its configuration was preserved.")
    if loaded:
        subprocess.run(["launchctl", "bootout", job], check=True)
    replace(script, Path(__file__).with_name("sync.py").read_bytes())
    replace(plist, plistlib.dumps(spec))
    subprocess.run(["launchctl", "bootstrap", target, str(plist)], check=True)
    print(f"Installed {LABEL}. Polls every five minutes while this user is logged in.")
    print(f"Status: {profile.parent / 'sync-status.json'}")


if __name__ == "__main__":
    main()
