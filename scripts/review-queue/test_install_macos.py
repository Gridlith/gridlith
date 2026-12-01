# SPDX-License-Identifier: Apache-2.0
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform == "darwin", "macOS installer CLI")
class QueueUpgradeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.tools = Path(os.environ.get("GRIDLITH_TEST_QUEUE_TOOLS", Path(__file__).parent))
        self.queue = self.home / "Private queue"
        self.queue.mkdir(mode=0o700)
        self.profile = self.queue / "profile.json"
        self.profile.write_text("fixture profile")
        self.profile.chmod(0o600)
        self.db = self.queue / "queue.sqlite"
        self.db.write_bytes(b"fixture database")
        self.script = self.queue / "review-queue-sync.py"
        self.script.write_bytes(b"old sync program")
        self.script.chmod(0o600)
        self.plist = self.home / "Library/LaunchAgents/dev.gridlith.review-queue.plist"
        self.plist.parent.mkdir(parents=True)
        self.spec = {"Label": "dev.gridlith.review-queue",
                     "ProgramArguments": ["/usr/local/bin/python3", "-B", str(self.script), str(self.profile)],
                     "StartInterval": 300, "RunAtLoad": True}
        self.plist.write_bytes(plistlib.dumps(self.spec))

    def upgrade(self):
        return subprocess.run([sys.executable, "-B", self.tools / "install_macos.py", "--upgrade"],
                              capture_output=True, env={"HOME": str(self.home), "PATH": "/usr/bin:/bin"})

    def test_upgrade_preserves_existing_profile_database_and_job(self):
        original_plist = self.plist.read_bytes()
        result = self.upgrade()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.script.read_bytes(), (self.tools / "sync.py").read_bytes())
        self.assertEqual(self.script.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.profile.read_text(), "fixture profile")
        self.assertEqual(self.db.read_bytes(), b"fixture database")
        self.assertEqual(self.plist.read_bytes(), original_plist)
        inode = self.script.stat().st_ino
        self.assertEqual(self.upgrade().returncode, 0)
        self.assertEqual(self.script.stat().st_ino, inode)

    def test_refuse_absent_foreign_or_unsafe_installation(self):
        self.plist.unlink()
        self.assertNotEqual(self.upgrade().returncode, 0)
        self.assertFalse(self.plist.exists())
        self.spec["Label"] = "different.launch.agent"
        self.plist.write_bytes(plistlib.dumps(self.spec))
        self.assertNotEqual(self.upgrade().returncode, 0)
        self.spec["Label"] = "dev.gridlith.review-queue"
        self.plist.write_bytes(plistlib.dumps(self.spec))
        self.script.unlink()
        self.script.symlink_to(self.profile)
        self.assertNotEqual(self.upgrade().returncode, 0)
        self.assertTrue(self.script.is_symlink())
        self.assertEqual(self.profile.read_text(), "fixture profile")


if __name__ == "__main__":
    unittest.main()
