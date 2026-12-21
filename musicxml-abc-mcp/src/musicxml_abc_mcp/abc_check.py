"""Static checks of ABC text that music21 does not make (``validate_abc``).

music21 accepts an unknown key (``K:Zz``) and reads an unknown note letter as C, and it re-bars
by the meter, so it never reports an overfull bar. ``check_abc`` reads the text itself and
returns errors (unknown key, unknown letter) and warnings (a bar longer than its meter), each
starting with the line it is on.

No MCP imports, no music21: plain text handling.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from fractions import Fraction

from .abc_prepare import default_unit_length

__all__ = ["check_abc"]

_FIELD = re.compile(r"^([A-Za-z+]):(.*)$")
_INLINE_FIELD = re.compile(r"\[([A-Za-z]):([^\]]*)\]")
_MODE = r"(?:m|min\w*|maj\w*|ion\w*|dor\w*|phr\w*|lyd\w*|mix\w*|aeo\w*|loc\w*|exp)?"
_KEY = re.compile(rf"^(?:none|hp|[a-g][#b]?{_MODE})$", re.IGNORECASE)
_KEY_MODIFIER = re.compile(r"^(?:[=^_]+[a-g]|\w+=.*|treble|bass\d?|alto\d?|tenor|perc\w*|none)$", re.IGNORECASE)
_NOTE = re.compile(r"[=^_]*([A-Ga-g])[,']*")
_LENGTH = re.compile(r"(\d*)(/*)(\d*)")
_TUPLET = re.compile(r"\((\d+)(?::(\d*))?(?::(\d*))?")
# Letters ABC music may hold besides notes and rests: the spacer y and the predefined
# decoration shorthands (ABC 2.1 section 4.14).
_OTHER_LETTERS = set("yHLMOPSTuv")
_BAR_CHARS = "|:"


def check_abc(abc: str) -> tuple[list[str], list[str]]:
    """``(errors, warnings)``; each message starts with ``Line N:`` (1-based)."""
    checker = _Checker()
    for number, line in enumerate(abc.splitlines(), start=1):
        checker.line(number, _strip_comment(line))
    checker.close_bar()
    return checker.errors, checker.warnings


@dataclass
class _Checker:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    in_header: bool = False
    meter: str | None = None
    unit: str | None = None
    line_number: int = 0
    bar_line: int = 0  # line the open bar started on
    bar_index: int = 0
    length: Fraction = Fraction(0)
    overlaid: bool = False
    multi_rest: bool = False
    last: Fraction | None = None  # length of the last note, for broken rhythm
    broken: Fraction | None = None  # factor for the next note after > or <
    tuplet: list = field(default_factory=list)  # [factor, notes left]

    # -- lines and fields --

    def line(self, number: int, line: str) -> None:
        self.line_number = number
        stripped = line.strip()
        if not stripped:
            return
        if field_match := _FIELD.match(stripped):
            self.field(field_match.group(1), field_match.group(2).strip())
            return
        if not self.in_header:
            self.music(line)

    def field(self, name: str, value: str) -> None:
        if name == "X":
            self.close_bar()
            self.in_header, self.meter, self.unit, self.bar_index = True, None, None, 0
        elif name == "M":
            self.meter = value
        elif name == "L":
            self.unit = value
        elif name == "K":
            self.in_header = False
            self.key(value)

    def key(self, value: str) -> None:
        words = value.split()
        if not words or _KEY_MODIFIER.match(words[0]):
            return
        tonic = words[0]
        if len(words) > 1 and re.fullmatch(_MODE, words[1], re.IGNORECASE) and _KEY.match(tonic + words[1]):
            tonic += words[1]
        if not _KEY.match(tonic):
            self.errors.append(f"Line {self.line_number}: unknown key '{words[0]}' in K:.")

    # -- music --

    def music(self, line: str) -> None:
        index = 0
        if not self.length and not self.overlaid:
            self.bar_line = self.line_number
        while index < len(line):
            char = line[index]
            if char in "\"!+":
                end = line.find(char, index + 1)
                index = len(line) if end < 0 else end + 1
            elif char == "{":
                end = line.find("}", index)
                index = len(line) if end < 0 else end + 1
            elif char == "[" and (inline := _INLINE_FIELD.match(line, index)):
                self.field(inline.group(1), inline.group(2).strip())
                index = inline.end()
            elif char == "[" and line[index + 1 : index + 2] in ("|", "") or (char == "[" and line[index + 1].isdigit()):
                index = self.bar(line, index + 1)
            elif char == "[":
                index = self.chord(line, index)
            elif char == "(" and (tuplet := _TUPLET.match(line, index)):
                self.start_tuplet(tuplet)
                index = tuplet.end()
            elif char in _BAR_CHARS or (char == "]" and index and line[index - 1] == "|"):
                index = self.bar(line, index)
            elif char == "&":
                self.overlaid = True
                index += 1
            elif char in "><":
                index = self.broken_rhythm(line, index)
            elif char in "zx":
                index = self.add(line, index + 1)
            elif char == "Z":
                self.multi_rest = True
                index = _LENGTH.match(line, index + 1).end()
            elif note := _NOTE.match(line, index):
                index = self.add(line, note.end())
            elif char.isalpha() and char not in _OTHER_LETTERS:
                self.errors.append(f"Line {self.line_number}: '{char}' is not a note letter.")
                index += 1
            else:
                index += 1

    def chord(self, line: str, index: int) -> int:
        end = line.find("]", index)
        if end < 0:
            return len(line)
        inner = line[index + 1 : end]
        first = _NOTE.search(inner)
        if first is None:
            return end + 1
        inner_length = _length(_LENGTH.match(inner, first.end()).group())
        outer = _LENGTH.match(line, end + 1)
        self.note(inner_length * _length(outer.group()))
        return outer.end()

    def add(self, line: str, index: int) -> int:
        length = _LENGTH.match(line, index)
        self.note(_length(length.group()))
        return length.end()

    def note(self, units: Fraction) -> None:
        if self.broken is not None:
            units *= self.broken
            self.broken = None
        if self.tuplet:
            units *= self.tuplet[0]
            self.tuplet[1] -= 1
            if self.tuplet[1] <= 0:
                self.tuplet = []
        self.last = units
        if not self.overlaid:
            self.length += units * self.unit_length()

    def broken_rhythm(self, line: str, index: int) -> int:
        count = 0
        char = line[index]
        while index < len(line) and line[index] == char:
            count, index = count + 1, index + 1
        shorter = Fraction(1, 2**count)
        longer = 2 - shorter
        first, second = (longer, shorter) if char == ">" else (shorter, longer)
        if self.last is not None and not self.overlaid:
            self.length += self.last * (first - 1) * self.unit_length()
        self.broken = second
        return index

    def start_tuplet(self, match: re.Match) -> None:
        p = int(match.group(1))
        q = int(match.group(2)) if match.group(2) else _tuplet_q(p, self.meter)
        r = int(match.group(3)) if match.group(3) else p
        if p:
            self.tuplet = [Fraction(q, p), r]

    def bar(self, line: str, index: int) -> int:
        self.close_bar()
        while index < len(line) and line[index] in "|:]":
            index += 1
        while index < len(line) and (line[index].isdigit() or line[index] in ",-"):
            index += 1
        self.bar_line = self.line_number
        return index

    def close_bar(self) -> None:
        bar = self.bar_quarters()
        if self.length and bar and not self.multi_rest and self.length * 4 > bar:
            self.warnings.append(
                f"Line {self.bar_line}: bar {self.bar_index + 1} lasts {_quarters(self.length * 4)} quarter notes; "
                f"the meter {self.meter} allows {_quarters(bar)}."
            )
        if self.length:
            self.bar_index += 1
        self.length, self.overlaid, self.multi_rest, self.last, self.broken = Fraction(0), False, False, None, None

    # -- units --

    def unit_length(self) -> Fraction:
        value = self.unit or default_unit_length(self.meter)
        try:
            return Fraction(value.strip())
        except (ValueError, ZeroDivisionError):
            return Fraction(1, 8)

    def bar_quarters(self) -> Fraction | None:
        meter = (self.meter or "").strip()
        if meter in ("C", "C|"):
            return Fraction(4 if meter == "C" else 4)
        match = re.fullmatch(r"(\d+(?:\+\d+)*)\s*/\s*(\d+)", meter)
        if not match:
            return None
        beats = sum(int(part) for part in match.group(1).split("+"))
        return Fraction(beats * 4, int(match.group(2)))


def _length(text: str) -> Fraction:
    """An ABC length suffix (``2``, ``/``, ``3/2``, ``//``) as a multiple of the unit length."""
    match = _LENGTH.fullmatch(text)
    numerator = int(match.group(1)) if match.group(1) else 1
    slashes = len(match.group(2))
    if not slashes:
        return Fraction(numerator)
    if match.group(3):
        return Fraction(numerator, int(match.group(3)) * 2 ** (slashes - 1))
    return Fraction(numerator, 2**slashes)


def _tuplet_q(p: int, meter: str | None) -> int:
    if p in (2, 4, 8):
        return 3
    if p in (3, 6):
        return 2
    compound = bool(re.fullmatch(r"\s*(6|9|12)\s*/\s*8\s*", meter or ""))
    return 3 if compound else 2


def _quarters(value: Fraction) -> str:
    return str(value.numerator) if value.denominator == 1 else f"{float(value):g}"


def _strip_comment(line: str) -> str:
    quoted = False
    for index, char in enumerate(line):
        if char == '"':
            quoted = not quoted
        elif char == "%" and not quoted:
            return line[:index]
    return line
