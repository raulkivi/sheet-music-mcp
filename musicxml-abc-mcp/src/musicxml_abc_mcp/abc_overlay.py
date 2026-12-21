"""Bar overlays (``&``) and invisible rests (``x``) in ABC, which music21 cannot read.

ABC writes a second voice on the same staff as an overlay: ``e4 d4 & C8 |``. music21 ignores the
``&`` and plays the overlay after the bar, so ``split_overlays`` takes every overlay out of the
text before music21 sees it and returns each one as a small standalone tune (the key and unit note
length in force, a meter long enough that music21 never splits it). The engine then places each
overlay's notes as a voice of the bar it came from.

music21 drops an invisible rest ``x`` without advancing time, so the notes after it move earlier.
Each ``x`` is written as a rest ``z`` and its position among the rests of its tune or overlay is
returned (``spacers``); the engine removes those rests after parsing, leaving the gap.

No MCP imports, no music21: plain text handling.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from fractions import Fraction

__all__ = ["Overlay", "Prepared", "default_unit_length", "split_overlays"]

# Longer than any real bar, so music21 keeps an overlay as one measure (see abc_bars.FREE_METER).
_FREE_METER = "64/4"
_FIELD = re.compile(r"^([A-Za-z+]):(.*)$")
_INLINE_FIELD = re.compile(r"\[([A-Za-z]):([^\]]*)\]")
_VOLTA = re.compile(r"[0-9][0-9,\-]*")
_TUPLET = re.compile(r"\(\d+(?::\d*){0,2}")
_BAR_CHARS = "|:]"
_NOTE_CHARS = set("ABCDEFGabcdefgzxZ")


@dataclass(frozen=True)
class Overlay:
    """One overlay layer of one bar."""

    tune: int  # index of the tune (X: block) in the text, from 0
    bar: int  # index of the bar in its tune, from 0, counting bars that hold notes or rests
    voice: int  # 2 for the first overlay of the bar, 3 for the second, ...
    abc: str  # the overlay as a standalone tune
    spacers: tuple[int, ...] = ()  # rests of ``abc`` (0-based, in order) that were ``x``


@dataclass(frozen=True)
class Prepared:
    """ABC ready for music21: overlays taken out, ``x`` written as ``z``."""

    abc: str
    overlays: list[Overlay]
    spacers: dict[int, list[int]]  # tune index -> its rests (in order) that were ``x``


def default_unit_length(meter: str | None) -> str:
    """ABC 2.1 section 3.1.7: without ``L:``, 1/16 when the meter is below 3/4, else 1/8."""
    value = (meter or "").strip()
    if value in ("C", "C|", "none", ""):
        return "1/8"
    try:
        ratio = Fraction(value.replace(" ", ""))
    except (ValueError, ZeroDivisionError):
        return "1/8"
    return "1/16" if ratio < Fraction(3, 4) else "1/8"


def split_overlays(abc: str) -> Prepared:
    """``abc`` without its overlays and with ``x`` written as ``z``, the overlays as standalone
    tunes, and where the spacer rests are. Text without ``&`` and ``x`` comes back unchanged."""
    if "&" not in abc and "x" not in abc:
        return Prepared(abc, [], {})
    scanner = _Scanner()
    lines = [scanner.line(line) for line in abc.split("\n")]
    scanner.close_bar()
    return Prepared("\n".join(lines), scanner.overlays, scanner.spacers)


class _Scanner:
    """Walks the text line by line, tracking the tune, its header state and the bar count."""

    def __init__(self) -> None:
        self.overlays: list[Overlay] = []
        self.tune = -1
        self.state: dict[str, str] = {}
        self.in_header = False
        self.bar = 0
        self.bar_has_music = False
        self.layers: list[str] = []  # overlay texts of the open bar
        self.layer_spacers: list[list[int]] = []
        self.layer_rests: list[int] = []
        self.bar_state: dict[str, str] = {}
        self.spacers: dict[int, list[int]] = {}
        self.rests = 0  # rests of the main layer of the tune so far

    # -- lines --

    def line(self, line: str) -> str:
        code, comment = _split_comment(line)
        stripped = code.strip()
        field = _FIELD.match(stripped) if stripped else None
        if field and not self.layers:
            self._field(field.group(1), field.group(2).strip())
            return line
        if self.in_header or not stripped:
            return line
        return self._music(code) + comment

    def _field(self, name: str, value: str) -> None:
        if name == "X":
            self.close_bar()
            self.tune += 1
            self.state = {}
            self.in_header = True
            self.bar = 0
            self.rests = 0
            return
        if name in ("L", "K", "M"):
            self.state[name] = value
        if name == "K":
            self.in_header = False

    # -- music --

    def _music(self, code: str) -> str:
        kept: list[str] = []
        index = 0
        while index < len(code):
            char = code[index]
            if char in "\"!+":
                end = code.find(char, index + 1)
                end = len(code) - 1 if end < 0 else end
                index = self._emit(kept, code[index : end + 1], end + 1)
            elif char == "[" and code[index + 1 : index + 2] not in ("|", "") and not code[index + 1].isdigit():
                end = code.find("]", index)
                end = len(code) - 1 if end < 0 else end
                token = code[index : end + 1]
                if inline := _INLINE_FIELD.fullmatch(token):
                    if inline.group(1) in ("L", "K", "M"):
                        self.state[inline.group(1)] = inline.group(2).strip()
                else:
                    self._mark_music()
                index = self._emit(kept, token, end + 1)
            elif char == "[":  # [| bar line or [1 volta
                index = self._bar_line(code, index, kept)
            elif char == "(" and (tuplet := _TUPLET.match(code, index)):
                index = self._emit(kept, tuplet.group(), tuplet.end())
            elif char in _BAR_CHARS:
                index = self._bar_line(code, index, kept)
            elif char == "&":
                self.layers.append("")
                self.layer_spacers.append([])
                self.layer_rests.append(0)
                index += 1
            else:
                if char in _NOTE_CHARS:
                    self._mark_music()
                if char in "zxZ":
                    char = self._rest(char)
                index = self._emit(kept, char, index + 1)
        return "".join(kept)

    def _emit(self, kept: list[str], text: str, after: int) -> int:
        if self.layers:
            self.layers[-1] += text
        else:
            kept.append(text)
        return after

    def _rest(self, char: str) -> str:
        """Count a rest of the current layer; an ``x`` is recorded and written as ``z``."""
        if self.layers:
            if char == "x":
                self.layer_spacers[-1].append(self.layer_rests[-1])
            self.layer_rests[-1] += 1
        else:
            if char == "x":
                self.spacers.setdefault(max(self.tune, 0), []).append(self.rests)
            self.rests += 1
        return "z" if char == "x" else char

    def _mark_music(self) -> None:
        if not self.bar_has_music and not self.layers:
            self.bar_has_music = True
            self.bar_state = dict(self.state)

    def _bar_line(self, code: str, index: int, kept: list[str]) -> int:
        self.close_bar()
        start = index
        if code[index] == "[":
            index += 1
        while index < len(code) and code[index] in _BAR_CHARS:
            index += 1
        if volta := _VOLTA.match(code, index):
            index = volta.end()
        kept.append(code[start:index])
        return index

    def close_bar(self) -> None:
        for offset, (text, spacers) in enumerate(zip(self.layers, self.layer_spacers)):
            if text.strip():
                tune = self._tune(text)
                self.overlays.append(Overlay(max(self.tune, 0), self.bar, offset + 2, tune, tuple(spacers)))
        if self.bar_has_music:
            self.bar += 1
        self.layers = []
        self.layer_spacers = []
        self.layer_rests = []
        self.bar_has_music = False

    def _tune(self, text: str) -> str:
        state = self.bar_state or self.state
        unit = state.get("L") or default_unit_length(state.get("M"))
        return f"X:1\nM:{_FREE_METER}\nL:{unit}\nK:{state.get('K', 'C')}\n{' '.join(text.split())}\n"


def _split_comment(line: str) -> tuple[str, str]:
    """``line`` as (code, ``%`` comment); a ``%`` inside a quoted annotation is code."""
    quoted = False
    for index, char in enumerate(line):
        if char == '"':
            quoted = not quoted
        elif char == "%" and not quoted:
            return line[:index], line[index:]
    return line, ""
