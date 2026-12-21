"""SMuFL text glyphs drawn as outlines in cairo output (REN-1).

cairosvg cannot use Verovio's embedded ``data:`` text font, so the tempo-mark note became a
missing-glyph box in every PDF and PNG. ``smufl_outlines`` replaces each glyph run with the glyph
paths Verovio ships; ``cairo_output`` draws them at the text cursor, so the text around them flows
as before. These tests run real cairo in memory and write no files.
"""

import io

import pytest
from PIL import Image

from render_mcp import cairo_output, smufl_outlines
from render_mcp.smufl_outlines import PEN_ADVANCE, GlyphTable

QUARTER = "\ueca5"  # metNoteQuarterUp: 302 units wide in Leipzig (1000 per em)
DOT = "\uecb7"  # metAugmentationDot: 97 units


def tempo_svg(glyphs: str, after: str = "X") -> str:
    """A 400 x 100 page with ``AB``, a Leipzig glyph run and ``after`` in one text element."""
    run = f'<tspan font-family="Leipzig" font-size="60px">{glyphs}</tspan>' if glyphs else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="400px" height="100px">'
        '<text x="10" y="70" font-size="0px">'
        f'<tspan font-size="40px">AB</tspan>{run}<tspan font-size="40px">{after}</tspan>'
        "</text></svg>"
    )


class TestGlyphTable:
    def test_reads_verovio_leipzig_metrics(self):
        table = GlyphTable.verovio()
        assert table.units_per_em == 1000
        assert table.glyph(QUARTER).advance == 302
        assert table.glyph(DOT).advance == 97
        assert table.glyph(" ").advance == 100
        assert table.glyph(QUARTER).path.startswith("M")

    def test_unknown_character_is_none(self):
        assert GlyphTable.verovio().glyph("\uf8ff") is None


class TestOutlineSvg:
    def test_no_private_use_character_or_text_font_is_left(self):
        svg = smufl_outlines.outline_text_glyphs(tempo_svg(QUARTER + " " + DOT))
        assert QUARTER not in svg and DOT not in svg
        assert 'font-family="Leipzig"' not in svg

    def test_the_run_advances_the_pen_by_its_glyph_widths(self):
        svg = smufl_outlines.outline_text_glyphs(tempo_svg(QUARTER + " " + DOT))
        # (302 + 100 + 97) units at 60 px per 1000 units
        assert f'{PEN_ADVANCE}="29.94"' in svg
        assert svg.count("<path ") == 2  # the space has no outline

    def test_svg_without_text_glyphs_is_unchanged(self):
        svg = tempo_svg("")
        assert smufl_outlines.outline_text_glyphs(svg) == svg

    def test_unknown_glyph_is_reported_not_dropped(self):
        with pytest.raises(smufl_outlines.MissingGlyphError, match="F8FF"):
            smufl_outlines.outline_text_glyphs(tempo_svg("\uf8ff"))


def _ink_columns(png: bytes) -> list[int]:
    with Image.open(io.BytesIO(png)) as image:
        rgba = image.convert("RGBA")
        width, height = rgba.size
        pixels = rgba.load()
        return [
            x for x in range(width)
            if any(pixels[x, y][3] > 128 and sum(pixels[x, y][:3]) < 300 for y in range(height))
        ]


class TestCairoOutput:
    """Real cairo: the glyph is inked between ``AB`` and ``X``, and ``X`` moves right by its width."""

    def test_png_draws_the_glyph_where_the_text_cursor_is(self):
        ab_only = _ink_columns(cairo_output.svg_to_png(tempo_svg("", after="")))
        without = _ink_columns(cairo_output.svg_to_png(tempo_svg("")))
        with_glyph = _ink_columns(cairo_output.svg_to_png(tempo_svg(QUARTER)))
        ab_end = max(ab_only)
        glyph_columns = [x for x in with_glyph if ab_end < x < ab_end + 18]
        assert glyph_columns, "no ink for the note between AB and X"
        # X follows the note: shifted right by the advance, 302 * 60 / 1000 = 18.12 px.
        assert max(with_glyph) - max(without) == pytest.approx(18, abs=1)

    def test_pdf_has_the_glyph_as_drawing_not_text(self):
        import pypdf

        pdf = cairo_output.svg_to_pdf(tempo_svg(QUARTER))
        text = pypdf.PdfReader(io.BytesIO(pdf)).pages[0].extract_text()
        assert "AB" in text and "X" in text
        assert QUARTER not in text


class TestPngBackground:
    """REN-5: PNG pages are opaque white unless a transparent background is asked for."""

    def _corner(self, png: bytes):
        with Image.open(io.BytesIO(png)) as image:
            return image.convert("RGBA").getpixel((0, 0))

    def test_default_background_is_opaque_white(self):
        assert self._corner(cairo_output.svg_to_png(tempo_svg(""))) == (255, 255, 255, 255)

    def test_transparent_background_on_request(self):
        png = cairo_output.svg_to_png(tempo_svg(""), background=cairo_output.TRANSPARENT)
        assert self._corner(png)[3] == 0
