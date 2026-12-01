#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Install a five-minute, per-user Paperclip queue poll on macOS."""
import argparse
import os
from pathlib import Path
import plistlib
import re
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


def upgrade_existing():
    plist = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
    if not plist.exists():
        sys.exit("No existing queue launch agent here. Run this on the Mac and account hosting the poll.")
    if not plist.is_file() or plist.is_symlink() or plist.stat().st_uid != os.getuid() or plist.stat().st_mode & 0o022:
        sys.exit("The queue launch agent must be a regular file owned by this account.")
    with plist.open("rb") as stream:
        spec = plistlib.load(stream)
    args = spec.get("ProgramArguments") if isinstance(spec, dict) else None
    if (not isinstance(args, list) or len(args) != 4 or not all(isinstance(arg, str) for arg in args)
            or spec.get("Label") != LABEL or "Program" in spec or args[1] != "-B"
            or not Path(args[0]).is_absolute() or not re.fullmatch(r"python(?:3(?:\.\d+)?)?", Path(args[0]).name)):
        sys.exit("Unrecognized queue launch agent. Its files were preserved.")
    script, profile = map(Path, args[2:])
    if (not profile.is_absolute() or ".." in profile.parts or script != profile.parent / "review-queue-sync.py"
            or script == profile or not profile.parent.is_dir() or not profile.is_file() or not script.is_file()):
        sys.exit("Unrecognized queue paths. Its files were preserved.")
    for path in (profile.parent, profile, script):
        st = path.lstat()
        if st.st_uid != os.getuid() or st.st_mode & 0o077 or stat.S_ISLNK(st.st_mode):
            sys.exit("Use a private queue directory and files owned by the current account.")
    payload = Path(__file__).with_name("sync.py").read_bytes()
    if script.read_bytes() != payload:
        replace(script, payload)
    print("Queue program is current. The next scheduled poll uses it with the existing profile.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("profile", type=Path, nargs="?")
    choice.add_argument("--upgrade", action="store_true", help="upgrade the existing scheduled queue program")
    args = parser.parse_args()
    if sys.platform != "darwin":
        sys.exit("This installer requires macOS.")
    if args.upgrade:
        upgrade_existing()
        return
    profile = args.profile.absolute()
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
