"""The error envelope every server returns (docs/conventions.md, Error Response Format)."""

import logging

import pytest

from sheet_music_mcp_core.errors import ProcessingError, error_payload, public_message


class TestErrorPayload:
    def test_only_required_fields_when_no_extras(self):
        assert error_payload("Bad XML", "INVALID_INPUT") == {
            "error": "Bad XML",
            "error_code": "INVALID_INPUT",
        }

    def test_includes_hint_and_choices_when_given(self):
        payload = error_payload(
            "Part 'Sopran' not found",
            "INVALID_PARAMETER",
            hint="Pass one of the listed part names or IDs",
            choices=["Soprano (P1)", "Alto (P2)"],
        )

        assert payload == {
            "error": "Part 'Sopran' not found",
            "error_code": "INVALID_PARAMETER",
            "hint": "Pass one of the listed part names or IDs",
            "choices": ["Soprano (P1)", "Alto (P2)"],
        }

    def test_keeps_key_order_error_then_code(self):
        keys = list(error_payload("x", "Y", hint="h", choices=["c"]))

        assert keys == ["error", "error_code", "hint", "choices"]

    def test_empty_choices_are_kept(self):
        # An empty list still tells the model there is nothing valid to pick.
        assert error_payload("x", "Y", choices=[])["choices"] == []


class TestProcessingError:
    def test_defaults_to_processing_failed(self):
        error = ProcessingError("Rendering failed")

        assert str(error) == "Rendering failed"
        assert error.error_code == "PROCESSING_FAILED"
        assert error.hint is None
        assert error.choices is None

    def test_carries_code_hint_and_choices(self):
        error = ProcessingError("No parts", "INVALID_INPUT", hint="Check the file", choices=["a"])

        assert error.error_code == "INVALID_INPUT"
        assert error.hint == "Check the file"
        assert error.choices == ["a"]

    def test_to_payload_matches_error_payload(self):
        error = ProcessingError("No parts", "INVALID_INPUT", hint="Check the file")

        assert error.to_payload() == error_payload("No parts", "INVALID_INPUT", hint="Check the file")

    def test_is_an_exception(self):
        with pytest.raises(ProcessingError):
            raise ProcessingError("boom")


class TestPublicMessage:
    """Exception text from a library may name files on the server; callers never see paths."""

    @pytest.mark.parametrize(
        ("detail", "expected"),
        [
            ("Failed to load audio file '/home/alice/secret take.wav': bad header",
             "Failed to load audio file <path>: bad header"),
            ("[Errno 2] No such file or directory: '/srv/scores/x.musicxml'",
             "[Errno 2] No such file or directory: <path>"),
            ("cannot open /tmp/tmpab12/score.mid for reading", "cannot open <path> for reading"),
            ("C:\\Users\\alice\\score.xml is locked", "<path> is locked"),
            ("see ~/Music/x.xml", "see <path>"),
            ("file:///home/alice/x.xml was empty", "<path> was empty"),
            ('mismatched tag: line 3, column 4 in "/data/a.xml"', "mismatched tag: line 3, column 4 in <path>"),
            ("could not read /home/alice/My Scores/Choir Music/a.xml today", "could not read <path> today"),
            ("could not read /home/alice/Ave Maria.musicxml: bad", "could not read <path>: bad"),
            ("C:\\Users\\alice\\My Scores\\take one.wav is locked", "<path> is locked"),
            ("open ~/My Music/x.mid failed", "open <path> failed"),
        ],
    )
    def test_paths_are_removed(self, detail, expected):
        assert public_message(RuntimeError(detail)) == expected

    @pytest.mark.parametrize(
        "detail",
        [
            "time signature 4/4 and 6/8 disagree",
            "see https://example.org/a/b",
            "and/or",
            "ratio 1/2",
            "expected 3/4 time in measure 2",
        ],
    )
    def test_text_that_is_not_a_path_is_kept(self, detail):
        assert public_message(ValueError(detail)) == detail

    def test_prefix(self):
        assert public_message(KeyError("boom"), "Unexpected error") == "Unexpected error: 'boom'"

    def test_an_empty_detail_gives_the_prefix_or_the_type(self):
        assert public_message(RuntimeError(), "Synthesis failed") == "Synthesis failed"
        assert public_message(RuntimeError()) == "RuntimeError"

    def test_the_detail_with_paths_is_logged(self, caplog):
        logger = logging.getLogger("test.public_message")

        with caplog.at_level(logging.WARNING, logger="test.public_message"):
            public_message(OSError("cannot read /home/alice/x.wav"), "Pitch detection failed", logger=logger)

        assert "/home/alice/x.wav" in caplog.text
        assert "Pitch detection failed" in caplog.text
        assert caplog.records[0].exc_info is not None
