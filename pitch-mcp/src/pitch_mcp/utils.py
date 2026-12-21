"""
Input validation and music theory helpers for pitch-mcp.

No MCP SDK imports and no business logic here.
"""

import copy
import logging
import math
import os
import wave
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO, Mapping, Optional, Union

from sheet_music_mcp_core.errors import ProcessingError, public_message
from sheet_music_mcp_core.parts import PartInfo, music21_part_infos, resolve_part
from sheet_music_mcp_core.repeats import check_played_length
from sheet_music_mcp_core.sounding import sounding_pitches
from sheet_music_mcp_core.tempos import tempo_map

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Input validation
# ---------------------------------------------------------------------------

AUDIO_NOT_FOUND = "audio_path: file not found"
AUDIO_UNREADABLE = "audio_path: the file could not be read"

# A recording: its path, or the file already open in binary mode.
AudioSource = Union[str, "os.PathLike[str]", BinaryIO]


def validate_audio_path(path: str) -> tuple[bool, str]:
    """Return (True, '') if path is a readable 16-bit PCM WAV file, else (False, reason).

    The format is read from the file's header, not its extension: a renamed MP3
    or a 24-bit WAV is rejected here rather than failing or misreading later.
    The reason names the parameter only, never the path or the operating system's text; that
    detail is logged at warning level. The server checks the file it opened with
    ``validate_audio_source`` instead, so the name is not opened twice.
    """
    if not path or not path.strip():
        return False, "audio_path is empty."
    p = Path(path)
    if not p.is_file():
        logger.warning("Audio file not found: %s", path)
        return False, AUDIO_NOT_FOUND
    return validate_audio_source(p)


def validate_audio_source(source: AudioSource) -> tuple[bool, str]:
    """``validate_audio_path`` for a path or an open binary file: the WAV header check alone.

    An open file is read from its start and left at its start.
    """
    try:
        problem = _wav_format_problem(source)
    except OSError as exc:
        logger.warning("Audio file %s could not be read: %s", getattr(source, "name", source), exc)
        return False, AUDIO_UNREADABLE
    if problem:
        return False, f"Unsupported audio format: {problem}. Only WAV (16-bit PCM) is supported."
    return True, ""


def _wav_format_problem(source: AudioSource) -> str:
    """Describe why the file is not 16-bit PCM WAV, or return '' when it is.

    Raises OSError when the file cannot be read at all.
    """
    try:
        with _rewound(source) as opened, wave.open(opened, "rb") as wav:
            width = wav.getsampwidth()
    except (wave.Error, EOFError) as exc:
        return f"not a PCM WAV file ({exc})"
    if width != 2:
        return f"{8 * width}-bit PCM"
    return ""


@contextmanager
def _rewound(source: AudioSource):
    """A path as a string, or an open file at its start that is rewound again afterwards."""
    if not hasattr(source, "read"):
        yield os.fspath(source)
        return
    source.seek(0)
    try:
        yield source
    finally:
        source.seek(0)


MAX_AUDIO_BYTES_ENV = "PITCH_MAX_AUDIO_BYTES"
MAX_AUDIO_SECONDS_ENV = "PITCH_MAX_AUDIO_SECONDS"
DEFAULT_MAX_AUDIO_BYTES = 200 * 1024 * 1024
DEFAULT_MAX_AUDIO_SECONDS = 30 * 60


def max_audio_bytes(environ: Optional[Mapping[str, str]] = None) -> int:
    """``PITCH_MAX_AUDIO_BYTES``: the largest recording ``analyze_recording`` reads, in bytes.

    200 MiB when unset or empty. Anything that is not a whole number above 0 logs a warning and
    gives the default too, so a typo never lifts the limit.
    """
    raw = _limit_text(MAX_AUDIO_BYTES_ENV, environ)
    if not raw:
        return DEFAULT_MAX_AUDIO_BYTES
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if value <= 0:
        logger.warning(
            "%s=%r is not a whole number of bytes above 0; using the default %d.",
            MAX_AUDIO_BYTES_ENV, raw, DEFAULT_MAX_AUDIO_BYTES,
        )
        return DEFAULT_MAX_AUDIO_BYTES
    return value


def max_audio_seconds(environ: Optional[Mapping[str, str]] = None) -> float:
    """``PITCH_MAX_AUDIO_SECONDS``: the longest recording ``analyze_recording`` reads.

    30 minutes when unset or empty; fractions are allowed. Anything that is not a finite number
    above 0 logs a warning and gives the default too.
    """
    raw = _limit_text(MAX_AUDIO_SECONDS_ENV, environ)
    if not raw:
        return DEFAULT_MAX_AUDIO_SECONDS
    try:
        value = float(raw)
    except ValueError:
        value = math.nan
    if not math.isfinite(value) or value <= 0:
        logger.warning(
            "%s=%r is not a number of seconds above 0; using the default %d.",
            MAX_AUDIO_SECONDS_ENV, raw, DEFAULT_MAX_AUDIO_SECONDS,
        )
        return DEFAULT_MAX_AUDIO_SECONDS
    return value


def _limit_text(name: str, environ: Optional[Mapping[str, str]]) -> str:
    environ = os.environ if environ is None else environ
    return environ.get(name, "").strip()


def check_audio_limits(source: AudioSource, environ: Optional[Mapping[str, str]] = None) -> None:
    """Refuse a recording over ``max_audio_bytes()`` or ``max_audio_seconds()``.

    ``source`` is a path or an open binary file of a 16-bit PCM WAV (already checked by
    ``validate_audio_path``). The size comes from ``stat``, the duration from the WAV header; no
    sample is read. Raises ProcessingError FILE_TOO_LARGE with the limit and the variable that
    sets it, never the path. An open file is left at its start.
    """
    limit = max_audio_bytes(environ)
    if _audio_size(source) > limit:
        raise ProcessingError(
            f"audio_path is larger than the limit of {limit} bytes",
            "FILE_TOO_LARGE",
            hint=f"Use a shorter recording, or raise {MAX_AUDIO_BYTES_ENV} in the server configuration.",
        )
    seconds = max_audio_seconds(environ)
    if _audio_seconds(source) > seconds:
        raise ProcessingError(
            f"audio_path is longer than the limit of {seconds:g} seconds",
            "FILE_TOO_LARGE",
            hint=f"Use a shorter recording, or raise {MAX_AUDIO_SECONDS_ENV} in the server configuration.",
        )


def _audio_size(source: AudioSource) -> int:
    if hasattr(source, "fileno"):
        return os.fstat(source.fileno()).st_size
    return os.stat(source).st_size


def _audio_seconds(source: AudioSource) -> float:
    with _rewound(source) as opened, wave.open(opened, "rb") as wav:
        rate = wav.getframerate()
        frames = wav.getnframes()
    return frames / rate if rate > 0 else 0.0


def validate_musicxml(musicxml: str) -> tuple[bool, str]:
    """Return (True, '') if the string looks like MusicXML, else (False, reason)."""
    if not musicxml or not musicxml.strip():
        return False, "MusicXML string is empty."
    if "<score-partwise" not in musicxml and "<score-timewise" not in musicxml:
        return False, (
            "Input does not appear to be MusicXML: "
            "no <score-partwise> or <score-timewise> root element found."
        )
    return True, ""


def validate_session_id(session_id: str) -> tuple[bool, str]:
    """Return (True, '') if session_id is a non-empty string."""
    if not session_id or not session_id.strip():
        return False, "session_id is empty."
    return True, ""


# ---------------------------------------------------------------------------
# Music theory helpers
# ---------------------------------------------------------------------------

def hz_to_note(hz: float) -> tuple[str, int]:
    """Convert a frequency in Hz to (note_name, cents_deviation).

    Returns:
        ('A4', 0)  — A4 at exactly 440 Hz
        ('A4', 12) — 12 cents sharp of A4 (between A4 and A#4)
        ('A4', -12) — 12 cents flat of A4

    Raises:
        ValueError: if hz <= 0.
    """
    if hz <= 0:
        raise ValueError(f"Frequency must be positive, got {hz}")

    # MIDI note number (continuous, fractional)
    midi_float = 69.0 + 12.0 * math.log2(hz / 440.0)
    nearest_midi = round(midi_float)
    cents_dev = round((midi_float - nearest_midi) * 100)

    # Convert MIDI integer to note name
    note_name = _midi_to_note_name(nearest_midi)
    return note_name, cents_dev


def note_name_to_hz(note_name: str) -> float:
    """Convert a note name like 'A4' or 'C#5' to its frequency in Hz."""
    midi = _note_name_to_midi(note_name)
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def classify_accuracy(cents: int, threshold: int = 25) -> str:
    """Return 'on_pitch', 'sharp', or 'flat' based on cents deviation."""
    if abs(cents) <= threshold:
        return "on_pitch"
    elif cents > threshold:
        return "sharp"
    else:
        return "flat"


# ---------------------------------------------------------------------------
# Note sequence extraction from MusicXML
# ---------------------------------------------------------------------------

def extract_note_sequence(musicxml_str: str, part_id: str) -> list[dict]:
    """Extract notes from one part as a time-stamped sequence; see extract_part_notes."""
    return extract_part_notes(musicxml_str, part_id)[1]


def extract_part_notes(
    musicxml_str: str, part_id: str, voice: Optional[str] = None
) -> tuple[PartInfo, list[dict]]:
    """Resolve one part and extract the notes a singer sings, as a time-stamped sequence.

    The sequence follows the performance (PIT-8): repeats and endings are expanded (measures keep
    their printed numbers, so a repeated bar appears twice), only one voice of a part written in
    several voices is kept, grace notes are left out (they take no time), tied notes are one note,
    and pitches are sounding pitches (a tenor in treble clef with an octave ``<transpose>``
    sounds an octave lower; core ``sounding``). A chord gives its highest pitch.

    Args:
        musicxml_str: MusicXML document as a string.
        part_id: The part to extract: ID, name or voice (e.g. 'P1', 'Soprano', 'S'). Parts are
            selected by position against stable MusicXML part IDs, never music21's part.id.
        voice: The MusicXML voice to keep where a measure has several, e.g. "2"; default the
            first voice of each such measure (usually the upper line).

    Returns:
        (PartInfo of the resolved part, list of dicts):
            {
                "note_name": "G4",
                "freq_hz": 392.0,
                "start_sec": 0.0,
                "end_sec": 0.5,
                "measure": 1,
                "beat": 1.0,
                "midi": 67,
            }

    Raises:
        ValueError: if the score cannot be parsed or has no parts.
        PartSelectionError: if part_id matches no part, or several (INVALID_PARAMETER, choices).
    """
    try:
        import music21
        import music21.converter
        import music21.note
        import music21.tempo
    except ImportError as e:
        raise RuntimeError(f"music21 is not available: {e}")

    try:
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except Exception as e:
        raise ValueError(public_message(e, "Failed to parse MusicXML", logger=logger))

    all_parts = list(score.parts)
    if not all_parts:
        raise ValueError("No parts found in score.")

    infos = music21_part_infos(all_parts)
    chosen = resolve_part(part_id, infos)
    position, info = next((i, inf) for i, inf in enumerate(infos) if inf.id == chosen)

    score = _expand_repeats(score, musicxml_str)
    part = _one_voice(score.parts[position], voice)

    # Build a MetronomeMap so we can convert offsets to seconds
    metronome_map = _build_metronome_map(score)

    result: list[dict] = []
    # A tied note is one sung note: stripTies merges each chain into its first note (PIT-2).
    for elem in part.stripTies().flatten().notes:
        if elem.duration.isGrace:
            continue
        pitches = sounding_pitches(elem)
        if not pitches:
            continue
        pitch = max(pitches, key=lambda p: p.ps)  # a chord: its highest (melody) pitch

        offset_ql = float(elem.offset)  # offset in quarter lengths from score start
        dur_ql = float(elem.quarterLength)

        start_sec = _offset_to_seconds(offset_ql, metronome_map)
        end_sec = _offset_to_seconds(offset_ql + dur_ql, metronome_map)

        midi = round(pitch.midi)
        note_name = f"{pitch.name}{pitch.octave}"
        freq_hz = 440.0 * (2.0 ** ((midi - 69) / 12.0))

        # Find measure and beat
        measure_num, beat = _offset_to_measure_beat(elem, part)

        result.append(
            {
                "note_name": note_name,
                "freq_hz": round(freq_hz, 2),
                "start_sec": round(start_sec, 4),
                "end_sec": round(end_sec, 4),
                "measure": measure_num,
                "beat": beat,
                "midi": midi,
            }
        )

    return info, result


def _expand_repeats(score, musicxml_str: str):
    """The score with its repeats and endings written out, or unchanged when it has none.

    music21 refuses repeats it cannot resolve (a backward repeat without its pair across parts,
    for instance), and some scores would play for ever (the core's ``check_played_length``, which
    reads ``musicxml_str``); the score is then used as written and a warning is logged, so the
    take is graded against the bars as printed rather than failing.
    """
    has_repeats = any(True for _ in score.recurse().getElementsByClass("Repeat")) or any(
        True for _ in score.recurse().getElementsByClass("RepeatBracket")
    )
    if not has_repeats:
        return score
    try:
        check_played_length(musicxml_str)
        return score.expandRepeats()
    except Exception as e:  # music21 raises its own ExpanderException and others
        logger.warning("Could not expand the repeats (%s); using the score as written.", e)
        return score


def _one_voice(part, voice: Optional[str]):
    """``part`` with one voice per measure: ``voice`` where a measure has it, else the first."""
    measures = list(part.getElementsByClass("Measure"))
    if not any(len(m.voices) > 1 for m in measures):
        return part
    part = copy.deepcopy(part)
    for measure in part.getElementsByClass("Measure"):
        voices = list(measure.voices)
        if len(voices) <= 1:
            continue
        keep = next((v for v in voices if str(v.id) == str(voice)), voices[0]) if voice else voices[0]
        for v in voices:
            if v is not keep:
                measure.remove(v)
    return part


# ---------------------------------------------------------------------------
# Private helpers
# ---------------------------------------------------------------------------

_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def _midi_to_note_name(midi: int) -> str:
    """Convert MIDI integer (e.g. 69) to note name (e.g. 'A4')."""
    octave = (midi // 12) - 1
    name = _NOTE_NAMES[midi % 12]
    return f"{name}{octave}"


def _note_name_to_midi(note_name: str) -> int:
    """Convert a note name like 'A4' or 'C#5' to a MIDI integer."""
    # Parse note name: letter + optional accidental + octave
    name = note_name.strip()
    if len(name) < 2:
        raise ValueError(f"Invalid note name: {note_name!r}")

    if len(name) >= 3 and name[1] in ("#", "b"):
        step = name[:2]
        octave = int(name[2:])
    else:
        step = name[0]
        octave = int(name[1:])

    step_map = {
        "C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3,
        "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8,
        "A": 9, "A#": 10, "Bb": 10, "B": 11,
    }
    if step not in step_map:
        raise ValueError(f"Unknown note step: {step!r} in {note_name!r}")

    return (octave + 1) * 12 + step_map[step]


def extract_nominal_tempo_bpm(musicxml_str: str) -> float:
    """Return the score's tempo at the start of the piece, in quarter notes per minute.

    Falls back to 120 BPM if no metronome mark is present, matching
    `_build_metronome_map`'s own default.
    """
    try:
        import music21.converter
    except ImportError as e:
        raise RuntimeError(f"music21 is not available: {e}")

    score = music21.converter.parseData(musicxml_str, format="musicxml")
    metronome_map = _build_metronome_map(score)
    sec_per_ql = metronome_map[0][1]
    return 60.0 / sec_per_ql


def _build_metronome_map(score) -> list[tuple[float, float]]:
    """A list of (offset_ql, seconds_per_ql) pairs for the tempo changes, sorted by offset.

    The tempo comes from the core tempo map in quarter notes per minute (PIT-5): a mark counts
    its beat unit (dotted quarter = 60 is 90 quarters per minute), a bare ``<sound tempo>`` (also
    what select_measures carries into a cut score) is already in quarters, and a score without a
    usable mark runs at 120.
    """
    return [(offset, 60.0 / bpm) for offset, bpm in tempo_map(score)]


def _offset_to_seconds(offset_ql: float, metronome_map: list[tuple[float, float]]) -> float:
    """Convert a score offset in quarter lengths to wall-clock seconds."""
    # Find the last tempo change at or before offset_ql
    seconds = 0.0
    prev_offset = 0.0
    prev_sec_per_ql = metronome_map[0][1] if metronome_map else 0.5

    for i, (map_offset, sec_per_ql) in enumerate(metronome_map):
        if map_offset >= offset_ql:
            break
        # Accumulate time from prev_offset to map_offset at prev_sec_per_ql
        seconds += (map_offset - prev_offset) * prev_sec_per_ql
        prev_offset = map_offset
        prev_sec_per_ql = sec_per_ql

    seconds += (offset_ql - prev_offset) * prev_sec_per_ql
    return seconds


def _offset_to_measure_beat(elem, part) -> tuple[int, float]:
    """Return (measure_number, beat) for an element within a part."""
    try:
        site = elem.getContextByClass("Measure")
        if site is not None:
            return int(site.number), float(elem.beat)
    except Exception:
        pass
    return 1, 1.0
