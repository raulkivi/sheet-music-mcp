"""Verovio is the only backend: a MuseScore binary on the PATH changes nothing (REN-12).

The MuseScore branch turned on by itself when ``mscore4`` was on the PATH, skipped every
Verovio-path fix (tempo glyphs, paper size, header, background, blank-page checks), returned
page 1 for a page past the end and probed the wrong command for its version.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

PROBE = """
import json
from render_mcp import engine, server
import asyncio
caps = json.loads(asyncio.run(server.call_tool("list_capabilities", {}))[0].text)
print(json.dumps({"backend": engine.detect_backend(), "caps_backend": caps["backend"],
                  "health": engine.get_health_status()["backend"]}))
"""


def test_fake_mscore4_on_the_path_does_not_change_the_backend(tmp_path):
    fake = tmp_path / "mscore4"
    fake.write_text("#!/bin/sh\necho 'MuseScore4 4.0'\n")
    fake.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}", "SHEET_MUSIC_OUTPUT_ROOT": str(tmp_path)}
    output = subprocess.run(
        [sys.executable, "-c", PROBE], env=env, capture_output=True, text=True, check=True,
        cwd=Path(__file__).parents[1],
    ).stdout
    assert json.loads(output.strip().splitlines()[-1]) == {
        "backend": "verovio", "caps_backend": "verovio", "health": "verovio",
    }
