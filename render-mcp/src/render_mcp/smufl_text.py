"""SMuFL text-font glyphs to Unicode musical symbols, for hosts that block ``data:`` fonts.

Verovio draws tempo-mark notes with a text font it embeds as a ``data:`` woff2. The MCP Apps
default CSP (``default-src 'none'``) blocks that font, so the glyphs vanish. This module drops
the font and rewrites the glyphs to symbols any system font has. Pure: no Verovio, no MCP.

The table is ``smufl-text-map.json``, a copy of the kit's ``score/smufl-text-map.json``
(a test keeps them identical, since this server deploys without the ``ui/`` tree).
"""

import json
import re
from functools import lru_cache
from pathlib import Path

_TABLE = Path(__file__).with_name("smufl-text-map.json")
_FONT_FACE = re.compile(r"@font-face\s*\{[^}]*\}\s*")
# The glyph run Verovio emits: a tspan that sets the text font family.
_TEXT_RUN = re.compile(r'(<tspan\b[^>]*?\bfont-family=")Leipzig(")([^>]*>)([^<]*)')


@lru_cache(maxsize=1)
def _table() -> tuple[str, dict[str, str]]:
    data = json.loads(_TABLE.read_text(encoding="utf-8"))
    glyphs = {
        chr(int(g["from"], 16)): "".join(chr(int(cp, 16)) for cp in g["to"].split())
        for g in data["glyphs"]
    }
    return data["fontFamily"], glyphs


def to_system_text(svg: str) -> str:
    """``svg`` without the embedded text font, its glyphs as Unicode in the system font."""
    family, glyphs = _table()

    def rewrite(match: re.Match) -> str:
        head, quote, rest, text = match.groups()
        return f"{head}{family}{quote}{rest}{''.join(glyphs.get(c, c) for c in text)}"

    return _TEXT_RUN.sub(rewrite, _FONT_FACE.sub("", svg))
