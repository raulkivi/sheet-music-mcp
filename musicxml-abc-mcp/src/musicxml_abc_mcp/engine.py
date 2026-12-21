"""
Core conversion engine for musicxml-abc-mcp.

No MCP SDK imports here — this module is independently unit-testable.

Key design decision:
    music21 9.x supports ABC as INPUT only (ConverterABC.registerOutputExtensions = ()).
    MusicXML → ABC is implemented as a custom serializer that walks music21's object
    model and emits ABC text directly.  ABC → MusicXML uses music21's built-in parser.

ABC output format:
    A ``%abc-2.1`` line, then one X: tune per part (Soprano=X:1, Alto=X:2, ...), joined by blank
    lines. Default note length L:1/8. Accidentals follow the ABC 2.1 bar rule; a natural is
    written wherever a reader could otherwise alter the note.

What the serializer writes and what it drops:
    - Several voices on one staff are written as bar overlays (``&``); gaps as ``x``.
    - Ties are written ``-`` after the note (``[CE]4-`` for a chord, ``[C-E]4`` for some notes).
    - Grace notes are written ``{D}`` before their note.
    - Everything else it does not write (dynamics, lyrics, slurs, ...) is named once per kind in
      ``warnings`` (``loss_report``).
"""

import logging
import re
from fractions import Fraction
from typing import Optional, Sequence

from sheet_music_mcp_core.errors import ProcessingError, public_message  # re-exported for server.py
from sheet_music_mcp_core.measures import select_measures
from sheet_music_mcp_core.parts import PartSelectionError, music21_part_infos, resolve_part, resolve_parts
from sheet_music_mcp_core.tempos import DEFAULT_QUARTER_BPM, quarter_bpm

from .abc_check import check_abc
from .abc_clef import clef_name
from .abc_prepare import prepare_abc
from .abc_staff import STAFF_ID
from .loss_report import LossReport

logger = logging.getLogger(__name__)

# music21 applies the ABC 2.1 rules (an accidental carries to later notes of its letter in the
# bar) only when the text declares the version; without it, it reads ABC 1.3 rules.
ABC_VERSION_LINE = "%abc-2.1"
# music21 looks for a version line in the first 100 characters (ABCFile.readstr).
_VERSION_WINDOW = 100
_DECLARED_VERSION = re.compile(r"%abc-\d+\.\d+")
# 64 KiB of ABC is about 20x a long hymn (a few KB) yet bounds memory and music21's ABC reader,
# whose time grows faster than the text (minutes for 20 KB of one part).
MAX_ABC_CHARS = 65536
_ABC_TOO_LONG = f"The ABC is longer than {MAX_ABC_CHARS} characters."


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def _chosen_parts(requested: str, infos: list) -> list[str]:
    """IDs of the parts to export: one part, or every staff of one multi-staff part when the
    request names that part (its score-part ID ``P2`` or its name), as apply_abc_edit does."""
    ids = [info.id for info in infos]
    staves = [found for found in ids if (match := STAFF_ID.match(found)) and match["part"] == requested]
    if staves and requested not in ids:
        return staves
    try:
        return [resolve_part(requested, infos)]
    except PartSelectionError:
        matches = resolve_parts([requested], infos)
        owners = {(match["part"] if (match := STAFF_ID.match(found)) else found) for found in matches}
        if len(owners) == 1:
            return matches
        raise


def musicxml_to_abc(
    musicxml_str: str,
    part_id: Optional[str] = None,
    measures: Optional[Sequence[int]] = None,
) -> dict:
    """Convert a MusicXML string to ABC notation.

    Args:
        musicxml_str: MusicXML document as a string.
        part_id: If given, export only this part (ID, name or voice); otherwise all parts.
        measures: If given, an inclusive [start, end] range of printed measure numbers: the
            score is cut to those bars before music21 parses it, so the K:, M: and Q: headers
            are the ones in force at ``start``. Omit for the whole score.

    Returns:
        {
            "abc": "<ABC text>",
            "parts_included": ["P1", "P2", …],   # MusicXML score-part ids
            "warnings": ["Dynamic markings were dropped …"],
        }

    Raises:
        ProcessingError: on parse failure; PartSelectionError for an unknown or ambiguous part;
        MeasureRangeError (INVALID_PARAMETER, hint names the score's bars) for a bad range.
    """
    _require_music21()

    import music21
    import music21.converter

    # select_measures checks the range itself, so a reversed range gets the score's bars as hint
    musicxml_str = select_measures(musicxml_str, measures)

    try:
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML", logger=logger), "INVALID_INPUT")

    all_parts = list(score.parts)
    if not all_parts:
        raise ProcessingError(
            "No parts found in score. Verify the MusicXML contains <part> elements.",
            "INVALID_INPUT",
        )

    # Select by position against the stable part IDs, never by music21's part.id
    infos = music21_part_infos(all_parts)
    selected = list(zip(all_parts, infos))
    if part_id is not None:
        chosen = _chosen_parts(part_id, infos)
        selected = [(part, info) for part, info in selected if info.id in chosen]

    warnings: list[str] = []
    abc_tunes: list[str] = []
    losses = LossReport()

    for tune_num, (part, info) in enumerate(selected, start=1):
        tune, part_warnings = _part_to_abc_tune(part, tune_num, score, info.name or info.id)
        abc_tunes.append(tune)
        warnings.extend(part_warnings)
        losses.scan(part)
    warnings = losses.warnings() + warnings

    abc_text = ABC_VERSION_LINE + "\n" + "\n\n".join(abc_tunes)
    return {
        "abc": abc_text,
        "parts_included": [info.id for _, info in selected],
        "warnings": list(dict.fromkeys(warnings)),  # deduplicate, preserve order
    }


def abc_to_musicxml(abc_str: str) -> dict:
    """Convert an ABC notation string to MusicXML.

    Args:
        abc_str: ABC notation string.

    Returns:
        {"musicxml": "<MusicXML string>", "warnings": []}

    Raises:
        ProcessingError: INVALID_PARAMETER for more than MAX_ABC_CHARS characters, otherwise on
            parse or conversion failure.
    """
    _require_music21()

    import music21
    import music21.converter

    if not abc_str or not abc_str.strip():
        raise ProcessingError("ABC string is empty.", "INVALID_INPUT")
    if len(abc_str) > MAX_ABC_CHARS:
        raise ProcessingError(
            _ABC_TOO_LONG, "INVALID_PARAMETER", hint="Convert the tune in shorter sections, or one part at a time."
        )

    prepared = prepare_abc(abc_str)
    try:
        result = parse_abc(prepared.abc)
        overlay_streams = [(overlay, parse_abc(overlay.abc)) for overlay in prepared.overlays]
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse ABC", logger=logger), "INVALID_INPUT")

    # Handle both Score and Opus (multiple X: tunes)
    import music21.stream
    tunes = list(result.scores) if isinstance(result, music21.stream.Opus) else [result]
    for index, marks in prepared.marks.items():
        if index < len(tunes):
            _apply_marks(tunes[index], marks)
    for overlay, stream in overlay_streams:
        _apply_marks(stream, overlay.marks)
    _place_overlays(tunes, overlay_streams)
    for tune in tunes:
        for part in tune.parts:
            _number_measures(part)
    title = _name_parts(tunes)
    if isinstance(result, music21.stream.Opus):
        # Merge all scores into one
        if not tunes:
            raise ProcessingError("ABC produced an empty Opus.", "PROCESSING_FAILED")
        merged = music21.stream.Score()
        for s in tunes:
            for part in s.parts:
                merged.insert(0, part)  # every tune is a part of the same piece: all start at 0
        result = merged
    _set_title(result, title)

    try:
        xml_str = _hidden_rests_as_forward(music21.converter.toData(result, fmt="musicxml"))
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to export MusicXML", logger=logger), "PROCESSING_FAILED")

    return {"musicxml": xml_str, "warnings": []}


def validate_abc(abc_str: str) -> dict:
    """Validate an ABC notation string by attempting to parse it with music21.

    Returns:
        {"valid": bool, "errors": [...], "warnings": [...]}
    """
    _require_music21()

    import music21
    import music21.converter

    if not abc_str or not abc_str.strip():
        return {"valid": False, "errors": ["ABC string is empty."], "warnings": []}
    if len(abc_str) > MAX_ABC_CHARS:
        return {"valid": False, "errors": [_ABC_TOO_LONG], "warnings": []}

    # Checks music21 does not make: unknown keys and letters, overfull bars (with line numbers)
    errors, warnings = check_abc(abc_str)

    # Check for minimal required header fields
    lines = abc_str.strip().splitlines()
    has_x = any(l.startswith("X:") for l in lines)
    has_k = any(l.startswith("K:") for l in lines)
    has_t = any(l.startswith("T:") for l in lines)

    if not has_x:
        warnings.append("Missing X: (reference number) header — required by ABC standard.")
    if not has_t:
        warnings.append("Missing T: (title) header — recommended by ABC standard.")
    if not has_k:
        # K: can be the last header, but the standard requires it
        warnings.append("Missing K: (key) header — required to terminate the header block.")

    if errors:
        return {"valid": False, "errors": errors, "warnings": warnings}
    try:
        parse_abc(abc_str)
        return {"valid": True, "errors": [], "warnings": warnings}
    except Exception as e:
        return {"valid": False, "errors": [str(e)], "warnings": warnings}


def parse_abc(abc_str: str):
    """Parse ABC with music21 under the ABC 2.1 rules, unless the text declares its own version.

    The one entry point to music21's ABC reader: ``abc_to_musicxml``, ``validate_abc`` and
    ``apply_abc_edit`` (through ``abc_to_musicxml``) all read ABC the same way.
    """
    import music21.converter

    abc_str = _with_default_unit_length(abc_str)
    if not _DECLARED_VERSION.search(abc_str[:_VERSION_WINDOW]):
        abc_str = f"{ABC_VERSION_LINE}\n{abc_str}"
    return music21.converter.parseData(abc_str, format="abc")


def _with_default_unit_length(abc_str: str) -> str:
    """ABC 2.1 section 3.1.7: a tune header with neither L: nor M: means L:1/8; music21 rejects
    such a tune, so ``L:1/8`` is added before its K: line."""
    lines = abc_str.split("\n")
    out: list[str] = []
    seen: set[str] = set()
    in_header = True
    for line in lines:
        field = line[:2]
        if field == "X:":
            seen, in_header = set(), True
        elif in_header and field in ("L:", "M:"):
            seen.add(field)
        elif in_header and field == "K:":
            if not seen:
                out.append("L:1/8")
            in_header = False
        out.append(line)
    return "\n".join(out)


def _place_overlays(tunes: list, overlay_streams: list) -> None:
    """Put each overlay's notes into the bar it came from, as voices 1 (the bar), 2, 3, ..."""
    placed: list = []
    for overlay, stream in overlay_streams:
        parts = list(tunes[overlay.tune].parts) if overlay.tune < len(tunes) else []
        measures = _measures(parts[0]) if parts else []
        if overlay.bar >= len(measures):
            raise ProcessingError(
                f"The overlay (&) in bar {overlay.bar + 1} could not be placed.", "INVALID_INPUT"
            )
        _add_voice(measures[overlay.bar], stream, overlay.voice)
        placed.append(measures[overlay.bar])
    for measure in dict.fromkeys(placed):
        _end_voices_together(measure)
    for tune in tunes:
        for part in tune.parts:
            _join_overlay_ties(part)


_HIDDEN_REST = re.compile(r'<note print-object="no"[^>]*>(?:(?!</note>).)*?</note>', re.DOTALL)
_FORWARD_CHILD = re.compile(r"<(duration|voice|staff)>\s*([^<]*?)\s*</\1>")


def _hidden_rests_as_forward(xml: str) -> str:
    """music21 writes a hidden rest as ``<note print-object="no"><rest/>``; an ABC ``x`` is a gap,
    which MusicXML writes as ``<forward>`` (duration, voice and staff kept)."""

    def forward(match: re.Match) -> str:
        note = match.group(0)
        if "<rest" not in note or "<chord" in note:
            return note
        children = "".join(f"<{tag}>{value}</{tag}>" for tag, value in _FORWARD_CHILD.findall(note))
        return f"<forward>{children}</forward>"

    return _HIDDEN_REST.sub(forward, xml)


def _apply_marks(stream, marks) -> None:
    """Restore what music21 lost while parsing: gaps for ``x`` and ties on chords."""
    _hide_spacers(stream, marks.spacers)
    _tie_chords(stream, marks.chord_ties)
    _apply_fields(stream, marks.fields)
    _apply_clefs(stream, marks.clefs)
    _apply_transposition(stream, marks.transpose)


def _apply_clefs(stream, clefs: list) -> None:
    """Put each clef of the K: fields at the start of its bar, in place of music21's guess."""
    if not clefs:
        return
    part = _first_part(stream)
    # One bar without bar lines stays unbarred: barring it here would pad it to its meter.
    unbarred = not part.getElementsByClass("Measure") and all(bar == 0 for bar, _ in clefs)
    measures = [part] if unbarred else _measures(part)
    for bar, spec in clefs:
        if bar >= len(measures):
            continue
        measure = measures[bar]
        for found in list(measure.recurse().getElementsByClass("Clef")):
            if found.getOffsetInHierarchy(measure) == 0:
                found.activeSite.remove(found)
        measure.insert(0, _music21_clef(spec))


def _music21_clef(spec):
    from music21 import clef

    if spec.sign == "percussion":
        return clef.PercussionClef()
    if spec.sign == "none":
        return clef.NoClef()
    return clef.clefFromString(f"{spec.sign}{spec.line}", octaveShift=spec.octave)


def _apply_transposition(stream, semitones) -> None:
    """``transpose=N`` of the header: the part's written pitches sound N semitones away."""
    if not semitones:
        return
    import music21.instrument
    from music21 import interval

    part = _first_part(stream)
    instruments = list(part.recurse().getElementsByClass("Instrument"))
    if not instruments:
        instruments = [music21.instrument.Instrument()]
        part.insert(0, instruments[0])
    instruments[0].transposition = interval.Interval(semitones)


def _first_part(stream):
    return stream.parts[0] if hasattr(stream, "parts") and stream.parts else stream


def _apply_fields(stream, fields: list) -> None:
    """Put each meter, key and tempo change of the tune body into the bar it starts."""
    if not fields:
        return
    from music21 import abcFormat

    parts = list(stream.parts) if hasattr(stream, "parts") and stream.parts else [stream]
    measures = _measures(parts[0])
    for bar, name, value in fields:
        if bar >= len(measures):
            continue
        metadata = abcFormat.ABCMetadata(f"{name}:{value}")
        metadata.preParse()
        try:
            change = {
                "K": metadata.getKeySignatureObject,
                "M": metadata.getTimeSignatureObject,
                "Q": metadata.getMetronomeMarkObject,
            }[name]()
        except Exception:  # an unreadable field changes nothing, as in music21
            continue
        if change is None:
            continue
        measure = measures[bar]
        for found in list(measure.getElementsByClass(change.classes[0])):
            if measure.elementOffset(found) == 0:
                measure.remove(found)
        measure.insert(0, change)


def _tie_chords(stream, chord_ties: dict) -> None:
    """Tie the recorded notes of each chord to the same pitches in the next note or chord."""
    import music21.tie

    if not chord_ties:
        return
    chords = list(stream.recurse().getElementsByClass("Chord"))
    events = [e for e in stream.recurse().notes if not e.duration.isGrace]
    following = {id(event): after for event, after in zip(events, events[1:])}
    for index, tied in sorted(chord_ties.items()):
        if index >= len(chords):
            continue
        chord = chords[index]
        nxt = following.get(id(chord))
        for note_index in tied:
            if note_index >= len(chord.notes):
                continue
            note = chord.notes[note_index]
            note.tie = music21.tie.Tie("continue" if note.tie is not None and note.tie.type == "stop" else "start")
            if nxt is None:
                continue
            for target in (nxt.notes if nxt.isChord else [nxt]):
                if target.pitch.ps == note.pitch.ps:
                    if target.tie is None:
                        target.tie = music21.tie.Tie("stop")
                    elif target.tie.type == "start":
                        target.tie = music21.tie.Tie("continue")


def _hide_spacers(stream, indices) -> None:
    """Hide the rests that were invisible rests ``x`` (by position among the stream's rests):
    music21 writes a hidden rest as ``<forward>``, a gap, as MusicXML does."""
    if not indices:
        return
    rests = list(stream.recurse().getElementsByClass("Rest"))
    for index in indices:
        if index < len(rests):
            rests[index].style.hideObjectOnPrint = True


def _join_overlay_ties(part) -> None:
    """Each overlay was parsed alone, so a tie from the last note of an overlay voice lost its
    stop: give it to the same pitch at the start of that voice in the next bar."""
    import music21.tie

    previous: dict[str, object] = {}  # voice id -> its last note or chord in the previous bar
    for measure in part.getElementsByClass("Measure"):
        current: dict[str, object] = {}
        for voice in measure.voices:
            notes = [n for n in voice.notes if not n.duration.isGrace]
            if not notes or str(voice.id) == "1":
                continue
            last = previous.get(str(voice.id))
            if last is not None and notes[0].offset == 0:
                for note in last.notes if last.isChord else [last]:
                    if note.tie is None or note.tie.type not in ("start", "continue"):
                        continue
                    for target in notes[0].notes if notes[0].isChord else [notes[0]]:
                        if target.pitch.ps == note.pitch.ps and target.tie is None:
                            target.tie = music21.tie.Tie("stop")
                        elif target.pitch.ps == note.pitch.ps and target.tie.type == "start":
                            target.tie = music21.tie.Tie("continue")
            current[str(voice.id)] = notes[-1]
        previous = current


def _end_voices_together(measure) -> None:
    """music21 pads every voice to the full bar with visible rests when it writes MusicXML; pad
    the shorter voices to the longest one with hidden rests (written as ``<forward>``) and mark
    the rest of the bar as padding, so the bar keeps exactly the notes of the ABC."""
    import music21.note

    voices = list(measure.voices)
    longest = max(voice.highestTime for voice in voices)
    for voice in voices:
        if voice.highestTime < longest:
            gap = music21.note.Rest(quarterLength=longest - voice.highestTime)
            gap.style.hideObjectOnPrint = True
            voice.insert(voice.highestTime, gap)
    bar = measure.barDuration.quarterLength - measure.paddingLeft
    if longest < bar:
        measure.paddingRight = bar - longest


# musicxml_to_abc writes "T:<title> - <part name>"
_TITLE_SEPARATOR = " - "


def _name_parts(tunes: list) -> Optional[str]:
    """Name each tune's part from its T: header and give it a stable ID (P1, P2, ...); return
    the piece's title.

    "T:Hymn - Soprano" in every tune gives the title "Hymn" and parts "Soprano", ...; tunes
    without a shared title prefix are named by their whole T: (several tunes) or keep it as the
    title (one tune).
    """
    titles = [(_tune_title(tune) or "") for tune in tunes]
    split = [title.rpartition(_TITLE_SEPARATOR) for title in titles]
    shared = {head for head, separator, _ in split if separator}
    if len(shared) == 1 and all(separator for _, separator, _ in split):
        piece, names = shared.pop(), [name for _, _, name in split]
    elif len(tunes) > 1:
        piece, names = None, titles
    else:
        piece, names = titles[0] or None, [""]
    position = 0
    for tune, name in zip(tunes, names):
        for part in tune.parts:
            position += 1
            _identify(part, f"P{position}", name)
    return piece


def _identify(part, part_id: str, name: str) -> None:
    """music21 writes a part's score-part ID from its first instrument (a random one without)."""
    import music21.instrument

    instruments = list(part.recurse().getElementsByClass("Instrument"))
    if not instruments:
        instruments = [music21.instrument.Instrument()]
        part.insert(0, instruments[0])
    instruments[0].partId = part_id
    part.id = part_id
    if name:
        part.partName = name
        instruments[0].partName = name


def _tune_title(tune) -> Optional[str]:
    metadata = getattr(tune, "metadata", None)
    return getattr(metadata, "title", None) if metadata is not None else None


def _set_title(score, title: Optional[str]) -> None:
    import music21.metadata

    if score.metadata is None:
        score.metadata = music21.metadata.Metadata()
    score.metadata.title = title


def _number_measures(part) -> None:
    """Number the bars 1, 2, 3, ... or 0, 1, 2, ... when the first bar is a pickup (shorter than
    its meter). music21 numbers some fully barred tunes from 0."""
    measures = list(part.getElementsByClass("Measure"))
    if not measures:
        return
    first = 0 if _is_pickup(measures[0]) else 1
    for position, measure in enumerate(measures):
        measure.number = first + position


def _is_pickup(measure) -> bool:
    if measure.paddingLeft > 0:
        return True
    try:
        return measure.highestTime < measure.barDuration.quarterLength
    except Exception:  # no meter in force: nothing to compare with
        return False


def _measures(part) -> list:
    """The part's measures; music21 leaves a tune with fewer than two plain bar lines unbarred,
    so such a part is barred by its meter first."""
    if not part.getElementsByClass("Measure"):
        part.makeMeasures(inPlace=True)
    return list(part.getElementsByClass("Measure"))


def _add_voice(measure, stream, voice_number: int) -> None:
    import music21.stream

    if not measure.voices:
        first = music21.stream.Voice(id="1")
        for element in list(measure.notesAndRests):
            offset = measure.elementOffset(element)
            measure.remove(element)
            first.insert(offset, element)
        measure.insert(0, first)
    voice = music21.stream.Voice(id=str(voice_number))
    flat = stream.flatten()
    for element in flat.notesAndRests:
        voice.insert(flat.elementOffset(element), element)
    measure.insert(0, voice)


# ---------------------------------------------------------------------------
# ABC serialization helpers
# ---------------------------------------------------------------------------

# Map music21 step names to ABC note letters (case varies by octave — handled below)
_STEP_LETTERS = {"C": "C", "D": "D", "E": "E", "F": "F", "G": "G", "A": "A", "B": "B"}


class _Accidentals:
    """Tracks which letters are altered so naturals are written where ABC would otherwise
    apply the key signature or an earlier accidental in the bar.

    ABC 2.1 (and music21 under ``%abc-2.1``) carries an accidental to the letter in every
    octave; some readers carry it in its own octave only. A natural is written when either
    reading would alter the note, so the ABC means the same to both.
    """

    def __init__(self, key_sig=None):
        self.key = {}
        if key_sig is not None:
            self.key = {p.step: (p.alter or 0) for p in key_sig.alteredPitches}
        self.letter: dict[str, int] = {}
        self.octave: dict[tuple[str, int], int] = {}
        self.earlier: list[tuple[dict, dict]] = []  # other voices of the bar

    def set_key(self, key_sig) -> None:
        """A key change: later bars are read against the new signature."""
        self.key = {p.step: (p.alter or 0) for p in key_sig.alteredPitches}

    def new_bar(self) -> None:
        self.letter = {}
        self.octave = {}
        self.earlier = []

    def new_voice(self) -> None:
        """The next overlay voice of the bar: a fresh bar for this voice, but a natural is still
        written where a reader carrying accidentals across voices would alter the note."""
        self.earlier.append((self.letter, self.octave))
        self.letter = {}
        self.octave = {}

    def needs_natural(self, step: str, octave: int, alter: int) -> bool:
        """Record the note; True when alter 0 must be written as '='."""
        in_key = self.key.get(step, 0)
        readings = [self.letter.get(step, in_key), self.octave.get((step, octave), in_key)]
        for letter, by_octave in self.earlier:
            readings += [letter.get(step, in_key), by_octave.get((step, octave), in_key)]
        self.letter[step] = alter
        self.octave[(step, octave)] = alter
        return alter == 0 and any(reading != 0 for reading in readings)


def _pitch_to_abc(pitch, accidentals: Optional[_Accidentals] = None) -> str:
    """Convert a music21 Pitch to an ABC note token (without duration).

    ABC octave convention (standard v2.1 §4.1, also how music21 parses ABC):
        C D E F G A B  = C4..B4 (middle-C octave, uppercase)
        c d e f g a b  = C5..B5 (one octave above middle C, lowercase)
        c' d' ...      = C6..B6 (each apostrophe raises one more octave)
        C, D, ...      = C3..B3 (each comma lowers one more octave)
    """
    step = pitch.step          # 'C' .. 'B'
    octave = pitch.octave      # scientific octave (C4 = middle C)
    alter = pitch.alter or 0   # semitones: -1 = flat, 0 = natural, 1 = sharp

    # Accidental prefix
    if alter == 2:
        acc = "^^"
    elif alter == 1:
        acc = "^"
    elif alter == -1:
        acc = "_"
    elif alter == -2:
        acc = "__"
    else:
        acc = ""
        if accidentals is not None and accidentals.needs_natural(step, pitch.octave or 4, 0):
            acc = "="
    if accidentals is not None and alter != 0:
        accidentals.needs_natural(step, pitch.octave or 4, alter)

    # Note letter and octave modifiers (ABC standard v2.1 §4.1)
    # Uppercase C = middle C (C4); lowercase c = one octave above (C5).
    # C5 = c    C6 = c'   C7 = c''
    # C4 = C    C3 = C,   C2 = C,,
    if octave is None:
        octave = 4  # fallback

    if octave >= 5:
        letter = step.lower() + "'" * (octave - 5)
    else:  # octave <= 4
        letter = step.upper() + "," * (4 - octave)

    return acc + letter


def _duration_to_abc(quarter_length: float) -> str:
    """Convert a duration in quarter notes to an ABC duration string (with L:1/8 base).

    With L:1/8, one unit = one eighth note (0.5 quarter lengths).
    """
    if quarter_length <= 0:
        return "1"  # fallback — shouldn't happen

    units = Fraction(quarter_length * 2).limit_denominator(64)

    if units.denominator == 1:
        n = units.numerator
        return "" if n == 1 else str(n)
    else:
        return f"{units.numerator}/{units.denominator}"


# ABC 2.1 section 3.1.14 mode abbreviations that music21 reads back with the right signature
# (it reads B locrian, "K:B" plus "loc", as five sharps, so locrian is written by its signature).
_MODES = {"major": "", "ionian": "", "minor": "m", "aeolian": "aeo", "dorian": "dor",
          "phrygian": "phr", "lydian": "lyd", "mixolydian": "mix"}
_MAJOR_BY_SHARPS = {
    -7: "Cb", -6: "Gb", -5: "Db", -4: "Ab", -3: "Eb", -2: "Bb", -1: "F", 0: "C",
    1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F#", 7: "C#",
}


def _key_to_abc(key_sig) -> str:
    """Convert a music21 key.Key or key.KeySignature to an ABC K: value.

    A Key is written as its tonic and mode (``Ddor``); a mode ABC readers do not agree on, or a
    bare KeySignature, as the major key with the same signature.
    """
    import music21.key

    if isinstance(key_sig, music21.key.Key) and key_sig.mode in _MODES:
        tonic = key_sig.tonic.name.replace("-", "b")  # music21 uses - for flat
        return tonic + _MODES[key_sig.mode]
    if isinstance(key_sig, music21.key.KeySignature):
        return _MAJOR_BY_SHARPS.get(key_sig.sharps, "C")
    return "C"


def _note_to_abc_token(note_or_chord, accidentals: Optional[_Accidentals] = None) -> str:
    """Convert a music21 Note, Chord, or Rest to one or more ABC tokens."""
    import music21.note
    import music21.chord

    dur = _duration_to_abc(note_or_chord.quarterLength)

    if isinstance(note_or_chord, music21.note.Rest):
        # A hidden rest (MusicXML print-object="no") is ABC's invisible rest.
        return f"{'x' if note_or_chord.style.hideObjectOnPrint else 'z'}{dur}"

    if isinstance(note_or_chord, music21.chord.Chord):
        pitches = note_or_chord.pitches
        if not pitches:
            return f"z{dur}"
        tied = [_starts_tie(n) for n in note_or_chord.notes]
        if all(tied):  # the whole chord: [CE]4-
            inner = "".join(_pitch_to_abc(n.pitch, accidentals) for n in note_or_chord.notes)
            return f"[{inner}]{dur}-"
        inner = "".join(  # some notes only: [C-E]4
            _pitch_to_abc(n.pitch, accidentals) + ("-" if tie else "")
            for n, tie in zip(note_or_chord.notes, tied)
        )
        return f"[{inner}]{dur}"

    # Single note
    if isinstance(note_or_chord, music21.note.Note):
        return _pitch_to_abc(note_or_chord.pitch, accidentals) + dur + ("-" if _starts_tie(note_or_chord) else "")

    return f"z{dur}"  # unknown — treat as rest


def _starts_tie(note) -> bool:
    """A tie that starts (or continues) at this note is written ``-`` after it."""
    return note.tie is not None and note.tie.type in ("start", "continue")


def _part_to_abc_tune(part, tune_num: int, score, part_name: str) -> tuple[str, list[str]]:
    """Serialise one music21 Part to an ABC tune string.

    Returns:
        (tune_text, warnings)
    """
    import music21.tempo
    import music21.meter
    import music21.key
    import music21.note
    import music21.stream

    warnings: list[str] = []

    # --- Extract metadata from the part (or score if missing from part) ---
    title = _find_title(part, score)

    # Time signature
    time_sig = _first_element(part, "TimeSignature") or _first_element(score, "TimeSignature")
    if time_sig:
        m_field = f"{time_sig.numerator}/{time_sig.denominator}"
    else:
        m_field = "4/4"

    # Key signature
    key_sig = _first_element(part, ("Key", "KeySignature")) or _first_element(score, ("Key", "KeySignature"))
    k_field = _key_to_abc(key_sig) if key_sig else "C"
    accidentals = _Accidentals(key_sig)

    # Tempo
    tempo_mark = _first_element(part, "MetronomeMark") or _first_element(score, "MetronomeMark")
    q_field = _tempo_field(tempo_mark) or f"1/4={int(DEFAULT_QUARTER_BPM)}"
    bpm = (quarter_bpm(tempo_mark) if tempo_mark is not None else None) or DEFAULT_QUARTER_BPM

    # Clef and transposition, on the K: line (ABC 2.1 section 4.6)
    measures = list(part.getElementsByClass("Measure"))
    clef_text = _clef_text(_bar_start_clef(measures[0]) if measures else _first_element(part, "Clef"))
    k_line = " ".join(filter(None, [k_field, f"clef={clef_text}" if clef_text else "", _transpose_text(part)]))

    # --- Build header ---
    lines = [
        f"X:{tune_num}",
        f"T:{title} - {part_name}" if title else f"T:{part_name}",
        f"M:{m_field}",
        "L:1/8",
        f"Q:{q_field}",
        f"K:{k_line}",
    ]

    # --- Walk measures ---
    if not measures:
        # Try flat notes if no measures
        flat_notes = list(part.flatten().notesAndRests)
        if flat_notes:
            bar_tokens: list[str] = []
            for elem in flat_notes:
                bar_tokens.append(_note_to_abc_token(elem, accidentals))
            lines.append(" ".join(bar_tokens) + " |]")
        else:
            lines.append("z4 |]")  # empty part
    else:
        bar_lines: list[str] = []
        changes = _Changes(time_sig, key_sig, bpm, clef_text)
        for index, measure in enumerate(measures):
            accidentals.new_bar()
            fields = changes.fields(measure, accidentals) if index else []
            layers = [_layer_tokens(layer, accidentals, warnings, measure.number) for layer in _layers(measure)]
            layers = [layers[0]] + [layer for layer in layers[1:] if layer]
            if layers[0] or len(layers) > 1:
                music = " & ".join(" ".join(layer) or "x" for layer in layers)
            else:
                # Empty measure: a whole-measure rest of the meter in force
                music = f"z{_duration_to_abc(changes.bar_quarters)}"
            bar_lines.append(" ".join(fields + [music]))

        # Join with bar lines (repeats and endings included), wrap at 78 chars
        lead, separators = _bar_lines(measures, part)
        lines.append(_wrap_bars(bar_lines, separators, lead))

    return "\n".join(lines), warnings


def _layers(measure) -> list[list]:
    """The measure's voices as lists of notes and rests, voice 1 first; one list without voices.

    Notes outside any voice belong to the first voice.
    """
    voices = list(measure.voices)
    loose = list(measure.notesAndRests)
    if not voices:
        return [loose]
    layers = [list(voice.notesAndRests) for voice in voices]
    if loose:
        layers[0] = sorted(layers[0] + loose, key=lambda element: element.offset)
    return layers


def _layer_tokens(elements: list, accidentals: "_Accidentals", warnings: list[str], number) -> list[str]:
    """ABC tokens of one voice of a bar: a gap becomes an invisible rest ``x``; a note that
    starts before the previous one ends cannot be written in one voice and is left out with a
    warning."""
    if accidentals.letter or accidentals.octave:
        accidentals.new_voice()
    tokens: list[str] = []
    graces: list = []
    position = Fraction(0)
    for element in elements:
        if element.duration.isGrace:
            graces.append(element)
            continue
        offset = Fraction(element.offset).limit_denominator(1024)
        if offset < position:
            warnings.append(
                f"Measure {number}: overlapping notes in one voice cannot be written in ABC; "
                "the later ones were left out."
            )
            continue
        if offset > position:
            tokens.append("x" + _duration_to_abc(offset - position))
        tokens.append(_grace_group(graces, accidentals) + _note_to_abc_token(element, accidentals))
        graces = []
        position = offset + Fraction(element.quarterLength).limit_denominator(1024)
    if graces:
        warnings.append(
            f"Measure {number}: grace notes after the last note of a bar cannot be written in ABC "
            "and were left out."
        )
    return tokens


def _grace_group(graces: list, accidentals: "_Accidentals") -> str:
    """``{...}`` for the grace notes before a note (``{/...}`` when slashed), else ``""``."""
    if not graces:
        return ""
    import music21.duration

    tokens = []
    for grace in graces:
        shown = music21.duration.convertTypeToQuarterLength(grace.duration.type, grace.duration.dots)
        duration = _duration_to_abc(shown)
        if grace.isChord:
            tokens.append("[" + "".join(_pitch_to_abc(p, accidentals) for p in grace.pitches) + "]" + duration)
        else:
            tokens.append(_pitch_to_abc(grace.pitch, accidentals) + duration)
    slash = "/" if getattr(graces[0].duration, "slash", False) else ""
    return "{" + slash + "".join(tokens) + "}"


class _Changes:
    """Meter, key and tempo in force while a part is written; ``fields`` gives the inline fields
    (``[M:3/4]``, ``[K:D]``, ``[Q:1/4=60]``) for what a measure changes."""

    def __init__(self, time_sig, key_sig, bpm, clef_text: Optional[str] = None):
        self.meter = time_sig.ratioString if time_sig is not None else "4/4"
        self.bar_quarters = time_sig.barDuration.quarterLength if time_sig is not None else 4.0
        self.key = _key_to_abc(key_sig) if key_sig is not None else "C"
        self.bpm = bpm
        self.clef = clef_text

    def fields(self, measure, accidentals: "_Accidentals") -> list[str]:
        found = []
        time_sig = measure.timeSignature
        if time_sig is not None and time_sig.ratioString != self.meter:
            self.meter = time_sig.ratioString
            self.bar_quarters = time_sig.barDuration.quarterLength
            found.append(f"[M:{self.meter}]")
        key_sig = measure.keySignature
        if key_sig is not None and _key_to_abc(key_sig) != self.key:
            self.key = _key_to_abc(key_sig)
            accidentals.set_key(key_sig)
            found.append(f"[K:{self.key}]")
        for mark in measure.recurse().getElementsByClass("MetronomeMark"):
            bpm = quarter_bpm(mark)  # compared in quarter notes per minute, whatever the unit
            if bpm and bpm != self.bpm and (field := _tempo_field(mark)):
                self.bpm = bpm
                found.append(f"[Q:{field}]")
        # The last clef of the bar, written at its start (LossReport names a change inside a bar)
        clefs = list(measure.recurse().getElementsByClass("Clef"))
        text = _clef_text(clefs[-1]) if clefs else None
        if text and text != self.clef:
            self.clef = text
            found.append(f"[K:clef={text}]")
        return found


def _bar_start_clef(measure):
    """The clef at the start of a measure, or None."""
    for found in measure.recurse().getElementsByClass("Clef"):
        if found.getOffsetInHierarchy(measure) == 0:
            return found
    return None


def _clef_text(found) -> Optional[str]:
    """The ABC name of a music21 clef (``treble-8``); None for no clef or one ABC cannot write."""
    if found is None:
        return None
    return clef_name(found.sign, found.line, found.octaveChange)


def _transpose_text(part) -> str:
    """``transpose=N`` (semitones) for the part's first transposing instrument, else ""."""
    for found in part.recurse().getElementsByClass("Instrument"):
        if found.transposition is not None:
            semitones = found.transposition.semitones
            return f"transpose={semitones}" if semitones else ""
    return ""


def _bar_lines(measures: list, part) -> tuple[str, list[str]]:
    """The bar line before the first bar ("" or "|:") and after each bar: ``|``, ``|:``, ``:|``,
    ``::``, ``||`` or ``|]``, followed by the ending number where an ending (volta) starts."""
    endings = {}
    for bracket in part.spannerBundle.getByClass("RepeatBracket"):
        first = bracket.getFirst()
        if first is not None:
            endings[id(first)] = str(bracket.number).replace(" ", "")

    def starts_repeat(measure) -> bool:
        return getattr(measure.leftBarline, "direction", None) == "start"

    def ends_repeat(measure) -> bool:
        return getattr(measure.rightBarline, "direction", None) == "end"

    lead = "|:" if measures and starts_repeat(measures[0]) else ""
    separators = []
    for index, measure in enumerate(measures):
        following = measures[index + 1] if index + 1 < len(measures) else None
        end, start = ends_repeat(measure), following is not None and starts_repeat(following)
        if end and start:
            line = "::"
        elif end:
            line = ":|"
        elif start:
            line = "|:"
        elif following is None:
            line = "|]"
        elif getattr(measure.rightBarline, "type", None) in ("light-light", "double"):
            line = "||"
        else:
            line = "|"
        if following is not None and id(following) in endings:
            line += endings[id(following)]
        separators.append(line)
    return lead, separators


def _wrap_bars(bars: list[str], separators: Optional[list[str]] = None, lead: str = "", line_width: int = 78) -> str:
    """Join measure tokens with their bar lines, wrapping long lines."""
    if not bars:
        return "|]"
    if separators is None:
        separators = ["|"] * (len(bars) - 1) + ["|]"]

    result_lines: list[str] = []
    current = lead + " " if lead else ""

    for bar, separator in zip(bars, separators):
        segment = f"{bar} {separator}"
        if current.strip() and len(current) + len(segment) + 1 > line_width:
            result_lines.append(current.rstrip())
            current = segment + " "
        else:
            current += segment + " "

    if current.strip():
        result_lines.append(current.rstrip())

    return "\n".join(result_lines)


def _tempo_field(mark) -> Optional[str]:
    """A MetronomeMark as the value of ABC ``Q:``: its shown number with its beat unit as a
    fraction of a whole note (dotted quarter = 60 is ``3/8=60``), else its sounding tempo (a bare
    ``<sound tempo>``, which is how a measure range carries the tempo into its first bar) per
    quarter note. None for a mark without a number (text only)."""
    if mark is None:
        return None
    number = getattr(mark, "number", None)
    if number and not getattr(mark, "numberImplicit", False):
        unit = Fraction(mark.referent.quarterLength).limit_denominator(64) / 4
        return f"{unit.numerator}/{unit.denominator}={_bpm_text(number)}"
    bpm = quarter_bpm(mark)
    return f"1/4={_bpm_text(bpm)}" if bpm else None


def _bpm_text(value: float) -> str:
    return str(int(round(value)))


def _find_title(part, score) -> str:
    """Extract score title from metadata: the work title, else the movement title (music21
    reads its own MusicXML title back as the movement title only)."""
    import music21.metadata

    for container in (score, part):
        md = container.getElementsByClass(music21.metadata.Metadata)
        if md:
            m = md[0]
            title = m.title or m.movementName
            if title:
                return str(title)

    return ""


def _first_element(stream, class_names):
    """Return the first element of a class (or tuple of class names) from a stream."""
    if isinstance(class_names, str):
        class_names = (class_names,)
    for cls_name in class_names:
        try:
            elements = list(stream.recurse().getElementsByClass(cls_name))
            if elements:
                return elements[0]
        except Exception:
            pass
    return None


def health_check() -> dict:
    """Run a smoke test to verify all runtime dependencies are working.

    Returns:
        {
            "status": "ok" | "degraded",
            "checks": {
                "music21": {"ok": bool, "version": str | None, "error": str | None},
                "round_trip": {"ok": bool, "error": str | None},
            },
            "summary": "human-readable status string",
        }
    """
    result: dict = {"status": "ok", "checks": {}, "summary": ""}

    # Check music21 availability
    try:
        import music21
        result["checks"]["music21"] = {"ok": True, "version": music21.__version__}
    except ImportError as e:
        result["checks"]["music21"] = {"ok": False, "version": None, "error": str(e)}
        result["status"] = "degraded"

    # Round-trip smoke test: MusicXML → ABC → MusicXML
    if result["status"] == "ok":
        try:
            abc_result = musicxml_to_abc(_SMOKE_MUSICXML)
            abc_text = abc_result.get("abc", "")
            if not abc_text:
                raise ValueError("musicxml_to_abc returned empty ABC")
            mx_result = abc_to_musicxml(abc_text)
            if not mx_result.get("musicxml") or "<score-partwise" not in mx_result["musicxml"]:
                raise ValueError("abc_to_musicxml returned invalid MusicXML")
            difference = _first_difference(_SMOKE_MUSICXML, mx_result["musicxml"])
            if difference:
                raise ValueError(f"the round trip changed the music: {difference}")
            result["checks"]["round_trip"] = {"ok": True}
        except Exception as e:
            result["checks"]["round_trip"] = {"ok": False, "error": str(e)}
            result["status"] = "degraded"

    if result["status"] == "ok":
        version = result["checks"]["music21"]["version"]
        result["summary"] = (
            f"All systems operational. music21 {version} and the custom ABC serializer "
            "are working correctly."
        )
    else:
        issues = [
            f"{k}: {v.get('error', 'failed')}"
            for k, v in result["checks"].items()
            if not v.get("ok")
        ]
        result["summary"] = "Server is degraded: " + "; ".join(issues)

    return result


_SMOKE_MUSICXML = """\
<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Test</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <key><fifths>-3</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      <note>
        <pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>
        <duration>4</duration><type>quarter</type><accidental>sharp</accidental>
      </note>
      <note>
        <pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>
        <duration>4</duration><type>quarter</type>
      </note>
      <note>
        <pitch><step>B</step><octave>4</octave></pitch>
        <duration>8</duration><tie type="start"/><type>half</type><accidental>natural</accidental>
        <notations><tied type="start"/></notations>
      </note>
    </measure>
    <measure number="2">
      <note>
        <pitch><step>B</step><octave>4</octave></pitch>
        <duration>8</duration><tie type="stop"/><type>half</type>
        <notations><tied type="stop"/></notations>
      </note>
      <note>
        <pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch>
        <duration>8</duration><type>half</type>
      </note>
    </measure>
  </part>
</score-partwise>"""


def _notes_by_measure(musicxml_str: str) -> list[list[tuple]]:
    """Per measure: (pitch or "rest", quarter length, tie) of each note, for the smoke check."""
    from music21 import converter

    part = converter.parseData(musicxml_str, format="musicxml").parts[0]
    return [
        [
            (
                " ".join(p.nameWithOctave for p in getattr(n, "pitches", ())) or "rest",
                float(n.quarterLength),
                n.tie.type if n.tie is not None else None,
            )
            for n in measure.recurse().notesAndRests
            if not n.style.hideObjectOnPrint
        ]
        for measure in part.getElementsByClass("Measure")
    ]


def _first_difference(expected: str, actual: str) -> str | None:
    """The first measure whose notes differ between two scores, described; None when equal."""
    before, after = _notes_by_measure(expected), _notes_by_measure(actual)
    if len(before) != len(after):
        return f"{len(before)} measures became {len(after)}"
    for number, (old, new) in enumerate(zip(before, after), 1):
        if old != new:
            return f"measure {number} had {old}, now {new}"
    return None


def _require_music21():
    """Raise ProcessingError if music21 is not importable."""
    try:
        import music21  # noqa: F401
    except ImportError as e:
        raise ProcessingError(f"music21 is not available: {e}", "PROCESSING_FAILED")
