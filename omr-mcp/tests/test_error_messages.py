"""Error messages never show the server's file-system paths (core public_message)."""

import json

import omr_mcp.server as srv

from .conftest import TINY_PNG

SECRET = "/home/alice/.cache/oemer/checkpoints/unet.onnx"


async def test_an_unexpected_failure_hides_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    image = tmp_path / "page.png"
    image.write_bytes(TINY_PNG)

    def broken(path, engine="oemer"):
        raise RuntimeError(f"cannot load model {SECRET}")

    monkeypatch.setattr(srv, "recognize_image", broken)
    result = await srv.call_tool("recognize_sheet", {"image": str(image)})

    payload = json.loads(result[0].text)
    assert payload == {"error": "Failed to process image: cannot load model <path>", "error_code": "PROCESSING_FAILED"}
