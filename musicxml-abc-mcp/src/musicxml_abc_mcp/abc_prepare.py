"""Prepare ABC for music21: bar overlays (``&``), invisible rests (``x``) and chord ties, which
music21 cannot read.

ABC writes a second voice on the same staff as an overlay: ``e4 d4 & C8 |``. music21 ignores the
``&`` and plays the overlay after the bar, so ``prepare_abc`` takes every overlay out of the
text before music21 sees it and returns each one as a small standalone tune (the key and unit note
length in force, a meter long enough that music21 never splits it). The engine then places each
overlay's notes as a voice of the bar it came from.

music21 drops an invisible rest ``x`` without advancing time, so the notes after it move earlier.
Each ``x`` is written as a rest ``z`` and its position among the rests of its tune or overlay is
returned (``spacers``); the engine hides those rests after parsing, leaving the gap.

music21 keeps no meter, key or tempo change of the tune body (``K:`` lines and inline ``[K:D]``
fields; it ignores inline keys and tempos even for reading the notes). Inline fields are moved to
field lines of their own, and every body ``K:``, ``M:`` and ``Q:`` is returned with the bar it
starts (``fields``), so the engine can put the change into that bar.

music21 reads a tie after a single note but not on a chord (``[CE]4-`` or ``[C-E]4``). The
position of each tied chord among the chords of its tune or overlay is returned (``chord_ties``)
with the indexes of its tied notes, and the engine ties them after parsing.

music21 reads only the treble and bass clefs of a K: field, and reads a bass-clef tune two octaves
too low; it ignores ``transpose=``. Clefs and transpositions are taken out of every K: field
(``abc_clef.split_key_field``) and returned with their bar (``clefs``, ``transpose``); a K: field
that held only a clef is removed.

No MCP imports, no music21: plain text handling.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from fractions import Fraction

from .abc_clef import ClefSpec, split_key_field

__all__ = ["Marks", "Overlay", "Prepared", "default_unit_length", "prepare_abc"]

# Longer than any real bar, so music21 keeps an overlay as one measure (see abc_bars.FREE_METER).
_FREE_METER = "64/4"
_FIELD = re.compile(r"^([A-Za-z+]):(.*)$")
_INLINE_FIELD = re.compile(r"\[([A-Za-z]):([^\]]*)\]")
_VOLTA = re.compile(r"[0-9][0-9,\-]*")
_TUPLET = re.compile(r"\(\d+(?::\d*){0,2}")
_BAR_CHARS = "|:]"
_NOTE_CHARS = set("ABCDEFGabcdefgzxZ")
_CHORD_NOTE = re.compile(r"[=^_]*[A-Ga-g][,']*[0-9/]*(-?)")
_CHORD_TAIL = re.compile(r"[0-9/]*(-?)")
_CHANGES = ("K", "M", "Q")
_NEEDS_PREPARING = re.compile(r"[&x\[]|^[KMQ]:", re.MULTILINE)
_FIELD_BREAK = "\x00"  # marks where an inline field becomes a line of its own


@dataclass
class Marks:
    """What music21 loses in one tune or overlay, by position among its rests and chords."""

    spacers: list[int] = field(default_factory=list)  # rests (in order) that were ``x``
    chord_ties: dict[int, tuple[int, ...]] = field(default_factory=dict)  # chord -> tied notes
    fields: list[tuple[int, str, str]] = field(default_factory=list)  # (bar, "K"|"M"|"Q", value)
    clefs: list[tuple[int, ClefSpec]] = field(default_factory=list)  # (bar, clef) from K: fields
    transpose: int | None = None  # semitones, from the header's K: field
    rests: int = 0
    chords: int = 0

    def __bool__(self) -> bool:
        return bool(self.spacers or self.chord_ties or self.fields or self.clefs or self.transpose)


@dataclass(frozen=True)
class Overlay:
    """One overlay layer of one bar."""

    tune: int  # index of the tune (X: block) in the text, from 0
    bar: int  # index of the bar in its tune, from 0, counting bars that hold notes or rests
    voice: int  # 2 for the first overlay of the bar, 3 for the second, ...
    abc: str  # the overlay as a standalone tune
    marks: Marks = field(default_factory=Marks)


@dataclass(frozen=True)
class Prepared:
    """ABC ready for music21: overlays taken out, ``x`` written as ``z``."""

    abc: str
    overlays: list[Overlay]
    marks: dict[int, Marks]  # tune index -> what music21 loses in its main voice


def default_unit_length(meter: str | None) -> str:
    """ABC 2.1 section 3.1.7: without ``L:``, 1/16 when the meter is below 3/4, else 1/8."""
    value = (meter or "").strip()
    if value in ("C", "C|", "none", ""):
        return "1/8"
    numerator, _, denominator = value.replace(" ", "").partition("/")
    try:  # an additive meter (2+3/8) counts its beats
        ratio = Fraction(sum(int(beats) for beats in numerator.split("+")), int(denominator))
    except (ValueError, ZeroDivisionError):
        return "1/8"
    return "1/16" if ratio < Fraction(3, 4) else "1/8"


def prepare_abc(abc: str) -> Prepared:
    """``abc`` without its overlays and with ``x`` written as ``z``, the overlays as standalone
    tunes, and the spacer rests and chord ties of each. Text without ``&``, ``x`` and chords
    comes back unchanged."""
    if not _NEEDS_PREPARING.search(abc):
        return Prepared(abc, [], {})
    scanner = _Scanner()
    lines = [scanner.line(line) for line in abc.split("\n")]
    scanner.close_bar()
    marks = {tune: found for tune, found in scanner.marks.items() if found}
    return Prepared("\n".join(lines), scanner.overlays, marks)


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
        self.layer_marks: list[Marks] = []
        self.bar_state: dict[str, str] = {}
        self.marks: dict[int, Marks] = {}  # main voice of each tune

    # -- lines --

    def line(self, line: str) -> str:
        code, comment = _split_comment(line)
        stripped = code.strip()
        field = _FIELD.match(stripped) if stripped else None
        if field and not self.layers:
            replaced = self._field(field.group(1), field.group(2).strip())
            return line if replaced is None else replaced + comment
        if self.in_header or not stripped:
            return line
        music = self._music(code)
        if _FIELD_BREAK not in music:
            return music + comment
        pieces = [piece for piece in music.split(_FIELD_BREAK) if piece.strip()]
        return "\n".join(pieces) + comment

    def _field(self, name: str, value: str) -> str | None:
        """Track a field; for K:, return the field line music21 gets instead (``%`` when a body
        K: field held only a clef)."""
        if name == "X":
            self.close_bar()
            self.tune += 1
            self.state = {}
            self.in_header = True
            self.bar = 0
            return None
        replaced = None
        if name == "K":
            value = self._key_without_clef(value)
            if not value and not self.in_header:
                return "%"  # a blank line would end the tune
            value = value or "C"
            replaced = f"K:{value}"
        if name in _CHANGES and not self.in_header:
            self.marks.setdefault(max(self.tune, 0), Marks()).fields.append((self.bar, name, value))
        if name in ("L", "K", "M"):
            self.state[name] = value
        if name == "K":
            self.in_header = False
        return replaced

    def _key_without_clef(self, value: str) -> str:
        """The K: value without its clef and transposition, which are recorded."""
        key, clef, transpose = split_key_field(value)
        marks = self.marks.setdefault(max(self.tune, 0), Marks())
        if clef is not None:
            marks.clefs.append((self.bar, clef))
        if transpose is not None and self.in_header:
            marks.transpose = transpose
        return key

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
                    name, value = inline.group(1), inline.group(2).strip()
                    if not self.layers and name in _CHANGES + ("L",):
                        # music21 reads key and tempo only from field lines
                        replaced = self._field(name, value)
                        line = replaced if replaced is not None else f"{name}:{value}"
                        token = f"{_FIELD_BREAK}{line}{_FIELD_BREAK}" if line != "%" else ""
                    elif name in ("L", "K", "M"):
                        self.state[name] = split_key_field(value)[0] if name == "K" else value
                else:
                    self._mark_music()
                    self._chord(token, code, end + 1)
                index = self._emit(kept, token, end + 1)
            elif char == "[":  # [| bar line or [1 volta
                index = self._bar_line(code, index, kept)
            elif char == "(" and (tuplet := _TUPLET.match(code, index)):
                index = self._emit(kept, tuplet.group(), tuplet.end())
            elif char in _BAR_CHARS:
                index = self._bar_line(code, index, kept)
            elif char == "&":
                self.layers.append("")
                self.layer_marks.append(Marks())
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

    def _current(self) -> Marks:
        if self.layers:
            return self.layer_marks[-1]
        return self.marks.setdefault(max(self.tune, 0), Marks())

    def _rest(self, char: str) -> str:
        """Count a rest of the current layer; an ``x`` is recorded and written as ``z``."""
        marks = self._current()
        if char == "x":
            marks.spacers.append(marks.rests)
        marks.rests += 1
        return "z" if char == "x" else char

    def _chord(self, token: str, code: str, after: int) -> None:
        """Count a chord of the current layer and record which of its notes are tied."""
        marks = self._current()
        notes = _CHORD_NOTE.findall(token[1:-1])
        if _CHORD_TAIL.match(code, after).group(1):
            tied = tuple(range(len(notes)))
        else:
            tied = tuple(index for index, tie in enumerate(notes) if tie)
        if tied:
            marks.chord_ties[marks.chords] = tied
        marks.chords += 1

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
        for offset, (text, marks) in enumerate(zip(self.layers, self.layer_marks)):
            if text.strip():
                tune = self._tune(text)
                self.overlays.append(Overlay(max(self.tune, 0), self.bar, offset + 2, tune, marks))
        if self.bar_has_music:
            self.bar += 1
        self.layers = []
        self.layer_marks = []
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
