"""Render only some parts of a score (``parts`` of render_to_pdf / render_to_image).

The Score Viewer filters parts in the page; text-only clients ask the server. Requests are part
IDs, names or voices, resolved with the core's shared resolver (docs/conventions.md, Part
Selection); every other part is removed from the part list and the music. Pure: no Verovio, no
MCP; parsing goes through the core's safe parser.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from typing import Sequence

from sheet_music_mcp_core.parts import PartInfo, resolve_parts
from sheet_music_mcp_core.scores import parse_score

_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'


def keep_parts(text: str, requested: Sequence[str] | None) -> str:
    """``text`` with only the parts ``requested`` resolves to; all of it when None.

    Raises:
        PartSelectionError: INVALID_PARAMETER, with the choices, for a request matching no part.
    """
    if requested is None:
        return text
    root = parse_score(text)
    part_list = root.find("part-list")
    listed = part_list.findall("score-part") if part_list is not None else []
    infos = [
        PartInfo(p.get("id", ""), p.findtext("part-name") or "", p.findtext("part-abbreviation") or "")
        for p in listed
    ]
    wanted = set(resolve_parts(list(requested), infos))
    for score_part in listed:
        if score_part.get("id") not in wanted:
            part_list.remove(score_part)
    for part in root.findall("part"):
        if part.get("id") not in wanted:
            root.remove(part)
    return _DECLARATION + ET.tostring(root, encoding="unicode")
