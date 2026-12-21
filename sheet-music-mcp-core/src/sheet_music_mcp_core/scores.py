"""MusicXML files and score descriptions (docs/conventions.md, Score References: describe_score).

Parses with ``defusedxml``, never music21, and has no MCP imports: engines may use it. Error
messages give at most a line and column, never document text.
"""

from __future__ import annotations

import codecs
import os
import re
import zipfile
import zlib
from fractions import Fraction
from pathlib import Path
from typing import BinaryIO, Iterable, Iterator
from xml.etree.ElementTree import Element, ParseError

import defusedxml.ElementTree as SafeET
from defusedxml import DefusedXmlException

from .errors import ProcessingError
from .parts import voice_label

__all__ = [
    "SCORE_ROOTS", "ScoreFormatError", "read_score_file", "check_score_text", "parse_score", "describe_score", "score_summary",
    "ending_count", "first_pitches",
]

SCORE_ROOTS = ("score-partwise", "score-timewise")

_MEMBER_SUFFIXES = (".musicxml", ".xml")
_CONTAINER = "META-INF/container.xml"
_CONTAINER_MAX_BYTES = 64 * 1024
# How many times one ending (volta bracket) may be numbered for; real scores stay below ten.
_MAX_ENDING_COUNT = 100
_ENDING_RANGE = re.compile(r"\s*(\d+)\s*-\s*(\d+)\s*")
_BYTE_DECLARATION = re.compile(rb"""^\s*<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._:-]{1,40})["']""")
_TEXT_DECLARATION = re.compile(r"""^(\s*<\?xml\b[^>]*?)\s+encoding\s*=\s*(["'])[^"']*\2""")
# The encoding pseudo-attribute of a declaration, with its value as group "name".
_TEXT_ENCODING = re.compile(r"""^(\s*<\?xml\b[^>]*?\sencoding\s*=\s*)(["'])(?P<name>[^"']*)\2""")
# Declared encodings a score may use, as canonical codec names: Unicode, ASCII, ISO-8859-x and
# windows-125x. Others (punycode, idna, utf-7, unicode_escape, undefined ...) are refused: some
# decode in quadratic time or raise errors other than UnicodeDecodeError.
_ALLOWED_ENCODINGS = frozenset(
    codecs.lookup(name).name
    for name in (
        "utf-8", "utf-8-sig", "utf-16", "utf-16-le", "utf-16-be", "utf-32", "utf-32-le", "utf-32-be",
        "ascii", *(f"iso8859-{number}" for number in (*range(1, 12), *range(13, 17))),
        *(f"cp{number}" for number in range(1250, 1259)),
    )
)
_ENCODING_HINT = "Save the score as UTF-8."

_STEPS = "CDEFGAB"
_SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
# Diatonic steps for a chromatic transposition without <diatonic>, by semitones mod 12.
_DIATONIC_STEPS = (0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6)
# Position of the tonic on the line of fifths, relative to the major key with the same signature.
_MODE_OFFSETS = {
    "major": 0, "ionian": 0, "minor": 3, "aeolian": 3, "dorian": 2,
    "phrygian": 4, "lydian": -1, "mixolydian": 1, "locrian": 5,
}
_CLEFS = {
    ("G", "2", 0): "treble",
    ("G", "2", -1): "treble_8vb",
    ("F", "4", 0): "bass",
    ("C", "3", 0): "alto",
    ("C", "4", 0): "tenor",
}
_DEFAULT_CLEF_LINES = {"G": "2", "F": "4", "C": "3"}
_BEAT_UNITS = {
    "maxima": 32, "long": 16, "breve": 8, "whole": 4, "half": 2, "quarter": 1, "eighth": 0.5,
    "16th": 0.25, "32nd": 0.125, "64th": 0.0625, "128th": 0.03125, "256th": 0.015625,
}
# Numbers in a score are untrusted text: accept only short plain decimals, never exponents,
# "inf"/"nan" or long digit runs, so Fraction() and float() stay cheap and finite.
_NUMBER = re.compile(r"(?<!\d)\d{1,9}(?:\.\d{1,9})?(?!\d)")
_DECIMAL = re.compile(r"\d{1,9}(?:\.\d{1,9})?")
_SIGNED_DECIMAL = re.compile(r"[+-]?\d{1,6}(?:\.\d{1,9})?")
_INTEGER = re.compile(r"[+-]?\d{1,6}")


class ScoreFormatError(ProcessingError):
    """The score is not well-formed MusicXML, or not a readable ``.mxl`` (INVALID_INPUT)."""

    def __init__(self, message: str, *, hint: str | None = None):
        super().__init__(message, "INVALID_INPUT", hint=hint)


# --- Reading files ---------------------------------------------------------------------------


def read_score_file(path: str | os.PathLike | BinaryIO, *, max_bytes: int) -> str:
    """Return the MusicXML text of a ``.musicxml``, ``.xml`` or ``.mxl`` file.

    ``path`` is a file name or a binary file open for reading (seekable for ``.mxl``), such as the
    one ``paths.open_confined_read`` returns; its ``name`` gives the suffix, and the file is read
    from where it is, never opened again by name. The caller closes it.

    ``.mxl``: the rootfile named in ``META-INF/container.xml``, otherwise the first ``.musicxml`` or
    ``.xml`` member outside ``META-INF/``. A member whose uncompressed size exceeds ``max_bytes`` is
    rejected from its header before extracting, and every read is bounded, so neither a large file
    nor a zip bomb is loaded (FILE_TOO_LARGE). The text is decoded from its BOM or declared
    encoding (default UTF-8); a BOM and whitespace before the first tag are removed, and a declared
    encoding other than UTF-8 is rewritten to ``UTF-8``: the text is a str now and is written as
    UTF-8 (core C12). Declared encodings are limited to UTF-8/16/32, ASCII, ISO-8859-x and
    windows-125x. Bad archives, other encodings or undecodable text: INVALID_INPUT.
    Caller paths are opened with ``paths.open_confined_read`` and passed in open; a name is for
    files the server wrote itself.
    """
    name = Path(path if isinstance(path, (str, os.PathLike)) else path.name)
    data = _read_mxl(path, name, max_bytes) if name.suffix.lower() == ".mxl" else _read_plain(path, name, max_bytes)
    return _declare_utf8(_without_lead(_decode(data)))


def _read_plain(source, name: Path, max_bytes: int) -> bytes:
    try:
        if isinstance(source, (str, os.PathLike)):
            with open(source, "rb") as file:
                data = file.read(max_bytes + 1)
        else:
            data = source.read(max_bytes + 1)
    except OSError:
        raise _not_found(name) from None
    if len(data) > max_bytes:
        raise _too_large(max_bytes)
    return data


def _read_mxl(source, name: Path, max_bytes: int) -> bytes:
    try:
        with zipfile.ZipFile(source) as archive:
            member = _score_member(archive)
            if member.file_size > max_bytes:
                raise _too_large(max_bytes)
            with archive.open(member) as file:
                data = file.read(max_bytes + 1)
    except ProcessingError:
        raise
    except FileNotFoundError:
        raise _not_found(name) from None
    except (zipfile.BadZipFile, zlib.error, OSError, EOFError, RuntimeError, NotImplementedError, ValueError):
        # Corrupt or truncated archives, CRC mismatches, encryption, unsupported compression.
        raise ScoreFormatError("The file is not a valid .mxl (compressed MusicXML) archive") from None
    if len(data) > max_bytes:
        raise _too_large(max_bytes)
    return data


def _score_member(archive: zipfile.ZipFile) -> zipfile.ZipInfo:
    rootfile = _container_rootfile(archive)
    if rootfile is not None and rootfile in archive.namelist():
        return archive.getinfo(rootfile)
    for info in archive.infolist():
        name = info.filename
        if not info.is_dir() and not name.startswith("META-INF/") and name.lower().endswith(_MEMBER_SUFFIXES):
            return info
    raise ScoreFormatError("The .mxl archive contains no MusicXML score")


def _container_rootfile(archive: zipfile.ZipFile) -> str | None:
    """The first rootfile in ``META-INF/container.xml``, or None if there is no usable one."""
    try:
        info = archive.getinfo(_CONTAINER)
        if info.file_size > _CONTAINER_MAX_BYTES:
            return None
        with archive.open(info) as file:
            container = SafeET.fromstring(file.read(_CONTAINER_MAX_BYTES + 1))
    except (KeyError, ParseError, DefusedXmlException, zipfile.BadZipFile, zlib.error, OSError, EOFError,
            RuntimeError, NotImplementedError, ValueError):
        return None
    for element in container.iter():
        if _local(element.tag) == "rootfile" and element.get("full-path"):
            return element.get("full-path")
    return None


def _decode(data: bytes) -> str:
    declared = False
    if data.startswith(codecs.BOM_UTF8):
        encoding = "utf-8-sig"
    elif data.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        encoding = "utf-32"
    elif data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encoding = "utf-16"
    elif data.startswith(b"<\x00?\x00"):
        encoding = "utf-16-le"
    elif data.startswith(b"\x00<\x00?"):
        encoding = "utf-16-be"
    elif match := _BYTE_DECLARATION.match(data):
        encoding, declared = _allowed_encoding(match.group(1).decode("ascii")), True
    else:
        encoding = "utf-8"
    try:
        return data.decode(encoding).removeprefix("\ufeff")
    except UnicodeError:
        if declared:
            raise ScoreFormatError("The score text does not match its declared encoding") from None
        raise ScoreFormatError("The score is not valid UTF-8 text") from None


def check_score_text(text: str, *, max_bytes: int) -> str:
    """Return MusicXML text given inline, after the same checks a score file gets.

    Larger than ``max_bytes`` UTF-8 bytes: FILE_TOO_LARGE, measured before parsing. Then
    ``parse_score``: not well-formed, not MusicXML, entity declarations or external references:
    INVALID_INPUT. The text is returned as ``read_score_file`` returns a file's: without a leading
    BOM or whitespace before the first tag and with a declared encoding other than UTF-8 rewritten
    to ``UTF-8``, otherwise unchanged.
    """
    if len(text) > max_bytes or len(text.encode("utf-8", "surrogatepass")) > max_bytes:
        raise _too_large(max_bytes)
    text = _without_lead(text)
    parse_score(text)
    return _declare_utf8(text)


def _declare_utf8(text: str) -> str:
    """``text`` with an XML declaration naming another encoding rewritten to declare ``UTF-8``.

    A decoded score is a str, written back as UTF-8 (``deliver_score``), so a declaration such as
    ISO-8859-1 would make the next read decode it wrongly. A UTF-8 declaration, in any spelling,
    and text without one are returned unchanged.
    """
    match = _TEXT_ENCODING.match(text)
    if match is None:
        return text
    try:
        if codecs.lookup(match.group("name")).name == "utf-8":
            return text
    except LookupError:
        pass
    quote = match.group(2)
    return f"{match.group(1)}{quote}UTF-8{quote}{text[match.end():]}"


def _without_lead(text: str) -> str:
    """``text`` without a BOM and XML whitespace before its first tag (pasted or edited scores
    often start with a blank line, which XML allows nowhere before the declaration)."""
    return text.removeprefix("\ufeff").lstrip(" \t\r\n")


def _allowed_encoding(declared: str) -> str:
    """The canonical codec name of a declared encoding, if it is on the allow-list."""
    try:
        name = codecs.lookup(declared).name
    except LookupError:
        raise ScoreFormatError("The score declares an unknown text encoding", hint=_ENCODING_HINT) from None
    if name not in _ALLOWED_ENCODINGS:
        raise ScoreFormatError("The score declares an unsupported text encoding", hint=_ENCODING_HINT)
    return name


def _not_found(path: Path) -> ProcessingError:
    return ProcessingError(f"Score file does not exist or cannot be read: {path}", "FILE_NOT_FOUND")


def _too_large(max_bytes: int) -> ProcessingError:
    return ProcessingError(
        f"The score is larger than the limit of {max_bytes} bytes",
        "FILE_TOO_LARGE",
        hint="Raise SHEET_MUSIC_MAX_SCORE_BYTES to allow larger scores.",
    )


# --- Parsing ---------------------------------------------------------------------------------


def parse_score(text: str | bytes) -> Element:
    """Parse MusicXML safely and return the root element (``score-partwise`` or ``score-timewise``).

    Entity declarations and external references are refused, so entity-expansion and XXE attacks
    fail. Bytes are decoded like files (BOM, then declared encoding, then UTF-8). A root element in
    an XML namespace is not MusicXML (core C13). Raises ScoreFormatError (INVALID_INPUT) without
    echoing document text.
    """
    if isinstance(text, bytes):
        text = _decode(text)
    # Parse UTF-8 bytes without the encoding declaration: a str keeping a declaration such as
    # UTF-16 can fail to parse on some Python versions.
    try:
        data = _TEXT_DECLARATION.sub(r"\1", _without_lead(text), count=1).encode("utf-8")
        root = SafeET.fromstring(data)
    except DefusedXmlException:
        raise ScoreFormatError("The score declares entities or external references, which are not allowed") from None
    except ParseError as error:
        line, column = error.position
        raise ScoreFormatError(f"Score is not well-formed XML at line {line}, column {column}") from None
    except (ValueError, LookupError):
        raise ScoreFormatError("The score text could not be decoded") from None
    if _local(root.tag) not in SCORE_ROOTS:
        raise ScoreFormatError("Not a MusicXML score: the root element must be score-partwise or score-timewise")
    if root.tag.startswith("{"):
        # MusicXML elements have no namespace; music21 and the describers would find nothing (C13).
        raise ScoreFormatError(
            "Not a MusicXML score: its elements are in an XML namespace",
            hint=(
                "Remove the xmlns declaration (and any element prefix) from the score-partwise or "
                "score-timewise element."
            ),
        )
    if any(ending_count(ending.get("number", "")) > _MAX_ENDING_COUNT for ending in root.iter("ending")):
        # music21 lists every number of the range while it parses, which can exhaust memory.
        raise ScoreFormatError(
            f"An ending is numbered for more than {_MAX_ENDING_COUNT} times",
            hint="Correct the number of the ending (volta bracket), for example 1 or 1-3.",
        )
    return root


def ending_count(number: str) -> int:
    """How many times an ending numbered ``number`` ("1", "1, 2", "1-3") is played."""
    match = _ENDING_RANGE.fullmatch(number)
    if match is None:
        return number.count(",") + 1
    first, last = (int(digits) if len(digits) <= 9 else 10**9 for digits in match.groups())
    return max(0, last - first + 1)


# --- Describing ------------------------------------------------------------------------------


def describe_score(text: str | bytes) -> dict:
    """Title, composer, key, time, tempo, parts, measures, lyrics and duration of a score.

    Parts are ``{id, name, abbreviation, clef, range: {low, high}}`` in part-list order, with the
    MusicXML score-part IDs the part resolver uses. Ranges are sounding pitches such as ``"F#4"``.
    Measures and duration come from the first part. Raises ScoreFormatError.
    """
    root = parse_score(text)
    music = _music_by_part(root)
    first = next(iter(music.values()), [])
    tempo = _tempo(music)
    quarters = float(_duration_quarters(first))
    return {
        "title": _title(root),
        "composer": _text(root.find("identification/creator[@type='composer']")),
        "key": _key(music),
        "time": _time(music),
        "tempo_bpm": tempo,
        "parts": _parts(root, music),
        "measures": len(first),
        "has_lyrics": next(root.iter("lyric"), None) is not None,
        "duration_quarters": round(quarters, 3),
        "duration_seconds": round(quarters * 60 / tempo, 2) if tempo else None,
    }


def score_summary(text: str | bytes) -> dict:
    """The short form returned next to a score path: ``{title, parts: [{id, name, range}],
    measures, key, time, tempo_bpm}``."""
    description = describe_score(text)
    return {
        "title": description["title"],
        "parts": [{key: part[key] for key in ("id", "name", "range")} for part in description["parts"]],
        "measures": description["measures"],
        "key": description["key"],
        "time": description["time"],
        "tempo_bpm": description["tempo_bpm"],
    }


def first_pitches(text: str | bytes) -> list[dict]:
    """The first note of each part: ``[{id, name, abbreviation, label, pitch, midi}]``.

    One entry per part, in the order of ``describe_score``'s parts. ``pitch`` is the sounding pitch
    of the first pitched note in written order (rests, unpitched and cue notes skipped; in a
    chord, the first written note), so it is always inside the part's ``range``; ``midi`` is its
    MIDI number (C4 = 60). Both are None for a part without pitches. ``label`` is the voice
    abbreviation ("S", "A1", "Bar") when the name is a voice role, else the abbreviation, the
    name or the ID. Raises ScoreFormatError.
    """
    root = parse_score(text)
    music = _music_by_part(root)
    pitches = []
    for part_id, score_part in _score_parts(root, music):
        name = _text(score_part.find("part-name")) if score_part is not None else None
        abbreviation = _text(score_part.find("part-abbreviation")) if score_part is not None else None
        first = _first_pitch(music.get(part_id, []))
        pitches.append(
            {
                "id": part_id,
                "name": name,
                "abbreviation": abbreviation,
                "label": voice_label(name) or abbreviation or name or part_id,
                "pitch": first[1] if first else None,
                "midi": round(first[0]) if first else None,
            }
        )
    return pitches


def _music_by_part(root: Element) -> dict[str, list[Element]]:
    """Part ID -> the part's measure contents in order; timewise scores are regrouped by part."""
    music: dict[str, list[Element]] = {}
    if _local(root.tag) == "score-partwise":
        for part in root.findall("part"):
            music.setdefault(part.get("id", ""), []).extend(part.findall("measure"))
    else:
        for measure in root.findall("measure"):
            for part in measure.findall("part"):
                music.setdefault(part.get("id", ""), []).append(part)
    return music


def _elements(music: dict[str, list[Element]], tag: str) -> Iterator[Element]:
    """Elements named ``tag`` in part order, then measure order, for either score layout."""
    for measures in music.values():
        for measure in measures:
            yield from measure.iter(tag)


def _title(root: Element) -> str | None:
    for found in (root.find("work/work-title"), root.find("movement-title"), root.find("credit/credit-words")):
        if (title := _text(found)) is not None:
            return title
    return None


def _score_parts(root: Element, music: dict[str, list[Element]]) -> list[tuple[str, Element | None]]:
    """(part ID, score-part or None) in part-list order, then parts missing from the part list."""
    listed = {score_part.get("id", ""): score_part for score_part in root.findall("part-list/score-part")}
    unlisted = [part_id for part_id in music if part_id not in listed]
    return [*listed.items(), *((part_id, None) for part_id in unlisted)]


def _parts(root: Element, music: dict[str, list[Element]]) -> list[dict]:
    parts = []
    for part_id, score_part in _score_parts(root, music):
        measures = music.get(part_id, [])
        parts.append(
            {
                "id": part_id,
                "name": _text(score_part.find("part-name")) if score_part is not None else None,
                "abbreviation": _text(score_part.find("part-abbreviation")) if score_part is not None else None,
                "clef": _clef(measures),
                "range": _range(measures),
            }
        )
    return parts


def _key(music: dict[str, list[Element]]) -> str | None:
    for key in _elements(music, "key"):
        fifths = _int(_text(key.find("fifths")))
        if fifths is None:
            continue
        mode = (_text(key.find("mode")) or "major").lower()
        offset = _MODE_OFFSETS.get(mode)
        if offset is None:
            # A mode without a tonic (e.g. "none"): describe the signature instead.
            count = abs(fifths)
            if count == 0:
                return "no sharps or flats"
            kind = "sharp" if fifths > 0 else "flat"
            return f"{count} {kind}{'s' if count > 1 else ''}"
        position = fifths + offset + 1  # F=0, C=1, G=2 ... on the line of fifths
        return f"{'FCGDAEB'[position % 7]}{_accidental(position // 7)} {mode}"
    return None


def _time(music: dict[str, list[Element]]) -> str | None:
    for time in _elements(music, "time"):
        beats, beat_type = _text(time.find("beats")), _text(time.find("beat-type"))
        if beats and beat_type:
            return f"{beats}/{beat_type}"
    return None


def _tempo(music: dict[str, list[Element]]) -> int | float | None:
    """The first ``<sound tempo>``, else the first ``<metronome>`` in quarter notes per minute."""
    for sound in _elements(music, "sound"):
        if (bpm := _number(sound.get("tempo"))) is not None and bpm > 0:
            return _tidy(bpm)
    for metronome in _elements(music, "metronome"):
        if (bpm := _metronome_bpm(metronome)) is not None:
            return bpm
    return None


def _metronome_bpm(metronome: Element) -> int | float | None:
    """A ``<metronome>`` mark in quarter notes per minute, or None without a usable per-minute."""
    per_minute = _number(_text(metronome.find("per-minute")))
    if not per_minute:
        return None
    unit = _BEAT_UNITS.get(_text(metronome.find("beat-unit")) or "quarter", 1)
    dots = len(metronome.findall("beat-unit-dot"))
    return _tidy(per_minute * unit * (2 - 0.5**dots))


def _clef(measures: Iterable[Element]) -> str | None:
    clef = next((found for measure in measures for found in measure.iter("clef")), None)
    if clef is None:
        return None
    sign = _text(clef.find("sign")) or ""
    if sign == "percussion":
        return "percussion"
    line = _text(clef.find("line")) or _DEFAULT_CLEF_LINES.get(sign, "")
    octave = _int(_text(clef.find("clef-octave-change"))) or 0
    return _CLEFS.get((sign, line, octave), f"{sign}{line}")


def _range(measures: Iterable[Element]) -> dict | None:
    """Lowest and highest sounding pitch, compared by MIDI number; None without pitches."""
    low = high = None
    for sounding, _ in _sounding_notes(measures):
        if low is None or sounding[0] < low[0]:
            low = sounding
        if high is None or sounding[0] > high[0]:
            high = sounding
    return {"low": low[1], "high": high[1]} if low else None


def _first_pitch(measures: Iterable[Element]) -> tuple[float, str] | None:
    """(MIDI number, name) of the first sounding pitch that is not a cue note."""
    return next((sounding for sounding, note in _sounding_notes(measures) if note.find("cue") is None), None)


def _sounding_notes(measures: Iterable[Element]) -> Iterator[tuple[tuple[float, str], Element]]:
    """((MIDI number, name), note) of each pitched note in written order, after transposition."""
    shift = (0, 0.0)
    for measure in measures:
        for element in measure.iter():
            if element.tag == "transpose":
                shift = _transposition(element)
            elif element.tag == "note" and (pitch := element.find("pitch")) is not None:
                if (sounding := _sounding(pitch, shift)) is not None:
                    yield sounding, element


def _transposition(transpose: Element) -> tuple[int, float]:
    """(diatonic steps, semitones) from written to sounding pitch."""
    chromatic = _signed(_text(transpose.find("chromatic")))
    if chromatic is None:
        return (0, 0.0)
    diatonic = _int(_text(transpose.find("diatonic")))
    if diatonic is None:
        whole = round(chromatic)
        diatonic = 7 * (whole // 12) + _DIATONIC_STEPS[whole % 12]
    octaves = _int(_text(transpose.find("octave-change"))) or 0
    return (diatonic + 7 * octaves, chromatic + 12 * octaves)


def _sounding(pitch: Element, shift: tuple[int, float]) -> tuple[float, str] | None:
    """(MIDI number, name such as "Bb3") of a written pitch after transposition."""
    step = _text(pitch.find("step"))
    octave = _int(_text(pitch.find("octave")))
    alter = _signed(_text(pitch.find("alter"))) or 0.0
    if step not in _SEMITONES or octave is None:
        return None
    diatonic, chromatic = shift
    midi = (octave + 1) * 12 + _SEMITONES[step] + alter + chromatic
    index = _STEPS.index(step) + 7 * octave + diatonic
    step, octave = _STEPS[index % 7], index // 7
    accidental = round(midi - ((octave + 1) * 12 + _SEMITONES[step]))
    return midi, f"{step}{_accidental(accidental)}{octave}"


def _duration_quarters(measures: Iterable[Element]) -> Fraction:
    """Sum of each measure's furthest position: chord notes do not advance, backup steps back."""
    divisions = Fraction(1)
    total = Fraction(0)
    for measure in measures:
        position = furthest = start = Fraction(0)
        for element in measure:
            if element.tag == "attributes":
                found = _fraction(_text(element.find("divisions")))
                if found:
                    divisions = found
            elif element.tag == "note":
                if element.find("grace") is not None:
                    continue
                length = (_fraction(_text(element.find("duration"))) or 0) / divisions
                if element.find("chord") is not None:
                    furthest = max(furthest, start + length)
                else:
                    start = position
                    position += length
                    furthest = max(furthest, position)
            elif element.tag == "backup":
                position = max(Fraction(0), position - (_fraction(_text(element.find("duration"))) or 0) / divisions)
            elif element.tag == "forward":
                position += (_fraction(_text(element.find("duration"))) or 0) / divisions
                furthest = max(furthest, position)
        total += furthest
    return total


# --- Small helpers ---------------------------------------------------------------------------


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _text(element: Element | None) -> str | None:
    """Stripped text, or None when the element or its text is missing or blank."""
    if element is None or element.text is None:
        return None
    return element.text.strip() or None


def _int(text: str | None) -> int | None:
    return int(text) if text is not None and _INTEGER.fullmatch(text) else None


def _signed(text: str | None) -> float | None:
    return float(text) if text is not None and _SIGNED_DECIMAL.fullmatch(text) else None


def _fraction(text: str | None) -> Fraction | None:
    """A positive plain decimal ("2", "0.5") as a Fraction; None for anything else."""
    if text is None or not _DECIMAL.fullmatch(text):
        return None
    value = Fraction(text)
    return value if value > 0 else None


def _number(text: str | None) -> float | None:
    """The first unsigned number in ``text`` ("c. 96" -> 96.0)."""
    match = _NUMBER.search(text) if text else None
    return float(match.group()) if match else None


def _tidy(value: float) -> int | float:
    value = round(value, 2)
    return int(value) if value == int(value) else value


def _accidental(alter: int) -> str:
    return "#" * alter if alter > 0 else "b" * -alter
