"""SMuFL text-font glyphs as outlines, for output drawn by cairo (PDF and PNG).

Verovio draws tempo-mark notes with its Leipzig text font, embedded as a ``data:`` woff2 that
cairosvg cannot load, so cairo printed a missing-glyph box (REN-1). Mapping the glyphs to Unicode
symbols is not enough there: cairo uses only the first font a family resolves to, and common
system fonts lack the musical symbols. So each glyph run becomes the glyph paths Verovio ships
(``verovio/data/Leipzig/<code>.xml``), grouped in a ``<g>`` that carries the run's width in
``PEN_ADVANCE``. ``cairo_output`` draws that group at the text cursor and moves the cursor on, so
the words around the note keep their places. Pure: no cairo, no Verovio import, no MCP.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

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
    """Outlines and advances of one SMuFL font, read lazily from Verovio's data folder."""

    def __init__(self, font_dir: Path, family: str = TEXT_FONT):
        self._glyph_dir = font_dir / family
        root = ET.parse(font_dir / f"{family}.xml").getroot()
        self.units_per_em = float(root.get("units-per-em", "1000"))
        self._advances = {
            g.get("c"): float(g.get("h-a-x", "0")) for g in root.iter("g") if g.get("c")
        }
        self._paths: dict[str, str] = {}

    @classmethod
    @lru_cache(maxsize=1)
    def verovio(cls) -> GlyphTable:
        """The Leipzig table of the installed Verovio wheel."""
        from importlib.resources import files

        return cls(Path(str(files("verovio") / "data")))

    def glyph(self, char: str) -> Glyph | None:
        code = f"{ord(char):04X}"
        advance = self._advances.get(code)
        if advance is None:
            return None
        return Glyph(self._path(code), advance)

    def _path(self, code: str) -> str:
        if code not in self._paths:
            file = self._glyph_dir / f"{code}.xml"
            root = ET.parse(file).getroot() if file.is_file() else ET.Element("g")
            self._paths[code] = " ".join(p.get("d", "") for p in root.iter("path")).strip()
        return self._paths[code]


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
