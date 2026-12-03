"""``smufl_text``: SMuFL text-font glyphs to Unicode musical symbols (pure, no Verovio)."""

import json
from pathlib import Path

import pytest

from render_mcp import smufl_text

KIT_TABLE = (
    Path(__file__).parents[2] / "ui" / "packages" / "kit" / "src" / "score" / "smufl-text-map.json"
)
PACKAGED_TABLE = Path(smufl_text.__file__).with_name("smufl-text-map.json")


def _svg(glyph: str, family: str = "Leipzig") -> str:
    return (
        '<svg><defs/><style type="text/css">@font-face {\n    font-family: \'Leipzig\';\n'
        "    src: url(data:application/font-woff2;base64,AAAA) format('woff2');\n}</style>"
        f'<text><tspan font-family="{family}" font-size="720px">{glyph}</tspan></text></svg>'
    )


def test_packaged_table_is_the_kit_table():
    # render-mcp deploys alone, so it ships a copy of the table the kit reads.
    assert PACKAGED_TABLE.read_bytes() == KIT_TABLE.read_bytes()


def test_table_has_the_planned_note_values():
    glyphs = {g["from"]: g["to"] for g in json.loads(KIT_TABLE.read_text())["glyphs"]}

    assert glyphs["E1D5"] == "2669"
    assert glyphs["E1D7"] == "266A"
    assert glyphs["E1D3"] == "1D15E"
    assert glyphs["E1D2"] == "1D15D"
    assert glyphs["E1E7"] == "002E"


@pytest.mark.parametrize(
    ("glyph", "symbol"),
    [
        ("", "♩"),
        ("", "♪"),
        ("", "\U0001d15e"),
        ("", "\U0001d15d"),
        ("", "."),
        ("", "♩"),  # Verovio's text font puts the metronome notes at U+ECxx
        ("", "♪"),
        ("", "."),
    ],
)
def test_maps_each_glyph_and_switches_the_font(glyph, symbol):
    out = smufl_text.to_system_text(_svg(glyph))

    assert f'<tspan font-family="system-ui, serif" font-size="720px">{symbol}</tspan>' in out


def test_strips_the_font_face_rule_only():
    out = smufl_text.to_system_text(_svg(""))

    assert "@font-face" not in out and "data:" not in out
    assert out.startswith("<svg><defs/><style") and "</style>" in out


def test_leaves_other_fonts_and_unrelated_text_alone():
    svg = '<svg><text font-family="Times, serif"> 90</text></svg>'

    assert smufl_text.to_system_text(svg) == svg


def test_svg_without_a_font_is_unchanged():
    assert smufl_text.to_system_text("<svg/>") == "<svg/>"
