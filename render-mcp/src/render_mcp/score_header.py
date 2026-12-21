"""Credits for the page header, so the title and creators are printed (REN-6).

Verovio prints a score's ``<credit>`` elements as the page header. A score without credits gets
only its title, so the composer, lyricist and arranger in ``identification/creator`` were lost.
``with_header_credits`` adds one credit per title and creator to such a score: the title
centered, the lyricist on the left, the composer and arranger on the right, as choir editions
print them. A score with credits of its own keeps them unchanged.

Pure: no Verovio, no MCP. Parsing goes through the core's safe parser.
"""

from __future__ import annotations

import re
from xml.sax.saxutils import escape

from sheet_music_mcp_core.scores import parse_score

_PART_LIST = re.compile(r"<part-list\b")
# credit-type, MusicXML justify, font size in points
_CREATORS = (("lyricist", "left"), ("composer", "right"), ("arranger", "right"))
_TITLE_SIZE = 20
_CREATOR_SIZE = 11


def with_header_credits(text: str) -> str:
    """``text`` with header credits for its title and creators, if it has no credits."""
    root = parse_score(text)
    if root.find("credit") is not None:
        return text
    credits = []
    title = _text(root.find("movement-title")) or _text(root.find("work/work-title"))
    if title:
        credits.append(_credit("title", title, "center", _TITLE_SIZE))
    for kind, justify in _CREATORS:
        for creator in root.iterfind(f"identification/creator[@type='{kind}']"):
            if _text(creator):
                credits.append(_credit(kind, _text(creator), justify, _CREATOR_SIZE))
    match = _PART_LIST.search(text)
    if not credits or match is None:
        return text
    return text[: match.start()] + "".join(credits) + text[match.start() :]


def _credit(kind: str, words: str, justify: str, size: int) -> str:
    return (
        f'<credit page="1"><credit-type>{kind}</credit-type>'
        f'<credit-words justify="{justify}" valign="top" font-size="{size}">{escape(words)}</credit-words>'
        "</credit>"
    )


def _text(element) -> str:
    return (element.text or "").strip() if element is not None else ""
