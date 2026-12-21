"""Splitting an ABC tune at its bar lines (apply_abc_edit maps ABC bars to score measures)."""

import pytest
from sheet_music_mcp_core.errors import ProcessingError

from musicxml_abc_mcp.abc_bars import split_bars

HEADER = "X:1\nT:Kyrie\nM:4/4\nL:1/8\nQ:1/4=72\nK:G\n"


def _bodies(abc: str) -> list[str]:
    return [tune.rsplit("\n", 1)[1].strip() for tune in split_bars(abc)]


def _headers(abc: str) -> list[str]:
    return [tune.rsplit("\n", 1)[0] for tune in split_bars(abc)]


class TestBars:
    def test_one_tune_per_bar(self):
        assert _bodies(HEADER + "G2 A2 B2 c2 | d8 |]") == ["G2 A2 B2 c2", "d8"]

    def test_bars_over_several_lines(self):
        assert _bodies(HEADER + "G8 |\nA8 |\nB8 |]") == ["G8", "A8", "B8"]

    def test_no_closing_bar_line(self):
        assert _bodies(HEADER + "G8 | A8") == ["G8", "A8"]

    @pytest.mark.parametrize("body", ["|: G8 :|", "G8 || A8 |]", "[| G8 | A8 :: B8 |]", "G8 |1 A8 :|2 B8 |]"])
    def test_bar_line_kinds(self, body):
        assert _bodies(HEADER + body) == {
            "|: G8 :|": ["G8"],
            "G8 || A8 |]": ["G8", "A8"],
            "[| G8 | A8 :: B8 |]": ["G8", "A8", "B8"],
            "G8 |1 A8 :|2 B8 |]": ["G8", "A8", "B8"],
        }[body]

    def test_volta_bracket_is_not_content(self):
        assert _bodies(HEADER + "G8 | [1 A8 :| [2 B8 |]") == ["G8", "A8", "B8"]

    def test_chords_quotes_and_decorations_are_not_bar_lines(self):
        abc = HEADER + '"G|D"[GBd]2 !fermata!A6 | [K:D] d8 |]'

        assert _bodies(abc) == ['"G|D"[GBd]2 !fermata!A6', "[K:D] d8"]

    def test_comments_are_dropped(self):
        assert _bodies(HEADER + "G8 | % bar two | not music\nA8 |]") == ["G8", "A8"]

    def test_lyrics_lines_are_ignored(self):
        assert _bodies(HEADER + "G4 A4 | B8 |]\nw: Ky-ri e") == ["G4 A4", "B8"]


class TestHeaders:
    def test_header_kept_without_tempo_and_with_a_free_meter(self):
        [header] = _headers(HEADER + "G8 |]")
        lines = header.splitlines()

        assert lines[0] == "X:1"
        assert "L:1/8" in lines and "K:G" == lines[-1]
        assert not any(line.startswith(("Q:", "M:4/4")) for line in lines)
        assert any(line.startswith("M:") for line in lines)

    def test_key_and_length_changes_carry_to_later_bars(self):
        headers = _headers(HEADER + "G8 |\nK:D\nL:1/4\nA2 B2 | [K:F] c4 | d4 |]")

        assert headers[0].endswith("K:G")
        assert headers[1].endswith("K:D") and "L:1/4" in headers[1]
        assert headers[3].endswith("K:F")


class TestErrors:
    def _error(self, abc: str) -> ProcessingError:
        with pytest.raises(ProcessingError) as caught:
            split_bars(abc)
        return caught.value

    def test_empty(self):
        assert self._error("  ").error_code == "INVALID_INPUT"

    def test_missing_key_line(self):
        error = self._error("X:1\nL:1/8\nG8|]")

        assert error.error_code == "INVALID_INPUT"
        assert "K:" in error.hint

    def test_several_tunes(self):
        assert self._error(HEADER + "G8|]\n\nX:2\nK:C\nC8|]").error_code == "INVALID_INPUT"

    def test_several_voices(self):
        assert self._error(HEADER + "V:1\nG8|]\nV:2\nC8|]").error_code == "INVALID_INPUT"

    def test_no_bars(self):
        assert self._error(HEADER + "|]").error_code == "INVALID_INPUT"


def test_inline_meter_and_tempo_fields_are_dropped():
    # musicxml_to_abc writes mid-score changes as inline fields (ABC-10); the edited bar keeps the
    # score's own meter and tempo, and music21 must not re-bar the bar tune by them.
    bars = split_bars("X:1\nM:4/4\nL:1/8\nK:C\nC8 | [M:3/4] [Q:1/4=60] [K:D] D6 | E6 |]")
    assert bars[1] == "X:1\nM:64/4\nL:1/8\nK:C\n[K:D] D6"
    assert bars[2].splitlines()[3] == "K:D"


def test_tuplet_ratio_colons_are_not_bar_lines():
    # ABC-13: (p:q:r is one tuplet specifier.
    bars = split_bars("X:1\nM:4/4\nL:1/8\nK:C\n(3:2:3CDE F2 G4 | C8 |")
    assert len(bars) == 2
    assert bars[0].endswith("\n(3:2:3CDE F2 G4")


def test_short_tuplet_specifiers_are_kept():
    bars = split_bars("X:1\nM:4/4\nL:1/8\nK:C\n(3::2CDE (3:2CDE F2 | C8 |")
    assert len(bars) == 2
    assert "(3::2CDE (3:2CDE" in bars[0]


@pytest.mark.parametrize(
    ("meter", "unit"), [("2/4", "1/16"), ("3/8", "1/16"), ("4/4", "1/8"), ("6/8", "1/8"), ("C", "1/8"), ("none", "1/8"), ("2+3/8", "1/16")]
)
def test_default_unit_length_follows_the_tunes_meter(meter, unit):
    # ABC 2.1 section 3.1.7: without L:, a meter below 3/4 means L:1/16. The bar tune is written
    # with a free meter, so the unit length the tune's own M: implies is written out.
    bars = split_bars(f"X:1\nM:{meter}\nK:C\nC4 | D4 |]")
    assert all(f"\nL:{unit}\n" in bar for bar in bars)


def test_an_explicit_unit_length_wins_over_the_meter():
    assert "\nL:1/4\n" in split_bars("X:1\nM:2/4\nL:1/4\nK:C\nC2 |]")[0]


def test_an_edit_without_unit_length_reads_the_meters_default():
    from musicxml_abc_mcp.abc_edit import apply_abc_edit

    note = "<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>"
    score = (
        '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1">'
        "<part-name>S</part-name></score-part></part-list><part id=\"P1\">"
        '<measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats>'
        f"<beat-type>4</beat-type></time></attributes>{note}</measure></part></score-partwise>"
    )
    result = apply_abc_edit(score, "P1", [1, 1], "X:1\nM:2/4\nK:C\nC4 D4 |]")
    assert result["warnings"] == []
    assert result["musicxml"].count("<type>quarter</type>") == 2


@pytest.mark.parametrize("change", ["[K:clef=bass] ", "\nK:clef=bass\n"])
def test_a_clef_only_key_field_keeps_the_key(change):
    # musicxml_to_abc writes a clef change as [K:clef=bass] (review: clefs and transposition).
    bars = split_bars(f"X:1\nM:4/4\nL:1/8\nK:D clef=treble\nf8 |{change}F,8 | G,8 |]")
    assert bars[2].splitlines()[3] == "K:D"


def test_an_edit_after_a_clef_change_keeps_the_key():
    from musicxml_abc_mcp.abc_edit import apply_abc_edit
    from musicxml_abc_mcp.engine import musicxml_to_abc

    def bar(number, octave, attributes=""):
        return (
            f'<measure number="{number}">{attributes}<note><pitch><step>F</step><alter>1</alter>'
            f"<octave>{octave}</octave></pitch><duration>4</duration><type>whole</type></note></measure>"
        )

    first = (
        "<attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats>"
        "<beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>"
    )
    bass = "<attributes><clef><sign>F</sign><line>4</line></clef></attributes>"
    score = (
        '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1">'
        f'<part-name>S</part-name></score-part></part-list><part id="P1">{bar(1, 5, first)}'
        f"{bar(2, 3, bass)}{bar(3, 3)}</part></score-partwise>"
    )
    abc = musicxml_to_abc(score)["abc"]
    assert "[K:clef=bass]" in abc
    result = apply_abc_edit(score, "P1", [1, 3], abc)
    assert result["warnings"] == []
    assert result["musicxml"].count("<alter>1</alter>") == 3
