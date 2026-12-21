"""Command line: record evidence, walk the host checklist, and check a commit for a release.

    release-evidence head                          commit and dirty flag now, as JSON
    release-evidence suite-for PACKAGE             the suite a package's release needs, or nothing
    release-evidence check --suite S [REV]         the gate (exit 0 pass, 1 blocked, 2 error)
    release-evidence check-wheel WHEEL SERVER      fail unless the wheel holds its pages and imports (--install)
    release-evidence core-bound PACKAGE            fail unless the package's core minimum is on PyPI
    release-evidence record --suite S --tests F    write a pytest run's record (pitch-mcp conftest)
    release-evidence checklist SUITE               walk a suite's checklist (host, engines, by ear) and record it
    release-evidence host-checklist                the same for claude-desktop-host

Recording writes a git note under refs/notes/release-evidence and prints the verdict and the push
command. Nothing here pushes.
"""

import argparse
import json
import os
import tomllib
from pathlib import Path
from typing import Callable, Sequence

from . import core_bound, wheel_check
from .checklist import load_rows, setup_text, walk
from .collect import build_evidence, parse_versions, results_from_pytest
from .gitnotes import PUSH_COMMAND, GitError, SubprocessGit, is_dirty, read_note, resolve_commit, toplevel, write_note
from .judge import evaluate, judge, render_verdict, Verdict
from .note import merge_note
from .record import INPUT_DEVICES, Evidence
from .suites import SUITES, suites_for_package


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="release-evidence", description=__doc__.split("\n\n")[0])
    parser.add_argument("--repo", default=".", help="the git checkout (default: the current directory)")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("head", help="print the commit and dirty flag as JSON")

    suite_for = commands.add_parser("suite-for", help="print the suite a package's release needs")
    suite_for.add_argument("package")

    bound = commands.add_parser("core-bound", help="fail unless the package's sheet-music-mcp-core minimum is on PyPI")
    bound.add_argument("package")

    wheel = commands.add_parser("check-wheel", help="check a built server wheel's contents")
    wheel.add_argument("wheel", type=Path)
    wheel.add_argument("server")
    wheel.add_argument("--page", action="append", default=[], help="a UI page the wheel must ship (repeat)")
    wheel.add_argument("--with", dest="extra", action="append", type=Path, default=[], help="more wheels to install with it (local checks only)")
    wheel.add_argument("--install", action="store_true", help="also install it in a clean environment and list tools")

    check = commands.add_parser("check", help="judge a commit's evidence for a suite")
    check.add_argument("--suite", required=True, choices=sorted(SUITES))
    check.add_argument("revision", nargs="?", default="HEAD")

    record = commands.add_parser("record", help="record a pytest run (written by pitch-mcp's conftest)")
    record.add_argument("--suite", required=True, choices=sorted(SUITES))
    record.add_argument("--tests", required=True, type=Path, help="JSON list of {name, outcome, skipReason}")
    record.add_argument("--commit", help="the commit the run started on (default: HEAD now)")
    record.add_argument("--dirty", action="store_true", help="the tree was dirty when the run started")
    record.add_argument("--version", action="append", default=[], metavar="NAME=VERSION")
    record.add_argument("--input-device", choices=INPUT_DEVICES)
    record.add_argument("--notes", default="")

    walked = sorted(name for name, suite in SUITES.items() if suite.checklist)
    walk_parser = commands.add_parser("checklist", help="walk a suite's checklist and record it")
    walk_parser.add_argument("suite", choices=walked)
    walk_parser.add_argument("--version", action="append", default=[], metavar="NAME=VERSION", help="answers a version question up front")
    host = commands.add_parser("host-checklist", help="walk the Claude Desktop host checklist")
    host.add_argument("--claude-version", help="Claude Desktop's version (asked when left out)")
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    ask: Callable[[str], str] = input,
    say: Callable[[str], None] = print,
    now: str | None = None,
) -> int:
    args = _parser().parse_args(argv)
    git = SubprocessGit(args.repo)
    try:
        if args.command == "head":
            say(json.dumps({"commit": resolve_commit(git, "HEAD"), "dirty": is_dirty(git)}))
            return 0
        if args.command == "suite-for":
            for suite in suites_for_package(args.package):
                say(suite.name)
            return 0
        if args.command == "check":
            return _check(git, args, say)
        if args.command == "check-wheel":
            return _check_wheel(args, say)
        if args.command == "core-bound":
            return _core_bound(git, args, say)
        if args.command == "record":
            return _record(git, args, say, now)
        if args.command == "checklist":
            return _checklist(git, args.suite, args.version, ask, say, now)
        versions = [f"claude-desktop={args.claude_version}"] if args.claude_version else []
        return _checklist(git, "claude-desktop-host", versions, ask, say, now)
    except (GitError, ValueError, OSError) as error:
        say(f"error: {error}")
        return 2


def _check(git, args, say) -> int:
    suite = SUITES[args.suite]
    commit = resolve_commit(git, args.revision)
    verdict = evaluate(read_note(git, commit), commit, suite)
    for line in render_verdict(commit, suite, verdict):
        say(line)
    if os.environ.get("GITHUB_ACTIONS") == "true":
        for problem in verdict.problems:
            say(f"::error title=Release evidence ({problem.code})::{problem.message}")
    return 0 if not verdict.problems else 1


def _check_wheel(args, say) -> int:
    problems = wheel_check.inspect_wheel(args.wheel, args.server, args.page)
    if args.install and not problems:
        problems = wheel_check.smoke_installed(args.wheel, args.server, args.page, args.extra)
    for problem in problems:
        say(f"::error title=Wheel check::{problem}" if os.environ.get("GITHUB_ACTIONS") == "true" else problem)
    if not problems:
        say(f"{args.wheel.name}: ok ({len(args.page)} UI pages{', installed and listed' if args.install else ''}).")
    return 1 if problems else 0


def _core_bound(git, args, say) -> int:
    problem = core_bound.check(args.package, Path(toplevel(git)))
    if problem is None:
        say(f"{args.package}: its core minimum is published.")
        return 0
    say(f"::error title=Core not published::{problem}" if os.environ.get("GITHUB_ACTIONS") == "true" else problem)
    return 1


def _record(git, args, say, now) -> int:
    suite = SUITES[args.suite]
    commit = resolve_commit(git, args.commit or "HEAD")
    entries = json.loads(args.tests.read_text("utf-8"))
    evidence = build_evidence(
        suite=suite,
        commit=commit,
        # Dirty at the start, or changed by the run itself.
        dirty=args.dirty or is_dirty(git),
        versions=parse_versions(args.version),
        tests=results_from_pytest(entries),
        notes=args.notes,
        input_device=args.input_device,
        now=now,
    )
    _store(git, evidence, say)
    return 0


def _checklist(git, suite_name, given, ask, say, now) -> int:
    suite = SUITES[suite_name]
    commit = resolve_commit(git, "HEAD")
    dirty_at_start = is_dirty(git)
    say(f"{suite.name} checklist on {commit}{' (working tree has changes: the gate will refuse it)' if dirty_at_start else ''}.")
    if setup_text(name=suite.checklist):
        say(f"Setup: {setup_text(name=suite.checklist)}")
    versions = {suite.package: _package_version(Path(toplevel(git)), suite.version_file or f"{suite.package}/pyproject.toml")}
    answered = parse_versions(given)
    for key, question in suite.asks:
        versions[key] = answered.get(key) or ask(question).strip() or "unknown"
    tests, notes = walk(load_rows(name=suite.checklist), ask=ask, say=say)
    evidence = build_evidence(
        suite=suite,
        commit=commit,
        dirty=dirty_at_start or is_dirty(git),
        versions=versions,
        tests=tests,
        notes=notes,
        input_device=None,
        now=now,
    )
    _store(git, evidence, say)
    return 0


def _package_version(root: Path, version_file: str) -> str:
    """The version in a pyproject.toml ([project] version) or a package.json (version)."""
    try:
        if version_file.endswith(".json"):
            version = json.loads((root / version_file).read_text("utf-8"))["version"]
        else:
            with open(root / version_file, "rb") as f:
                version = tomllib.load(f)["project"]["version"]
    except (OSError, KeyError, TypeError, ValueError, tomllib.TOMLDecodeError):
        return "unknown"
    return version if isinstance(version, str) else "unknown"


def _store(git, evidence: Evidence, say) -> None:
    write_note(git, evidence.commit, merge_note(read_note(git, evidence.commit), evidence))
    suite = SUITES[evidence.suite]
    verdict = Verdict(evidence, judge(evidence, evidence.commit, suite))
    say(f"Recorded {suite.name} evidence on {evidence.commit} (latest run wins).")
    for line in render_verdict(evidence.commit, suite, verdict):
        say(line)
    say(f"Nothing was pushed. To publish the evidence: {PUSH_COMMAND}")

