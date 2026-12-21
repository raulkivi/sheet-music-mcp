"""A score whose repeats play for ever is refused before music21 copies its bars."""

import pytest

from synth_mcp.engine import ProcessingError, extract_midi

SCORE = """<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>S</part-name></score-part>
</part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions>
<time><beats>4</beats><beat-type>4</beat-type></time></attributes>
<barline location="left"><repeat direction="forward"/></barline>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
<barline location="right"><repeat direction="backward" times="1000000"/></barline></measure></part></score-partwise>"""


def test_an_endless_repeat_is_refused():
    with pytest.raises(ProcessingError) as error:
        extract_midi(SCORE, None, 1.0)

    assert error.value.error_code == "INVALID_INPUT"
    assert "repeats" in str(error.value)


def test_a_range_plays_its_bars_once_and_is_not_refused():
    assert extract_midi(SCORE, None, 1.0, measures=[1, 1]).startswith(b"MThd")
