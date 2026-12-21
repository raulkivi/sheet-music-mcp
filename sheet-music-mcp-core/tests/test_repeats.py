"""The played length of a score is known, and bounded, before anything expands its repeats."""

import pytest

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.repeats import MAX_PLAYED_BARS, MAX_PLAYED_NOTES, check_played_length, played_size

NOTE = "<note><rest/><duration>4</duration></note>"
FORWARD = '<barline location="left"><repeat direction="forward"/></barline>'


def backward(times=None) -> str:
    attribute = f' times="{times}"' if times is not None else ""
    return f'<barline location="right"><repeat direction="backward"{attribute}/></barline>'


def ending(number: str, repeat: bool = True) -> tuple[str, str]:
    """The left and right barline of a one-bar ending."""
    back = '<repeat direction="backward"/>' if repeat else ""
    return (
        f'<barline location="left"><ending number="{number}" type="start"/></barline>',
        f'<barline location="right"><ending number="{number}" type="stop"/>{back}</barline>',
    )


PLAIN = ("", "")


def score(*bars, notes: int = 1, parts: int = 1) -> str:
    body = "".join(f"<measure>{left}{NOTE * notes}{right}</measure>" for left, right in bars)
    return "<score-partwise>" + "".join(f'<part id="P{p}">{body}</part>' for p in range(parts)) + "</score-partwise>"


@pytest.mark.parametrize(
    ("bars", "played"),
    [
        ([PLAIN, PLAIN], 2),
        ([(FORWARD, backward())], 2),
        ([(FORWARD, backward(5)), PLAIN], 6),
        ([("", backward())], 2),
        # A repeat end without its start repeats everything before it, already expanded or not.
        ([("", backward())] * 5, 62),
        ([(FORWARD, ""), (FORWARD, backward(3)), ("", backward(3))], 15),
        ([(FORWARD, ""), PLAIN, ending("1"), ending("2"), ending("3", False), PLAIN, (FORWARD, backward())], 12),
        ([(FORWARD, ""), PLAIN, ending("1-3"), ending("4", False)], 12),
        ([(FORWARD, ""), ending("1, 2"), ending("3", False)], 6),
        # The end may stand on the left of the bar after the repeat.
        ([PLAIN, ('<barline location="left"><repeat direction="backward"/></barline>', "")], 3),
        ([(FORWARD, ""), PLAIN], 2),  # never closed: played as written
    ],
)
def test_counts_the_bars_as_played(bars, played):
    assert played_size(score(*bars)).bars == played


def test_counts_the_notes_of_every_part_and_the_bars_of_the_longest():
    size = played_size(score((FORWARD, backward(3)), notes=4, parts=2))

    assert (size.bars, size.notes) == (3, 24)


def test_an_ordinary_score_passes():
    check_played_length(score(*[(FORWARD, ""), PLAIN, ending("1"), ending("2", False)] * 20))


@pytest.mark.parametrize(
    "bars",
    [
        [(FORWARD, backward(MAX_PLAYED_BARS + 1))],
        [(FORWARD, backward("9" * 5000))],
        [("", backward())] * 200,
        [(FORWARD, ""), *[PLAIN] * 60, ending("1-100")],
    ],
    ids=["times", "huge number", "missing starts", "ending range"],
)
def test_a_score_that_plays_too_many_bars_is_refused(bars):
    with pytest.raises(ProcessingError) as error:
        check_played_length(score(*bars))

    assert error.value.error_code == "INVALID_INPUT"
    assert str(MAX_PLAYED_BARS) in str(error.value)
    assert "repeat" in error.value.hint


def test_a_heavy_bar_repeated_is_refused_by_its_notes():
    with pytest.raises(ProcessingError) as error:
        check_played_length(score((FORWARD, backward(MAX_PLAYED_NOTES // 1000 + 1)), notes=1000))

    assert str(MAX_PLAYED_NOTES) in str(error.value)


def test_a_long_score_without_repeats_is_not_refused():
    check_played_length(score(*[PLAIN] * (MAX_PLAYED_BARS + 1)))


def test_a_repeat_count_that_is_no_number_counts_as_one_repeat():
    assert played_size(score((FORWARD, backward("many")))).bars == 2
