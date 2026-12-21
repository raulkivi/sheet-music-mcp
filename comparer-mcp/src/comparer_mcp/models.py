"""Dataclasses for comparer-mcp's comparison result tree.

No MCP or music21 imports here — pure data shapes, per docs/architecture.md §4.
"""

from dataclasses import asdict, dataclass, field
from typing import Optional


@dataclass
class NoteInfo:
    """Snapshot of a single note's properties."""

    pitch: str  # e.g. "C#5", "rest", or "C4,E4,G4" for a chord
    midi: Optional[int]  # MIDI number of the lowest pitch; None for rests
    duration: float  # in quarter lengths
    duration_type: str  # "quarter", "eighth", etc.
    is_rest: bool
    is_chord: bool
    tie: Optional[str]  # "start" | "stop" | "continue" | None
    lyrics: Optional[str]
    articulations: list[str] = field(default_factory=list)  # e.g. ["staccato", "accent"]

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class NoteDiff:
    """Single note-level difference.

    ``measure_number`` is the reference measure's bar number (the leading integer of its printed
    number, 0 for a pickup) and ``measure_label`` its printed number as written ("12a"); the
    ``target_*`` pair names the target measure it was compared with.
    """

    measure_number: int
    beat: float  # beat position within measure
    voice: int
    # MATCH | PITCH_CHANGE | DURATION_CHANGE | SUBSTITUTION | REST_CHANGE | INSERTION | DELETION, or for notes equal
    # in pitch and duration LYRIC_CHANGE | TIE_CHANGE | ARTICULATION_CHANGE | SPELLING
    operation: str
    reference: Optional[NoteInfo]  # None for INSERTION
    target: Optional[NoteInfo]  # None for DELETION
    # Signed semitones from reference to target, when every note moved by the same interval
    interval_error: Optional[int] = None
    measure_label: str = ""
    target_measure_number: Optional[int] = None
    target_measure_label: Optional[str] = None
    # For notes equal in pitch and duration: every notation difference (LYRIC_CHANGE, TIE_CHANGE,
    # ARTICULATION_CHANGE, SPELLING); the first is the operation.
    attribute_changes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class SignatureDiff:
    """Key or time signature that differs between reference and target."""

    measure_number: int  # bar number of the reference measure
    reference_value: Optional[str]  # e.g. "G major", "3/4"; None if the reference has none
    target_value: Optional[str]  # None if missing

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class MeasureDiff:
    """Comparison result for one matched pair of measures.

    Measures are identified by position (0-based written order in their part); the numbers and
    labels are for display and may repeat ("1", "1a", or a second "2").
    """

    measure_number: int
    similarity_score: float
    voice_count_reference: int
    voice_count_target: int
    note_diffs: list[NoteDiff] = field(default_factory=list)
    measure_label: str = ""
    reference_position: int = 0
    target_position: int = 0
    target_measure_number: Optional[int] = None
    target_measure_label: Optional[str] = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class PartDiff:
    """Comparison result for one matched pair of parts."""

    part_name: str
    reference_part_id: str
    target_part_id: str
    similarity_score: float
    key_sig_diffs: list[SignatureDiff] = field(default_factory=list)
    time_sig_diffs: list[SignatureDiff] = field(default_factory=list)
    measure_diffs: list[MeasureDiff] = field(default_factory=list)
    measures_missing: list[int] = field(default_factory=list)  # bar numbers of reference measures
    measures_extra: list[int] = field(default_factory=list)  # bar numbers of target measures
    measures_missing_labels: list[str] = field(default_factory=list)  # their printed numbers
    measures_extra_labels: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class ComparisonSummary:
    """Aggregate statistics."""

    total_parts_reference: int
    total_parts_target: int
    parts_matched: int
    parts_missing: list[str]  # in reference but not target
    parts_extra: list[str]  # in target but not reference
    total_measures: int
    measures_missing: int
    measures_extra: int
    total_notes_compared: int
    notes_identical: int
    notes_pitch_changed: int
    notes_duration_changed: int
    notes_substituted: int
    notes_missing: int  # in reference but not target
    notes_extra: int  # in target but not reference
    key_signature_diffs: int
    time_signature_diffs: int
    # Notes equal in pitch and duration whose operation is a notation difference (CMP-7)
    notes_lyric_changed: int = 0
    notes_tie_changed: int = 0
    notes_articulation_changed: int = 0
    notes_spelling_changed: int = 0
    notes_rest_changed: int = 0  # a note replaced by a rest or a rest by a note (CMP-10)

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class ComparisonResult:
    """Top-level result of comparing two MusicXML files."""

    similarity_score: float  # 0.0 (completely different) - 1.0 (identical)
    summary: ComparisonSummary
    part_diffs: list[PartDiff] = field(default_factory=list)
    # Things the caller should check before trusting the result (e.g. parts matched by position)
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)
