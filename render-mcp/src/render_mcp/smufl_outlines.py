"""SMuFL text-font glyphs as outlines, for output drawn by cairo (PDF and PNG).

Verovio draws tempo-mark notes with its Leipzig text font, embedded as a ``data:`` woff2 that
cairosvg cannot load, so cairo printed a missing-glyph box (REN-1). Mapping the glyphs to Unicode
symbols is not enough there: cairo uses only the first font a family resolves to, and common
system fonts lack the musical symbols. So each glyph run becomes the glyph paths Verovio ships
(``verovio/data/fonts/Leipzig.woff2``), grouped in a ``<g>`` that carries the run's width in
``PEN_ADVANCE``. ``cairo_output`` draws that group at the text cursor and moves the cursor on, so
the words around the note keep their places. Pure: no cairo, no Verovio import, no MCP.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from sheet_music_mcp_core.errors import ProcessingError

TEXT_FONT = "Leipzig"
# Width of the glyph run in user units, read by cairo_output to move the text cursor.
PEN_ADVANCE = "data-render-pen-advance"

# A glyph run as Verovio writes it: a tspan that sets the text font family and holds only glyphs.
_TEXT_RUN = re.compile(
    r'<tspan\b(?P<before>[^>]*?)\sfont-family="' + TEXT_FONT + r'"(?P<after>[^>]*)>(?P<text>[^<]*)</tspan>'
)
_FONT_SIZE = re.compile(r'\bfont-size="(?P<size>[0-9.]+)(?:px)?"')


class MissingGlyphError(ProcessingError):
    """The SVG uses a text-font glyph the table has no outline for."""

    def __init__(self, code: str):
        super().__init__(
            f"The rendered score uses the music text glyph U+{code}, which has no outline.",
            "PROCESSING_FAILED",
        )


@dataclass(frozen=True)
class Glyph:
    path: str  # SVG path data in font units, y up
    advance: float  # font units


class GlyphTable:
    """Outlines and advances of one SMuFL font, read lazily from its font file."""

    def __init__(self, font_file: Path):
        font = TTFont(font_file, lazy=True)
        self.units_per_em = float(font["head"].unitsPerEm)
        self._names = font.getBestCmap()
        self._glyphs = font.getGlyphSet()
        self._cache: dict[str, Glyph] = {}

    @classmethod
    @lru_cache(maxsize=1)
    def verovio(cls) -> GlyphTable:
        """The Leipzig table of the installed Verovio wheel."""
        from importlib.resources import files

        return cls(Path(str(files("verovio") / "data" / "fonts" / f"{TEXT_FONT}.woff2")))

    def glyph(self, char: str) -> Glyph | None:
        name = self._names.get(ord(char))
        if name is None:
            return None
        if name not in self._cache:
            pen = SVGPathPen(self._glyphs, ntos=_num)
            outline = self._glyphs[name]
            outline.draw(pen)
            self._cache[name] = Glyph(pen.getCommands(), float(outline.width))
        return self._cache[name]


def outline_text_glyphs(svg: str, table: GlyphTable | None = None) -> str:
    """``svg`` with every text-font glyph run replaced by its outlines (see module doc).

    Raises:
        MissingGlyphError: a run holds a character the table does not know, so it would vanish.
    """
    if f'font-family="{TEXT_FONT}"' not in svg:
        return svg
    table = table or GlyphTable.verovio()

    def outline(match: re.Match) -> str:
        attributes = match["before"] + match["after"]
        size = _FONT_SIZE.search(attributes)
        if size is None:
            return match[0]
        scale = float(size["size"]) / table.units_per_em
        pen, paths = 0.0, []
        for char in match["text"]:
            glyph = table.glyph(char)
            if glyph is None:
                raise MissingGlyphError(f"{ord(char):04X}")
            if glyph.path:
                paths.append(
                    f'<path transform="translate({_num(pen)},0) scale({_num(scale)},{_num(-scale)})" '
                    f'd="{glyph.path}" />'
                )
            pen += glyph.advance * scale
        return f'<tspan{attributes}><g {PEN_ADVANCE}="{_num(pen)}">{"".join(paths)}</g></tspan>'

    return _TEXT_RUN.sub(outline, svg)


def _num(value: float) -> str:
    return f"{value:.4f}".rstrip("0").rstrip(".") or "0"
