"""The core's count of played bars agrees with what music21 plays, so the limit can be trusted."""

import pytest
from music21 import converter
from sheet_music_mcp_core.repeats import played_size

FORWARD = '<barline location="left"><repeat direction="forward"/></barline>'
BACK = '<barline location="right"><repeat direction="backward"/></barline>'
BACK_4 = '<barline location="right"><repeat direction="backward" times="4"/></barline>'
LEFT_BACK = '<barline location="left"><repeat direction="backward"/></barline>'
PLAIN = ("", "")


def ending(number: str, repeat: bool = True) -> tuple[str, str]:
    back = '<repeat direction="backward"/>' if repeat else ""
    return (
        f'<barline location="left"><ending number="{number}" type="start"/></barline>',
        f'<barline location="right"><ending number="{number}" type="stop"/>{back}</barline>',
    )


def score(*bars) -> str:
    body = "".join(
        f'<measure number="{number}">{left}<note><pitch><step>C</step><octave>4</octave></pitch>'
        f"<duration>4</duration></note>{right}</measure>"
        for number, (left, right) in enumerate(bars, 1)
    )
    return (
        '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>S</part-name></score-part>'
        f'</part-list><part id="P1">{body}</part></score-partwise>'
    )


@pytest.mark.parametrize(
    "bars",
    [
        [(FORWARD, BACK), PLAIN, (FORWARD, BACK_4)],
        [("", BACK)] * 5,
        [PLAIN, ("", BACK), PLAIN, ("", BACK_4)],
        [PLAIN, PLAIN, (LEFT_BACK, "")],
        [(FORWARD, ""), (FORWARD, BACK_4), ("", BACK_4)],
        [(FORWARD, "")] * 4 + [PLAIN] + [("", BACK)] * 4,
        [(FORWARD, ""), PLAIN, ending("1"), ending("2", False), PLAIN],
        [PLAIN, ending("1"), ending("2", False), PLAIN],
        [(FORWARD, ""), PLAIN, ending("1-3"), ending("4", False)],
        [(FORWARD, ""), ending("1"), ending("2-50", False)],
        [(FORWARD, ""), ending("1"), ending("2", False), (FORWARD, ""), ending("1"), ending("2", False)],
        [(FORWARD, ""), (FORWARD, BACK), ending("1"), ending("2", False)],
    ],
)
def test_counts_what_music21_plays(bars):
    xml = score(*bars)
    expanded = converter.parseData(xml, format="musicxml").expandRepeats()

    assert played_size(xml).bars == len(expanded.parts[0].getElementsByClass("Measure"))
