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


def long_score(name: str = "satb01_c_major_44.musicxml", copies: int = 12) -> str:
    """A fixture with every part's measures repeated, long enough for several pages."""
    text = fixture(name)

    def repeat(match: re.Match) -> str:
        measures = re.findall(r"<measure\b.*?</measure>", match[2], flags=re.DOTALL)
        body = "".join(
            re.sub(r'number="(\d+)"', lambda m: f'number="{int(m[1]) + copy * len(measures)}"', m, count=1)
            for copy in range(copies)
            for m in measures
        )
        return f"{match[1]}{body}</part>"

    return re.sub(r"(<part id=\"[^\"]+\">)(.*?)</part>", repeat, text, flags=re.DOTALL)


class TestPageLayout:
    """REN-6: printable pages of one fixed size, with the title and composer."""

    @pytest.mark.parametrize("page_size, points", [(None, (595, 842)), ("A4", (595, 842)), ("Letter", (612, 792))])
    async def test_every_pdf_page_has_the_paper_size(self, tmp_path, monkeypatch, page_size, points):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        arguments = {"musicxml": long_score()}
        if page_size:
            arguments["page_size"] = page_size
        result = await call_tool_result("render_to_pdf", arguments)
        assert not result.is_error, result.content
        pages = pypdf.PdfReader(result.structured_content["pdf_path"]).pages
        assert len(pages) >= 2
        for page in pages:
            assert (round(float(page.mediabox.width)), round(float(page.mediabox.height))) == points

    def test_title_and_composer_are_printed(self, tmp_path):
        out = tmp_path / "score.pdf"
        render_to_pdf(fixture("satb01_c_major_44.musicxml"), str(out))
        text = pdf_text(out)
        assert "Fixture 01 C major" in text
        assert "Generated fixture (original)" in text

    def test_png_page_has_the_paper_size_at_the_dpi(self, tmp_path):
        out = tmp_path / "page.png"
        result = render_to_image(fixture("satb01_c_major_44.musicxml"), 1, "png", 72, str(out))
        assert (result["width_px"], result["height_px"]) == (595, 842)


def many_parts(count: int, measures: int = 4) -> str:
    """A score of ``count`` one-staff parts: one system taller than any paper at full size."""
    note = "<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>"
    attributes = (
        "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>"
        "<clef><sign>G</sign><line>2</line></clef></attributes>"
    )
    part_list = "".join(f'<score-part id="P{i}"><part-name>V{i}</part-name></score-part>' for i in range(1, count + 1))
    parts = "".join(
        f'<part id="P{i}">'
        + "".join(f'<measure number="{m}">{attributes if m == 1 else ""}{note}</measure>' for m in range(1, measures + 1))
        + "</part>"
        for i in range(1, count + 1)
    )
    return f'<score-partwise version="3.1"><part-list>{part_list}</part-list>{parts}</score-partwise>'


def ink_rows(path: Path) -> list[int]:
    with Image.open(path) as image:
        gray = image.convert("L")
        width, height = gray.size
        pixels = gray.load()
        return [y for y in range(height) if any(pixels[x, y] < 128 for x in range(0, width, 2))]


class TestTallSystem:
    """A system taller than the paper is scaled to fit, not cut off at the page edge."""

    def test_forty_staves_fit_on_one_a4_page(self, tmp_path):
        out = tmp_path / "tall.png"
        result = render_to_image(many_parts(40), 1, "png", 72, str(out))
        assert (result["width_px"], result["height_px"]) == (595, 842)
        rows = ink_rows(out)
        assert rows and max(rows) < 842 - 5  # the last staff ends above the bottom edge

    def test_every_pdf_page_keeps_the_paper_size(self, tmp_path):
        out = tmp_path / "tall.pdf"
        render_to_pdf(many_parts(40), str(out))
        for page in pypdf.PdfReader(out).pages:
            assert (round(float(page.mediabox.width)), round(float(page.mediabox.height))) == (595, 842)


class TestHighDpi:
    """REN-10: 600 dpi on a 40-staff page used to fail with a raw cairo message. The paper now
    bounds every page (A4 at 600 dpi is 4961 x 7016 px), so the highest DPI always renders."""

    def test_600_dpi_on_a_forty_staff_page_renders_the_paper_size(self, tmp_path):
        out = tmp_path / "tall.png"
        result = render_to_image(many_parts(40), 1, "png", 600, str(out))
        assert (result["width_px"], result["height_px"]) == (4961, 7016)


class TestEveryTempoUnitInPdf:
    """REN-1 and REN-13: every beat unit prints as an outline in the PDF, never as a box."""

    @pytest.mark.parametrize("unit", ["breve", "whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th"])
    def test_no_private_use_character(self, tmp_path, unit):
        score = fixture("satb05_bb_major_68_dotted_tempo.musicxml").replace(
            "<beat-unit>quarter</beat-unit>", f"<beat-unit>{unit}</beat-unit>", 1
        )
        out = tmp_path / "tempo.pdf"
        render_to_pdf(score, str(out))
        text = pdf_text(out)
        assert "= 60" in text and not PRIVATE_USE.search(text)
