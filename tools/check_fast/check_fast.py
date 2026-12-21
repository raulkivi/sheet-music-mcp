#!/usr/bin/env python3
"""Helpers for tools/check-fast: version consistency and lock-format guard.

Stdlib only. Run as a script:

    check_fast.py versions [--root DIR]
    check_fast.py lock-format --merge-base REF [--root DIR]

Each prints one problem per line and exits 1 when there is any.
"""

import argparse
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

CORE = "sheet-music-mcp-core"
REVISION_RE = re.compile(r"^revision = \d+$")
INIT_VERSION_RE = re.compile(r'^__version__\s*=\s*"([^"]+)"', re.MULTILINE)


def package_dirs(root):
    """Package directories: the six servers and the shared core."""
    dirs = sorted(p.parent for p in root.glob("*-mcp/pyproject.toml"))
    core = root / CORE
    if (core / "pyproject.toml").is_file():
        dirs.append(core)
    return dirs


def pyproject_version(pkg):
    data = tomllib.loads((pkg / "pyproject.toml").read_text(encoding="utf-8"))
    return data["project"]["version"]


def lock_versions(lock_path):
    """Map package name to version for every entry of a uv.lock."""
    data = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    return {p["name"]: p.get("version") for p in data.get("package", [])}


def _rel(path, root):
    return path.relative_to(root).as_posix()


def _mismatch(path, root, what, found, expected):
    return f"{_rel(path, root)}: {what} is {found}, expected {expected}"


def _check_init(pkg, root, version):
    inits = sorted((pkg / "src").glob("*/__init__.py"))
    if not inits:
        return [f"{_rel(pkg, root)}/src: no package __init__.py found"]
    found = INIT_VERSION_RE.search(inits[0].read_text(encoding="utf-8"))
    if not found:
        return [f"{_rel(inits[0], root)}: no __version__ found"]
    if found.group(1) != version:
        return [_mismatch(inits[0], root, "__version__", found.group(1), version)]
    return []


def _check_server_json(pkg, root, version):
    path = pkg / "server.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    values = [("version", data.get("version"))]
    for i, entry in enumerate(data.get("packages", [])):
        values.append((f"packages[{i}].version", entry.get("version")))
    return [_mismatch(path, root, f'"{key}"', value, version)
            for key, value in values if value != version]


def _check_lock(pkg, root, version, core_version):
    path = pkg / "uv.lock"
    if not path.is_file():
        return []
    entries = lock_versions(path)
    problems = []
    name = tomllib.loads(
        (pkg / "pyproject.toml").read_text(encoding="utf-8"))["project"]["name"]
    if entries.get(name) != version:
        problems.append(_mismatch(
            path, root, f"entry for {name}", entries.get(name), version))
    if core_version and entries.get(CORE) != core_version:
        problems.append(_mismatch(
            path, root, f"entry for {CORE}", entries.get(CORE), core_version))
    return problems


def check_versions(root):
    """Return a list of version-mismatch messages (empty when consistent)."""
    root = Path(root)
    core_dir = root / CORE
    core_version = pyproject_version(core_dir) if core_dir.is_dir() else None
    problems = []
    for pkg in package_dirs(root):
        version = pyproject_version(pkg)
        problems += _check_init(pkg, root, version)
        problems += _check_server_json(pkg, root, version)
        problems += _check_lock(pkg, root, version, core_version)
    return problems


def lock_format_problem(base_text, new_text, any_pyproject_changed):
    """Return a message if a uv.lock change looks accidental, else None."""
    if base_text == new_text:
        return None

    def strip(text):
        return [l for l in text.splitlines() if not REVISION_RE.match(l)]

    if strip(base_text) == strip(new_text):
        return "differs from base only in its revision line"
    if not any_pyproject_changed:
        return "changed but no pyproject.toml changed"
    return None


def _git(root, *args, check=True):
    return subprocess.run(["git", "-C", str(root), *args], check=check,
                          capture_output=True, text=True).stdout


def check_lock_format(root, merge_base):
    root = Path(root)
    changed = _git(root, "diff", "--name-only", merge_base).split()
    pyproject_changed = any(Path(f).name == "pyproject.toml" for f in changed)
    problems = []
    for rel in changed:
        if Path(rel).name != "uv.lock" or not (root / rel).is_file():
            continue
        shown = subprocess.run(["git", "-C", str(root), "show", f"{merge_base}:{rel}"],
                               capture_output=True, text=True)
        if shown.returncode != 0:  # new file: nothing to compare with
            continue
        new_text = (root / rel).read_text(encoding="utf-8")
        msg = lock_format_problem(shown.stdout, new_text, pyproject_changed)
        if msg:
            problems.append(
                f"{rel}: {msg}; fix: git checkout {merge_base[:12]} -- {rel} "
                "and use uv sync --frozen")
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("versions", "lock-format"):
        p = sub.add_parser(name)
        p.add_argument("--root", default=".")
        if name == "lock-format":
            p.add_argument("--merge-base", required=True)
    args = parser.parse_args(argv)
    if args.cmd == "versions":
        problems = check_versions(args.root)
    else:
        problems = check_lock_format(args.root, args.merge_base)
    for line in problems:
        print(line)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
