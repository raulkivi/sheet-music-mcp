"""Error messages never show the server's file-system paths (core public_message)."""

import json

from render_mcp import server
from render_mcp.server import call_tool_result

from .test_server import VALID_MUSICXML

SECRET = "/home/alice/.fonts/Bravura.otf"


async def test_a_rendering_failure_hides_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))

    def broken(*_args, **_kwargs):
        raise OSError(f"cannot load font {SECRET}")

    monkeypatch.setattr(server, "render_to_pdf", broken)
    result = await call_tool_result("render_to_pdf", {"musicxml": VALID_MUSICXML})

    payload = json.loads(result.content[0].text)
    assert payload == {"error": "Rendering failed: cannot load font <path>", "error_code": "PROCESSING_FAILED"}
