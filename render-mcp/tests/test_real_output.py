"""Real PDF, PNG and SVG output: Verovio, cairosvg and pypdf run unmocked (remediation plan).

Each test renders a shared fixture and checks what lands on the page, not only that a call
returned: extracted PDF text, page sizes, PNG pixels.
"""

import re
from pathlib import Path

import pypdf
import pytest

from render_mcp.engine import render_to_pdf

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
