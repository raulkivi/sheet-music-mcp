#!/usr/bin/env python3
"""Check Markdown diagrams against docs/conventions.md#diagrams.

Reports ASCII box-drawing or arrow diagrams in code blocks (directory trees and
call traces are allowed) and, with --mmdc, every mermaid block that does not
render. Standard library only.

Usage: check_diagrams.py [--mmdc PATH] [--browser PATH] FILE...
Exit: 0 clean, 1 findings, 2 usage error.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys
import tempfile
from typing import Callable, Iterator, Optional

# Box corners and arrow heads drawn with box-drawing dashes. Tree glyphs
# (├ └ │ ─) and plain arrows (→) are left alone so trees and traces pass.
DIAGRAM_MARK = re.compile(r"[┌┐┘]|─+[►>▶]|▶")
OPEN_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
RULE = "draw it in a mermaid block (docs/conventions.md#diagrams)"

# Renders one mermaid source; returns None on success or an error message.
Renderer = Callable[[str], Optional[str]]


def _blocks(text: str) -> Iterator[tuple[int, str, list[str]]]:
    """Yield (1-based fence line, info string, body lines) for each fenced block."""
    lines = text.split("\n")
    i = 0
    while i < len(lines):
        match = OPEN_FENCE.match(lines[i])
        if not match:
            i += 1
            continue
        fence, info = match.group(1), match.group(2).strip()
        close = re.compile(r"^ {0,3}" + re.escape(fence[0]) + "{%d,}\\s*$" % len(fence))
        end = i + 1
        while end < len(lines) and not close.match(lines[end]):
            end += 1
        yield i + 1, info, lines[i + 1:end]
        i = end + 1


def _is_mermaid(info: str) -> bool:
    return info.split()[:1] == ["mermaid"]


def find_ascii_diagrams(text: str) -> list[int]:
    """Return the fence line of every non-mermaid code block that holds an ASCII diagram."""
    return [line for line, info, body in _blocks(text)
            if not _is_mermaid(info) and any(DIAGRAM_MARK.search(row) for row in body)]


def mermaid_blocks(text: str) -> list[tuple[int, str]]:
    """Return (fence line, source) for every mermaid block."""
    return [(line, "\n".join(body)) for line, info, body in _blocks(text) if _is_mermaid(info)]


def check_files(paths: list[pathlib.Path], render: Optional[Renderer]) -> list[str]:
    """Return one message per finding, in file and line order."""
    problems = []
    for path in paths:
        text = path.read_text(encoding="utf-8")
        findings = [(line, f"ASCII diagram: {RULE}") for line in find_ascii_diagrams(text)]
        if render is not None:
            for line, source in mermaid_blocks(text):
                error = render(source)
                if error:
                    findings.append((line, f"Mermaid does not render: {error}"))
        problems.extend(f"{path}:{line}: {message}" for line, message in sorted(findings))
    return problems


class MmdcRenderer:
    """Render with mermaid-cli (mmdc) in a headless browser."""

    def __init__(self, mmdc: str, browser: Optional[str] = None):
        self.mmdc = mmdc
        self._dir = tempfile.TemporaryDirectory()
        config = {"args": ["--no-sandbox"]}
        if browser:
            config["executablePath"] = browser
        self._config = pathlib.Path(self._dir.name, "puppeteer.json")
        self._config.write_text(json.dumps(config), encoding="utf-8")

    def __call__(self, source: str) -> Optional[str]:
        src = pathlib.Path(self._dir.name, "diagram.mmd")
        src.write_text(source, encoding="utf-8")
        result = subprocess.run(
            [self.mmdc, "--quiet", "-p", str(self._config), "-i", str(src),
             "-o", str(pathlib.Path(self._dir.name, "diagram.svg"))],
            capture_output=True, text=True, check=False)
        if result.returncode == 0:
            return None
        return mmdc_error_message(result.stderr) or f"mmdc exited with {result.returncode}"


# A stack frame: "    at fn (file:...:1:2)" from Node, or "fn (https://...:1:2)" from the browser.
STACK_FRAME = re.compile(r"^\s*at |\(\S+:\d+:\d+\)\s*$")


def mmdc_error_message(stderr: str) -> str:
    """Keep the message lines of an mmdc error, up to the first stack frame, on one line."""
    kept = []
    for row in stderr.splitlines():
        if STACK_FRAME.search(row):
            break
        if row.strip():
            kept.append(row.strip())
    return " ".join(kept)[:500]


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("files", nargs="+", type=pathlib.Path)
    parser.add_argument("--mmdc", help="mermaid-cli executable; without it, mermaid blocks are not rendered")
    parser.add_argument("--browser", help="Chrome or Chromium executable for mmdc")
    args = parser.parse_args(argv)
    missing = [str(p) for p in args.files if not p.is_file()]
    if missing:
        print(f"not a file: {', '.join(missing)}", file=sys.stderr)
        return 2
    render = MmdcRenderer(args.mmdc, args.browser) if args.mmdc else None
    problems = check_files(args.files, render)
    for problem in problems:
        print(problem)
    blocks = sum(len(mermaid_blocks(p.read_text(encoding="utf-8"))) for p in args.files)
    checked = "rendered" if render else "found (not rendered)"
    print(f"{len(args.files)} files, {blocks} mermaid blocks {checked}, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
