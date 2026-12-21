"""prepare_abc: overlays (&), invisible rests (x) and chord ties handled before music21 reads ABC."""

from musicxml_abc_mcp.abc_prepare import default_unit_length, prepare_abc

HEAD = "X:1\nM:4/4\nL:1/8\nK:G\n"


def test_text_without_overlays_or_spacers_is_unchanged():
    text = HEAD + "GABc d4 | e8 |]\n"
    prepared = prepare_abc(text)
    assert prepared.abc == text
    assert prepared.overlays == [] and prepared.marks == {}


def test_overlay_is_cut_out_and_keeps_its_bar_and_key():
    prepared = prepare_abc(HEAD + 'G4 "Am"A4 & B,8 | c8 & E4 F4 |]\n')
    assert prepared.abc == HEAD + 'G4 "Am"A4 | c8 |]\n'
    assert [(o.tune, o.bar, o.voice) for o in prepared.overlays] == [(0, 0, 2), (0, 1, 2)]
    assert prepared.overlays[1].abc == "X:1\nM:64/4\nL:1/8\nK:G\nE4 F4\n"


def test_second_overlay_is_voice_three():
    prepared = prepare_abc(HEAD + "c8 & E8 & C8 |]\n")
    assert [o.voice for o in prepared.overlays] == [2, 3]


def test_bars_count_per_tune_and_skip_leading_repeat_signs():
    text = HEAD + "|: c8 | d8 :|\n\nX:2\nM:4/4\nL:1/8\nK:C\nC8 | D8 & B,8 |]\n"
    prepared = prepare_abc(text)
    assert [(o.tune, o.bar) for o in prepared.overlays] == [(1, 1)]


def test_ampersand_in_annotations_comments_and_fields_is_not_an_overlay():
    text = 'X:1\nT:Salt & Light\nM:4/4\nL:1/8\nK:C\n"A&B"c8 | d8 |] % a & b\n'
    prepared = prepare_abc(text)
    assert prepared.overlays == []
    assert prepared.abc == text


def test_invisible_rests_become_rests_and_are_recorded():
    prepared = prepare_abc(HEAD + "x2 c6 | z2 x2 c4 & x4 C4 |]\n")
    assert prepared.abc == HEAD + "z2 c6 | z2 z2 c4 |]\n"
    assert prepared.marks[0].spacers == [0, 2]
    assert prepared.overlays[0].marks.spacers == [0]


def test_chord_ties_are_recorded_by_chord_position():
    prepared = prepare_abc(HEAD + "[CE]4 [CE]4- | [CE]2 [C-E]2 [CE]4 |]\n")
    assert prepared.abc == HEAD + "[CE]4 [CE]4- | [CE]2 [C-E]2 [CE]4 |]\n"
    assert prepared.marks[0].chord_ties == {1: (0, 1), 3: (0,)}


def test_tuplet_ratio_is_not_a_bar_line():
    prepared = prepare_abc(HEAD + "(3:2:3CDE F2 G4 & C8 | c8 |]\n")
    assert [(o.bar, o.voice) for o in prepared.overlays] == [(0, 2)]


def test_default_unit_length_follows_the_meter():
    assert default_unit_length("2/4") == "1/16"
    assert default_unit_length("3/4") == "1/8"
    assert default_unit_length("C") == "1/8"
    assert default_unit_length(None) == "1/8"


def test_overlay_without_unit_length_uses_the_meter_default():
    prepared = prepare_abc("X:1\nM:2/4\nK:C\nc8 & C8 | c8 |]\n")
    assert "L:1/16" in prepared.overlays[0].abc
