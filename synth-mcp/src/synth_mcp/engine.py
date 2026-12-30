"""
Core synthesis engine for synth-mcp.

No MCP SDK imports here — this module is independently unit-testable.

Pipeline:
    MusicXML string
        → parse_parts()       → list of part metadata dicts
        → resolve_part_ids()  → stable part IDs for the requested parts (ID, name or voice)
        → extract_midi()      → MIDI bytes (practice options: practice.py)
        → synthesize_midi()   → WAV file at output_path, returns duration (seconds)
"""

import copy
import logging
import os
import tempfile
import wave
from pathlib import Path
from typing import Optional

from sheet_music_mcp_core.errors import ProcessingError, public_message  # re-exported for server.py
from sheet_music_mcp_core.measures import select_measures
from sheet_music_mcp_core.parts import music21_part_infos, resolve_parts
from sheet_music_mcp_core.repeats import check_played_length
from sheet_music_mcp_core.sounding import sounding_pitches

from .repeats import align_repeats, check_aligned
from .practice import (
    MUSIC_MARKER,
    add_clicks,
    count_in_quarters,
    ensure_start_tempo,
    expand_repeats,
    has_repeats,
    is_percussion,
    repeat_music,
    resolve_gains,
    scale_tempo,
    tune_midi,
    validate_options,
    written_order,
)

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Step 1 — parse parts
# ---------------------------------------------------------------------------

def parse_parts(musicxml_str: str) -> list[dict]:
    """Parse a MusicXML string and return metadata for each voice part.

    Part IDs are the MusicXML score-part ids (docs/conventions.md, Part Selection), never
    music21's part.id.

    Returns:
        List of dicts: [{"id": "P1", "name": "Soprano", "measure_count": 32}, ...]

    Raises:
        ProcessingError: on parse failure or empty score.
    """
    try:
        import music21.converter  # noqa: F401 — verify availability
    except ImportError as e:
        raise ProcessingError(f"music21 is not available: {e}", "PROCESSING_FAILED")

    try:
        import music21
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML", logger=logger), "INVALID_INPUT")

    parts = list(score.parts)
    if not parts:
        raise ProcessingError(
            "No parts found in score. Verify the MusicXML contains <part> elements.",
            "INVALID_INPUT",
        )

    result = []
    for part, info in zip(parts, music21_part_infos(parts)):
        measure_count = len(list(part.getElementsByClass("Measure")))
        result.append(
            {
                "id": info.id,
                "name": info.name or info.id,
                "measure_count": measure_count,
            }
        )

    return result


def resolve_part_ids(musicxml_str: str, requested: list[str]) -> list[str]:
    """Return the stable IDs of the parts matching ``requested`` (IDs, names or voices).

    Raises:
        ProcessingError: on parse failure; PartSelectionError (INVALID_PARAMETER, with choices)
        when a request matches no part.
    """
    try:
        import music21
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except ImportError as e:
        raise ProcessingError(f"music21 is not available: {e}", "PROCESSING_FAILED")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML", logger=logger), "INVALID_INPUT")

    return resolve_parts(requested, music21_part_infos(score.parts))


# ---------------------------------------------------------------------------
# Step 2 — extract MIDI
# ---------------------------------------------------------------------------

def extract_midi(
    musicxml_str: str,
    part_ids: Optional[list[str]],
    tempo_factor: float,
    *,
    measures=None,
    repeat: int = 1,
    count_in_bars: int = 0,
    metronome: bool = False,
    timbre: str = "score",
    part_gains: Optional[dict] = None,
    preset: Optional[str] = None,
    focus_part: Optional[str] = None,
) -> bytes:
    """Export selected parts of a MusicXML score to MIDI bytes.

    Args:
        musicxml_str: MusicXML document as a string.
        part_ids: Parts to include (IDs, names or voices, see resolve_part_ids); None means all.
        tempo_factor: Tempo multiplier applied to all MetronomeMarks (0.25–4.0).
        measures: Inclusive [start, end] printed measure numbers; None means the whole score.
        repeat: Play the selected music this many times (1–20).
        count_in_bars: Bars of clicks before the music (0–4).
        metronome: Clicks on every beat of the music too.
        timbre: "score" (the score's instruments), "piano", "choir" or "organ".
        part_gains: Part (ID, name or voice) → gain 0.0–2.0, sent as CC7.
        preset: "learning", "karaoke" or "equal": base gains around ``focus_part``.
        focus_part: The part a learning or karaoke preset is for.

    Every practice option at its default gives the same MIDI as before (docs/conventions.md,
    Practice Audio).

    Returns:
        Raw MIDI file bytes.

    Raises:
        ProcessingError: on parse error, unknown part, invalid option, or MIDI export failure.
    """
    try:
        import music21
        import music21.converter
        import music21.midi.translate
        import music21.stream
    except ImportError as e:
        raise ProcessingError(f"music21 is not available: {e}", "PROCESSING_FAILED")

    program = validate_options(repeat, count_in_bars, metronome, timbre)
    # Cut the bars before music21 sees the score (docs/conventions.md, Measure Ranges).
    musicxml_str = select_measures(musicxml_str, measures)
    # Repeats belong to the whole score: give every part those of the first part that has any.
    musicxml_str = align_repeats(musicxml_str)
    if measures is None:
        check_played_length(musicxml_str)  # a cut plays its bars once, whatever its repeats say

    try:
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML", logger=logger), "INVALID_INPUT")

    all_parts = list(score.parts)
    if not all_parts:
        raise ProcessingError("No parts found in score", "INVALID_INPUT")

    # Select by position against the stable part IDs, never by music21's part.id
    infos = music21_part_infos(all_parts)
    if part_ids is not None:
        if not part_ids:
            # An empty selection would render silence and report success (SYN-5).
            raise ProcessingError(
                "parts is empty: select at least one part.",
                "INVALID_PARAMETER",
                hint="Leave parts out to play every part, or pass part IDs, names or voices.",
                choices=[f"{info.name} ({info.id})" if info.name else info.id for info in infos],
            )
        wanted = set(resolve_parts(part_ids, infos))
        chosen = [(p, info) for p, info in zip(all_parts, infos) if info.id in wanted]
    else:
        chosen = list(zip(all_parts, infos))
    selected = [p for p, _ in chosen]

    gains = resolve_gains([info for _, info in chosen], part_gains, preset, focus_part)

    # Build a new score from deep-copied parts so we don't mutate the original
    new_score = music21.stream.Score()
    for part in selected:
        new_score.append(copy.deepcopy(part))
    for part in new_score.parts:
        drop_chord_symbols(part)
        to_sounding_pitch(part)
    if measures is not None:
        # A cut plays its bars once, as written: it may split a repeat or keep a jump without
        # its target (docs/conventions.md, Measure Ranges).
        written_order(new_score)

    # The first part gets the whole score's tempo map: marks are often written in the top part
    # only, and music21's export keeps only those it meets in ascending order (SYN-4).
    _carry_over_tempo_marks(score, new_score)
    ensure_start_tempo(new_score)

    # Practice steps (practice.py); each is a no-op at its default.
    # Clicks follow the bars as played, and repeat copies the bars as played: copies of
    # unexpanded volta endings would confuse music21's own expansion at export. Written repeats
    # are expanded here whenever there are any, so parts that would play different bars are an
    # error, not a track out of step (SYN-10).
    if count_in_bars or metronome or repeat > 1 or has_repeats(new_score):
        before = [float(part.highestTime) for part in new_score.parts]
        new_score = expand_repeats(new_score)
        check_aligned(before, [float(part.highestTime) for part in new_score.parts])
    repeat_music(new_score, repeat)
    scale_tempo(new_score, tempo_factor)
    music_start = count_in_quarters(new_score, count_in_bars)
    clicks = add_clicks(new_score, count_in_bars, metronome)

    try:
        midi_file = music21.midi.translate.streamToMidiFile(new_score)
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to export MIDI", logger=logger), "PROCESSING_FAILED")

    if gains is not None or program is not None or clicks:
        tune_midi(
            midi_file,
            percussion=[is_percussion(p) for p in selected],
            gains=gains,
            program=program,
            clicks=clicks,
            music_start=music_start,
        )

    # Write the MIDI bytes via a temp file
    try:
        with tempfile.NamedTemporaryFile(suffix=".mid", delete=False) as f:
            tmp_path = f.name
        try:
            midi_file.open(tmp_path, "wb")
            midi_file.write()
            midi_file.close()
            with open(tmp_path, "rb") as f:
                return f.read()
        finally:
            Path(tmp_path).unlink(missing_ok=True)
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to export MIDI", logger=logger), "PROCESSING_FAILED")


def drop_chord_symbols(part) -> None:
    """Remove chord symbols (MusicXML ``<harmony>``) from a (copied) part, in place.

    music21 exports them as notes on the part's channel, so a lead sheet's "C" or "G7" sounded
    as an extra chord under the melody (SYN-11). A practice track plays only the written notes.
    """
    import music21.harmony

    for symbol in list(part.recurse().getElementsByClass(music21.harmony.Harmony)):
        symbol.activeSite.remove(symbol)


def to_sounding_pitch(part) -> None:
    """Rewrite a (copied) part at sounding pitch, in place, with the core's ``sounding_pitches``.

    music21's MIDI export plays written pitches, so a tenor written an octave up (treble clef,
    octave-change -1) would sound an octave high. Every note and chord gets the pitches the
    transposition in force at it gives; then the part is marked as at sounding pitch and its
    instruments stop transposing, so nothing applies the interval a second time.
    """
    if part.atSoundingPitch is True:
        return
    notes = list(part.recurse().notes)
    sounding = [sounding_pitches(element) for element in notes]
    for element, pitches in zip(notes, sounding):
        if not pitches:
            continue
        if element.isChord:
            for member, pitch in zip(element.notes, pitches):
                member.pitch = pitch
        else:
            element.pitch = pitches[0]
    for instrument in part.recurse().getElementsByClass("Instrument"):
        instrument.transposition = None
    part.atSoundingPitch = True


def _carry_over_tempo_marks(source_score, target_score) -> None:
    """Give the first part of ``target_score`` every tempo mark of ``source_score``, in place.

    MusicXML usually writes tempo marks in the top part only, and sometimes a change in another
    part. music21's conductor track keeps marks only in ascending offset order, reading the first
    part first, so a change written in a lower part was dropped, and a part exported alone lost
    the marks written above it. Each source offset the first part lacks gets a copy of the mark
    there (the topmost part wins at a shared offset), so the first part holds the whole tempo map.
    """
    import music21.tempo

    first = target_score.parts[0]
    have = {
        mark.getOffsetInHierarchy(first)
        for mark in first.recurse().getElementsByClass(music21.tempo.MetronomeMark)
    }
    marks_by_offset = {}
    for mm in source_score.recurse().getElementsByClass(music21.tempo.MetronomeMark):
        marks_by_offset.setdefault(mm.getOffsetInHierarchy(source_score), mm)

    measures = list(first.getElementsByClass("Measure"))
    for offset, mm in sorted(marks_by_offset.items()):
        if offset in have:
            continue
        for measure in reversed(measures):
            if measure.offset <= offset:
                measure.insert(offset - measure.offset, copy.deepcopy(mm))
                break


# ---------------------------------------------------------------------------
# Output length
# ---------------------------------------------------------------------------

# Longest track synthesize renders: 20 minutes is about 210 MB of 44.1 kHz stereo WAV.
DEFAULT_MAX_AUDIO_SECONDS = 1200.0
MAX_AUDIO_SECONDS_ENV = "SYNTH_MAX_AUDIO_SECONDS"


def max_audio_seconds() -> float:
    """The length limit: ``SYNTH_MAX_AUDIO_SECONDS`` when it is a positive number, else 1200."""
    raw = os.environ.get(MAX_AUDIO_SECONDS_ENV, "").strip()
    if not raw:
        return DEFAULT_MAX_AUDIO_SECONDS
    try:
        value = float(raw)
    except ValueError:
        value = 0.0
    if not value > 0 or value != value or value == float("inf"):
        logger.warning("Ignoring %s=%r: not a positive number of seconds", MAX_AUDIO_SECONDS_ENV, raw)
        return DEFAULT_MAX_AUDIO_SECONDS
    return value


def _midi_timeline(midi_bytes: bytes):
    """``(ticks per quarter, [(tick, microseconds per quarter)], last note tick, marker ticks)``."""
    import music21.midi

    midi_file = music21.midi.MidiFile()
    midi_file.readstr(midi_bytes)
    tempos: list[tuple[int, int]] = []
    markers: dict[bytes, int] = {}
    end = 0
    notes = (music21.midi.ChannelVoiceMessages.NOTE_ON, music21.midi.ChannelVoiceMessages.NOTE_OFF)
    for track in midi_file.tracks:
        tick = 0
        for event in track.events:
            if event.isDeltaTime():
                tick += event.time
            elif event.type in notes:
                end = max(end, tick)
            elif event.type == music21.midi.MetaEvents.SET_TEMPO:
                tempos.append((tick, int.from_bytes(event.data, "big")))
            elif event.type == music21.midi.MetaEvents.MARKER:
                markers.setdefault(bytes(event.data), tick)
    tempos.sort()
    if not tempos or tempos[0][0] > 0:
        tempos.insert(0, (0, 500_000))  # MIDI's default: 120 quarter notes per minute
    return midi_file.ticksPerQuarterNote, tempos, end, markers


def _seconds_at(ticks_per_quarter: int, tempos: list[tuple[int, int]], target: int) -> float:
    seconds = 0.0
    for index, (tick, usec) in enumerate(tempos):
        until = min(tempos[index + 1][0] if index + 1 < len(tempos) else target, target)
        if until > tick:
            seconds += (until - tick) / ticks_per_quarter * usec / 1_000_000
    return seconds


def expected_seconds(midi_bytes: bytes) -> float:
    """Seconds from the start of the MIDI to its last note-off, following every tempo change.

    The rendered WAV is this long plus the instruments' release tail (about 3 s).
    """
    ticks_per_quarter, tempos, end, _ = _midi_timeline(midi_bytes)
    return _seconds_at(ticks_per_quarter, tempos, end)


def count_in_seconds(midi_bytes: bytes) -> float:
    """Seconds of count-in before the music starts (the ``MUSIC_MARKER``), 0.0 without one."""
    ticks_per_quarter, tempos, _, markers = _midi_timeline(midi_bytes)
    tick = markers.get(MUSIC_MARKER)
    return 0.0 if tick is None else _seconds_at(ticks_per_quarter, tempos, tick)


def check_length(midi_bytes: bytes, limit: Optional[float] = None) -> float:
    """``expected_seconds(midi_bytes)``, or INVALID_PARAMETER when it is over ``limit``
    (default ``max_audio_seconds()``), before anything is rendered."""
    limit = max_audio_seconds() if limit is None else limit
    seconds = expected_seconds(midi_bytes)
    if seconds > limit:
        raise ProcessingError(
            f"The track would last {seconds / 60:.1f} minutes; the limit is {limit / 60:g} minutes.",
            "INVALID_PARAMETER",
            hint=(
                f"Ask for at most {limit / 60:g} minutes: choose fewer bars with measures, fewer "
                f"repeats or a higher tempo_factor (the limit is {MAX_AUDIO_SECONDS_ENV})."
            ),
        )
    return seconds


# ---------------------------------------------------------------------------
# Step 3 — synthesize to WAV
# ---------------------------------------------------------------------------

# Reverb and chorus, set explicitly so a render sounds the same on every FluidSynth version.
# These are FluidSynth 2.3's defaults; 2.4 changed them (reverb room size 0.2 -> 0.5, damping
# 0.0 -> 0.3, width 0.5 -> 0.8, level 0.9 -> 0.7; chorus level 2.0 -> 0.6, speed 0.3 -> 0.2,
# depth 8 -> 4.25 ms), which made a Choir Aahs release ring on about a second longer.
# Types matter: pyfluidsynth picks the setter by Python type, and FluidSynth silently ignores a
# num setting given as an int (or an int setting as a float).
EFFECT_SETTINGS: dict[str, int | float] = {
    "synth.reverb.active": 1,
    "synth.reverb.room-size": 0.2,
    "synth.reverb.damp": 0.0,
    "synth.reverb.width": 0.5,
    "synth.reverb.level": 0.9,
    "synth.chorus.active": 1,
    "synth.chorus.nr": 3,
    "synth.chorus.level": 2.0,
    "synth.chorus.speed": 0.3,
    "synth.chorus.depth": 8.0,
}


SOUNDFONT_ENV = "SYNTH_SOUNDFONT_PATH"


def configured_soundfont() -> str:
    """The soundfont path from SYNTH_SOUNDFONT_PATH, or "" when it is not set.

    A leading ``~`` is expanded to the home folder: client configs are JSON, where no shell
    expands it.
    """
    value = os.environ.get(SOUNDFONT_ENV, "")
    return os.path.expanduser(value) if value else ""


def synthesize_midi(midi_bytes: bytes, output_path: str) -> float:
    """Render MIDI bytes to a WAV file using the FluidSynth CLI.

    The soundfont is read from the SYNTH_SOUNDFONT_PATH environment variable.

    Args:
        midi_bytes: Raw MIDI file bytes.
        output_path: Destination path for the WAV file.

    Returns:
        Duration of the rendered audio in seconds.

    Raises:
        ProcessingError: if the soundfont is missing, FluidSynth is unavailable,
                         or rendering fails.
    """
    soundfont_path = configured_soundfont()
    if not soundfont_path:
        raise ProcessingError(
            "Soundfont not configured. Set SYNTH_SOUNDFONT_PATH to an SF2 file path. "
            "Download MuseScore General from "
            "https://musescore.org/en/handbook/soundfonts-and-sfz-files",
            "PROCESSING_FAILED",
        )

    if not Path(soundfont_path).exists():
        raise ProcessingError(
            f"Soundfont file not found: {soundfont_path!r}. "
            "Update SYNTH_SOUNDFONT_PATH to a valid SF2 file path.",
            "PROCESSING_FAILED",
        )

    # Verify the pyfluidsynth binding (catches a missing C library early)
    try:
        import fluidsynth
    except (ImportError, OSError) as e:
        raise ProcessingError(
            f"FluidSynth library not available: {e}. "
            "Install libfluidsynth-dev (Linux) or brew install fluid-synth (macOS)",
            "PROCESSING_FAILED",
        )

    # Write MIDI bytes to a temp file for the player
    with tempfile.NamedTemporaryFile(suffix=".mid", delete=False) as f:
        f.write(midi_bytes)
        tmp_midi = f.name

    try:
        Path(output_path).parent.mkdir(parents=True, exist_ok=True)

        fs = fluidsynth.Synth(
            gain=0.5,
            samplerate=44100,
            **{
                "audio.driver": "file",
                "audio.file.name": output_path,
                "audio.file.type": "wav",
                "player.timing-source": "sample",
                "synth.lock-memory": 0,
                **EFFECT_SETTINGS,
            },
        )
        try:
            sfid = fs.sfload(soundfont_path)
            if sfid == fluidsynth.FLUID_FAILED:
                raise ProcessingError(
                    f"Failed to load soundfont: {soundfont_path!r}",
                    "PROCESSING_FAILED",
                )
            fs.sfont_select(0, sfid)
            fs.start(driver="file")
            status = fs.play_midi_file(tmp_midi)
            if status == fluidsynth.FLUID_FAILED:
                raise ProcessingError("FluidSynth MIDI player failed to start", "PROCESSING_FAILED")
            fluidsynth.fluid_player_join(fs.player)
        finally:
            fs.delete()

        if not Path(output_path).exists():
            raise ProcessingError(
                "Synthesis completed but did not produce an output WAV file.",
                "PROCESSING_FAILED",
            )

        return _get_wav_duration(output_path)

    except ProcessingError:
        raise
    except Exception as e:
        raise ProcessingError(public_message(e, "Synthesis failed", logger=logger), "PROCESSING_FAILED")
    finally:
        Path(tmp_midi).unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def wav_format(wav_path: str) -> tuple[int, int]:
    """``(sample_rate, channels)`` of a WAV file, as the player needs them to decode it."""
    with wave.open(wav_path, "r") as wf:
        return wf.getframerate(), wf.getnchannels()


def describe_mix(
    musicxml_str: str,
    part_ids: Optional[list[str]],
    *,
    part_gains: Optional[dict] = None,
    preset: Optional[str] = None,
    focus_part: Optional[str] = None,
) -> list[dict]:
    """Every part of the score with whether ``extract_midi`` plays it and at which gain.

    Takes the same selection and gain options as ``extract_midi`` and resolves them with the
    same functions, so the player's mixer shows what was really rendered. A part that was left
    out reports gain 0.0 (it is silent in the track).

    Raises:
        ProcessingError: on parse failure, unknown part or invalid gain option.
    """
    try:
        import music21.converter
        score = music21.converter.parseData(musicxml_str, format="musicxml")
    except ImportError as e:
        raise ProcessingError(f"music21 is not available: {e}", "PROCESSING_FAILED")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML", logger=logger), "INVALID_INPUT")

    infos = music21_part_infos(score.parts)
    wanted = {info.id for info in infos} if part_ids is None else set(resolve_parts(part_ids, infos))
    chosen = [info for info in infos if info.id in wanted]
    gains = resolve_gains(chosen, part_gains, preset, focus_part) or [1.0] * len(chosen)
    gain_of = {info.id: gain for info, gain in zip(chosen, gains)}
    return [
        {
            "id": info.id,
            "name": info.name or info.id,
            "included": info.id in wanted,
            "gain": float(gain_of.get(info.id, 0.0)),
        }
        for info in infos
    ]


def _get_wav_duration(wav_path: str) -> float:
    """Return the duration of a WAV file in seconds."""
    with wave.open(wav_path, "r") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        return frames / rate if rate > 0 else 0.0
