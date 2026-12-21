"""Real PDF, PNG and SVG output: Verovio, cairosvg and pypdf run unmocked (remediation plan).

Each test renders a shared fixture and checks what lands on the page, not only that a call
returned: extracted PDF text, page sizes, PNG pixels.
"""

import re
from pathlib import Path

import pypdf
import pytest
from PIL import Image
from sheet_music_mcp_core import paths as core_paths

from render_mcp.engine import render_to_image, render_to_pdf
from render_mcp.server import call_tool_result

pytestmark = pytest.mark.integration

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
# Unicode private-use area: SMuFL glyphs a PDF viewer shows as missing-glyph boxes.
PRIVATE_USE = re.compile("[\ue000-\uf8ff]")


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def pdf_text(path: Path) -> str:
    return "\n".join(page.extract_text() for page in pypdf.PdfReader(path).pages)


class TestTempoMark:
    """REN-1: the tempo-mark note is drawn, not a missing-glyph box."""

    def test_pdf_text_has_no_private_use_character(self, tmp_path):
        out = tmp_path / "tempo.pdf"
        render_to_pdf(fixture("satb05_bb_major_68_dotted_tempo.musicxml"), str(out))
        text = pdf_text(out)
        assert "= 60" in text
        assert not PRIVATE_USE.search(text), [hex(ord(c)) for c in PRIVATE_USE.findall(text)]

    @pytest.mark.parametrize("name", sorted(p.name for p in FIXTURES.glob("*.musicxml")))
    def test_no_fixture_prints_a_private_use_character(self, tmp_path, name):
        out = tmp_path / "score.pdf"
        render_to_pdf(fixture(name), str(out))
        assert not PRIVATE_USE.search(pdf_text(out))


class TestDefaultOutput:
    """REN-2 and REN-7: default names are unique and inside the output root (core C2)."""

    async def test_two_scores_rendered_in_the_same_instant_keep_their_own_files(
        self, tmp_path, monkeypatch
    ):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        monkeypatch.setattr(core_paths, "_timestamp", lambda: "20261221-120000-000000")
        first = await call_tool_result("render_to_pdf", {"musicxml": fixture("satb01_c_major_44.musicxml")})
        second = await call_tool_result(
            "render_to_pdf", {"musicxml": fixture("satb05_bb_major_68_dotted_tempo.musicxml")}
        )
        paths = [Path(r.structured_content["pdf_path"]) for r in (first, second)]
        assert paths[0] != paths[1]
        assert "= 72" in pdf_text(paths[0]) and "= 60" in pdf_text(paths[1])

    async def test_a_default_render_lands_inside_the_output_root(self, tmp_path, monkeypatch):
        root = tmp_path / "root"
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
        result = await call_tool_result("render_to_image", {"musicxml": fixture("satb01_c_major_44.musicxml")})
        path = Path(result.structured_content["image_path"])
        assert path.parent == (root / "render").resolve()
        assert path.read_bytes().startswith(b"\x89PNG")


class TestPngBackground:
    """REN-5: a rendered page is printed on white, not on a transparent sheet."""

    def test_corner_pixel_is_opaque_white(self, tmp_path):
        out = tmp_path / "page.png"
        render_to_image(fixture("satb01_c_major_44.musicxml"), 1, "png", 72, str(out))
        with Image.open(out) as image:
            assert image.convert("RGBA").getpixel((0, 0)) == (255, 255, 255, 255)

    async def test_transparent_background_on_request(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        result = await call_tool_result(
            "render_to_image",
            {"musicxml": fixture("satb01_c_major_44.musicxml"), "dpi": 72, "background": "transparent"},
        )
        with Image.open(result.structured_content["image_path"]) as image:
            assert image.convert("RGBA").getpixel((0, 0))[3] == 0
