"""The error envelope every server returns (docs/conventions.md, Error Response Format).

No MCP imports: engines raise ``ProcessingError`` directly, with ``public_message`` for the text of
an exception they wrap.
"""

from __future__ import annotations

import logging
import re

_logger = logging.getLogger(__name__)

# A quoted string that starts like a path, then an unquoted absolute path, home path, Windows path
# or file URI. "4/4", "and/or" and the path of an http URL are not preceded by a separator.
_QUOTED_PATH = re.compile(r"""(['"])(?:file://|[A-Za-z]:[\\/]|\\\\|~[\\/]|/)[^'"\n]*\1""")
# A bare path may hold spaces. After its first word it runs on over each following word that
# holds a separator (a folder such as "My Scores/"), and then over up to three plain words when
# the last one ends like a score, audio or image file ("Ave Maria.musicxml").
_WORD = r"""[^\s'"<>|,;()\[\]]"""
_PLAIN = r"""[^\s'"<>|,;()\[\]\\/]"""
_FILE_END = r"(?:musicxml|mxl|xml|abc|mid|midi|wav|mp3|flac|ogg|sf2|pdf|png|jpe?g|svg|json|txt)\b"
_BARE_PATH = re.compile(
    r"""file://\S*|(?<![\w.:/\\~-])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|/(?=[\w.~-]))"""
    + _WORD + "*"
    + "(?: " + _WORD + r"*[\\/]" + _WORD + "*)*"
    + "(?:(?: " + _PLAIN + "+){0,2} " + _PLAIN + r"*\." + _FILE_END + ")?"
)


def error_payload(
    message: str,
    error_code: str,
    *,
    hint: str | None = None,
    choices: list[str] | None = None,
) -> dict:
    """Return ``{"error", "error_code"}`` plus ``hint`` and ``choices`` when given."""
    payload: dict = {"error": message, "error_code": error_code}
    if hint is not None:
        payload["hint"] = hint
    if choices is not None:
        payload["choices"] = list(choices)
    return payload


class ProcessingError(Exception):
    """Raised when a processing step fails in an expected, reportable way."""

    def __init__(
        self,
        message: str,
        error_code: str = "PROCESSING_FAILED",
        *,
        hint: str | None = None,
        choices: list[str] | None = None,
    ):
        super().__init__(message)
        self.error_code = error_code
        self.hint = hint
        self.choices = choices

    def to_payload(self) -> dict:
        return error_payload(str(self), self.error_code, hint=self.hint, choices=self.choices)


def public_message(error: BaseException, prefix: str | None = None, *, logger: logging.Logger | None = None) -> str:
    """The text of ``error`` for a caller: ``"<prefix>: <detail>"`` without file-system paths.

    Exception text from a library (music21, librosa, FluidSynth, the OS) often names files on the
    server; each absolute, home or Windows path and each ``file://`` URI becomes ``<path>``. The
    full detail, with the traceback, is logged to ``logger`` (default: this module's) at WARNING.
    An empty detail gives the prefix alone, or the exception type without one. Error codes are the
    caller's: this only builds the message.

    Best effort, not a guarantee: an unquoted path that contains spaces, has no separator after
    the first space and does not end in a known file extension keeps the words after that space.
    """
    (logger or _logger).warning("%s: %s", prefix or "Error", error, exc_info=error)
    detail = _BARE_PATH.sub("<path>", _QUOTED_PATH.sub("<path>", str(error))).strip()
    if prefix is None:
        return detail or type(error).__name__
    return f"{prefix}: {detail}" if detail else prefix
