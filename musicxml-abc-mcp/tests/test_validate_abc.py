"""validate_abc checks what music21 lets through (ABC-14)."""

import pytest

from musicxml_abc_mcp.engine import abc_to_musicxml, musicxml_to_abc, validate_abc

HEAD = "X:1\nT:t\nM:4/4\nL:1/8\nK:C\n"


def test_overfull_bar_is_a_warning_with_its_line():
    result = validate_abc(HEAD + "C8 |\nD10 | E8 |]")
    assert result["valid"] is True
    assert any(w.startswith("Line 7: bar 2 lasts 5 quarter notes") for w in result["warnings"])


def test_full_and_short_bars_are_fine():
    result = validate_abc(HEAD + "C2 | D8 | (3EFG A2 B2 c2 | d>e f/g/a/b/ c'4 | [CEG]8 | E6 |]")
    assert result == {"valid": True, "errors": [], "warnings": []}


def test_unknown_key_is_invalid():
    result = validate_abc("X:1\nT:t\nM:4/4\nL:1/8\nK:Zz\nC8 |]")
    assert result["valid"] is False
    assert result["errors"] == ["Line 5: unknown key 'Zz' in K:."]


@pytest.mark.parametrize("key", ["C", "Am", "F#m", "Bb", "Ddor", "E mix", "Aaeolian", "none", "C clef=bass", "Bbmin"])
def test_known_keys_are_valid(key):
    assert validate_abc(f"X:1\nT:t\nM:4/4\nL:1/8\nK:{key}\nC8 |]")["valid"] is True


def test_unknown_note_letter_is_invalid_with_its_line():
    result = validate_abc(HEAD + "C2 D2 E2 F2 |\nG2 J2 A4 |]")
    assert result["valid"] is False
    assert "Line 7: 'J' is not a note letter." in result["errors"]


def test_decorations_annotations_and_fields_are_not_notes():
    result = validate_abc(HEAD + '"Am"C2 !fermata!D2 TE2 ~F2 | [K:G] uG2 vA2 HB4 |]')
    assert result["errors"] == []


def test_tune_without_unit_length_or_meter_is_valid():
    abc = "X:1\nT:t\nK:C\nCDEF GABc |]"
    assert validate_abc(abc)["valid"] is True
    assert "<note>" in abc_to_musicxml(abc)["musicxml"]


def test_tune_without_unit_length_uses_the_meter_default():
    # 2/4 makes the unit a sixteenth: eight sixteenths fill the bar.
    assert validate_abc("X:1\nT:t\nM:2/4\nK:C\nCDEF GABc | c8 |]")["warnings"] == []


def test_exported_abc_validates_without_warnings():
    from .test_abc_fidelity import CORPUS

    for path in sorted(CORPUS.glob("*.musicxml")):
        abc = musicxml_to_abc(path.read_text(encoding="utf-8"))["abc"]
        assert validate_abc(abc) == {"valid": True, "errors": [], "warnings": []}, path.name
