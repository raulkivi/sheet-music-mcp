"""Put a Verovio page on a sheet of paper of fixed size (REN-6).

Verovio breaks pages at the paper height but trims each page to its content, and a single
system taller than the paper (a score with dozens of staves) runs past the page bottom, where a
fixed page size would cut it off. ``fit_to_paper`` places the page at the top of a sheet of the
paper's size, shrunk to fit when it is taller or wider, so every page has the paper size and
nothing is clipped. Pure string work: no Verovio, no cairo, no MCP.
"""

from __future__ import annotations

import re

_ROOT = re.compile(r"<svg\b[^>]*>")
_SIZE = re.compile(r'\b(width|height)="([0-9.]+)(?:px)?"')
_DECLARATION = re.compile(r"^\s*<\?xml[^>]*\?>\s*")


def fit_to_paper(svg: str, paper_width: float, paper_height: float) -> str:
    """``svg`` on a ``paper_width`` x ``paper_height`` sheet (same units), shrunk if it is larger.

    The page keeps its top edge and is centered across; an SVG without a pixel size is returned
    unchanged.
    """
    root = _ROOT.search(svg)
    sizes = dict(_SIZE.findall(root[0])) if root else {}
    if "width" not in sizes or "height" not in sizes:
        return svg
    width, height = float(sizes["width"]), float(sizes["height"])
    scale = min(1.0, paper_width / width, paper_height / height)
    left = (paper_width - width * scale) / 2
    page = _DECLARATION.sub("", svg, count=1)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
        f'width="{_num(paper_width)}px" height="{_num(paper_height)}px" '
        f'viewBox="0 0 {_num(paper_width)} {_num(paper_height)}">'
        f'<g transform="translate({_num(left)},0) scale({_num(scale)})">{page}</g></svg>'
    )


def _num(value: float) -> str:
    return f"{value:.4f}".rstrip("0").rstrip(".") or "0"
