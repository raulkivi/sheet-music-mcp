"""Verovio SVG pages to PDF and PNG bytes with cairosvg.

Every page first goes through ``smufl_outlines.outline_text_glyphs``, so text-font glyphs (the
tempo-mark note) are drawn as paths instead of missing-glyph boxes (REN-1). cairosvg lays text out
itself and keeps the pen in ``Surface.cursor_position``; the surfaces here draw a group marked with
``PEN_ADVANCE`` at that pen and move it on by the group's width, so the text after the note
follows it. No MCP imports.
"""

from __future__ import annotations

import cairosvg.surface

from .smufl_outlines import PEN_ADVANCE, outline_text_glyphs

WHITE = "white"
TRANSPARENT = "transparent"


class _PenAnchored:
    """Draws a ``PEN_ADVANCE`` group at the text cursor and advances the cursor by its width.

    cairosvg copies attributes to child nodes, so the group's paths carry the marker too; only
    the outermost marked node moves the pen.
    """

    _in_pen_group = False

    def draw(self, node):
        advance = node.get(PEN_ADVANCE)
        if advance is None or self._in_pen_group:
            return super().draw(node)
        x, y = self.cursor_position
        self.context.save()
        self.context.translate(x, y)
        self._in_pen_group = True
        try:
            super().draw(node)
        finally:
            self._in_pen_group = False
            self.context.restore()
        self.cursor_position = [x + float(advance), y]


class _PdfSurface(_PenAnchored, cairosvg.surface.PDFSurface):
    pass


class _PngSurface(_PenAnchored, cairosvg.surface.PNGSurface):
    pass


def svg_to_pdf(svg: str, units_per_inch: float = 96) -> bytes:
    """One PDF page from one SVG page whose pixel sizes count ``units_per_inch`` to the inch."""
    return _PdfSurface.convert(bytestring=outline_text_glyphs(svg).encode("utf-8"), dpi=units_per_inch)


def svg_to_png(svg: str, scale: float = 1.0, background: str = WHITE) -> bytes:
    """A PNG of one SVG page, ``scale`` times its pixel size, on ``background`` (REN-5).

    Verovio draws no page background, so without one the page is transparent and shows as black
    in viewers that render transparency on black.
    """
    return _PngSurface.convert(
        bytestring=outline_text_glyphs(svg).encode("utf-8"),
        scale=scale,
        background_color=None if background == TRANSPARENT else background,
    )
