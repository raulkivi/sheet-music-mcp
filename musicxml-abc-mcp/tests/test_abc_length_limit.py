"""ABC import is bounded like an ABC edit: music21's ABC reader takes minutes on long text."""

import pytest

from musicxml_abc_mcp import engine
from musicxml_abc_mcp.engine import MAX_ABC_CHARS, ProcessingError, abc_to_musicxml, validate_abc

HEADER = "X:1\nT:Long\nM:4/4\nL:1/4\nK:C\n"


@pytest.fixture
def no_parse(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("the text was parsed")

    for name in ("parse_abc", "prepare_abc", "check_abc"):
        monkeypatch.setattr(engine, name, fail)


def _abc(length: int) -> str:
    """Valid ABC of exactly ``length`` characters: one bar and a comment."""
    start = HEADER + "CDEF|\n%"
    return start + "x" * (length - len(start))


def test_import_refuses_longer_abc_before_reading_it(no_parse):
    with pytest.raises(ProcessingError) as error:
        abc_to_musicxml(_abc(MAX_ABC_CHARS + 1))

    assert error.value.error_code == "INVALID_PARAMETER"
    assert str(MAX_ABC_CHARS) in str(error.value)
    assert error.value.hint


def test_validate_reports_longer_abc_as_an_error(no_parse):
    result = validate_abc(_abc(MAX_ABC_CHARS + 1))

    assert result["valid"] is False
    assert str(MAX_ABC_CHARS) in result["errors"][0]


def test_abc_at_the_limit_is_converted():
    assert "<step>F</step>" in abc_to_musicxml(_abc(MAX_ABC_CHARS))["musicxml"]
