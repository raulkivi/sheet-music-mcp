"""Unit tests for tools/check_fast/check_fast.py (stdlib only, no network)."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import check_fast  # noqa: E402

CORE = "sheet-music-mcp-core"


def lock_text(entries, revision=3):
    out = ["version = 1", f"revision = {revision}", ""]
    for name, version in entries:
        out += ["[[package]]", f'name = "{name}"', f'version = "{version}"', ""]
    return "\n".join(out)


def make_package(root, name, version, *, core="1.0.0", init=None, server=None,
                 lock=None, core_in_lock=None):
    """Write a minimal package directory under root."""
    pkg = root / name
    mod = name.replace("-", "_")
    (pkg / "src" / mod).mkdir(parents=True)
    (pkg / "pyproject.toml").write_text(
        f'[project]\nname = "{name}"\nversion = "{version}"\n')
    (pkg / "src" / mod / "__init__.py").write_text(
        f'__version__ = "{init or version}"\n')
    entries = [(name, lock or version)]
    if name != CORE:
        entries.append((CORE, core_in_lock or core))
    (pkg / "uv.lock").write_text(lock_text(entries))
    if server is not None:
        (pkg / "server.json").write_text(
            '{"version": "%s", "packages": [{"version": "%s"}]}' % server)
    return pkg


def make_repo(root, **overrides):
    make_package(root, CORE, "1.0.0")
    make_package(root, "omr-mcp", "0.4.0", server=("0.4.0", "0.4.0"),
                 **overrides)


class VersionTests(unittest.TestCase):
    def check(self, **overrides):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_repo(root, **overrides)
            return check_fast.check_versions(root)

    def test_consistent_passes(self):
        self.assertEqual(self.check(), [])

    def test_init_mismatch(self):
        problems = self.check(init="0.4.1")
        self.assertEqual(len(problems), 1)
        self.assertIn("__init__.py", problems[0])
        self.assertIn("0.4.1", problems[0])
        self.assertIn("0.4.0", problems[0])

    def test_server_json_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_repo(root)
            (root / "omr-mcp" / "server.json").write_text(
                '{"version": "0.4.0", "packages": [{"version": "0.3.9"}]}')
            problems = check_fast.check_versions(root)
        self.assertEqual(len(problems), 1)
        self.assertIn("server.json", problems[0])
        self.assertIn("0.3.9", problems[0])
        self.assertIn("0.4.0", problems[0])

    def test_own_lock_entry_mismatch(self):
        problems = self.check(lock="0.3.0")
        self.assertEqual(len(problems), 1)
        self.assertIn("omr-mcp/uv.lock", problems[0])
        self.assertIn("0.3.0", problems[0])
        self.assertIn("0.4.0", problems[0])

    def test_core_entry_in_server_lock_mismatch(self):
        problems = self.check(core_in_lock="0.9.0")
        self.assertEqual(len(problems), 1)
        self.assertIn("omr-mcp/uv.lock", problems[0])
        self.assertIn("0.9.0", problems[0])
        self.assertIn("1.0.0", problems[0])


class LockFormatTests(unittest.TestCase):
    base = lock_text([("a", "1"), (CORE, "1.0.0")], revision=3)

    def test_unchanged_is_fine(self):
        self.assertIsNone(check_fast.lock_format_problem(self.base, self.base, False))

    def test_revision_only_flagged(self):
        new = lock_text([("a", "1"), (CORE, "1.0.0")], revision=4)
        msg = check_fast.lock_format_problem(self.base, new, True)
        self.assertIn("revision", msg)

    def test_change_without_pyproject_flagged(self):
        new = lock_text([("a", "2"), (CORE, "1.0.0")], revision=3)
        msg = check_fast.lock_format_problem(self.base, new, False)
        self.assertIsNotNone(msg)

    def test_change_with_pyproject_not_flagged(self):
        new = lock_text([("a", "2"), (CORE, "1.0.0")], revision=3)
        self.assertIsNone(check_fast.lock_format_problem(self.base, new, True))


if __name__ == "__main__":
    unittest.main()
