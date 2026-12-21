"""Small one-part MusicXML scores for the remediation tests (test support, not product code).

``melody(["C4", "D4", ...])`` writes the notes into bars of ``beats``/``beat_type``, one per
``beat_unit`` by default, with a metronome mark of ``bpm`` per ``beat_unit``. A note is a pitch
name such as "F#4" or "Bb3", or ``None`` for a rest, optionally with a duration in quarter notes:
``("C4", 2)``.
"""

from __future__ import annotations

DIVISIONS = 12  # quarter-note divisions: eighths, triplets and dotted notes stay whole numbers

_BEAT_UNITS = {"quarter": 1.0, "eighth": 0.5, "half": 2.0}
_ALTERS = {"#": 1, "b": -1}


def melody(
    notes: list,
    *,
    bpm: float = 60,
    beat_unit: str = "quarter",
    dotted: bool = False,
    beats: int = 4,
    beat_type: int = 4,
    part_name: str = "Soprano",
    clef: str = '<clef><sign>G</sign><line>2</line></clef>',
    transpose_octaves: int = 0,
) -> str:
    """A one-part score holding ``notes``; each lasts one ``beat_unit`` unless it says otherwise."""
    unit = _BEAT_UNITS[beat_unit] * (1.5 if dotted else 1.0)
    events = [(n, unit) if not isinstance(n, tuple) else n for n in notes]
    bar_length = beats * 4 / beat_type
    bars: list[list[tuple]] = [[]]
    filled = 0.0
    for pitch, quarters in events:
        if filled >= bar_length - 1e-9:
            bars.append([])
            filled = 0.0
        bars[-1].append((pitch, quarters))
        filled += quarters
    body = ""
    for number, bar in enumerate(bars, start=1):
        head = ""
        if number == 1:
            transpose = (
                f"<transpose><diatonic>0</diatonic><chromatic>0</chromatic>"
                f"<octave-change>{transpose_octaves}</octave-change></transpose>"
                if transpose_octaves
                else ""
            )
            head = (
                f"<attributes><divisions>{DIVISIONS}</divisions><key><fifths>0</fifths></key>"
                f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>{clef}"
                f"{transpose}</attributes>"
                '<direction placement="above"><direction-type><metronome>'
                f"<beat-unit>{beat_unit}</beat-unit>{'<beat-unit-dot/>' if dotted else ''}"
                f"<per-minute>{bpm:g}</per-minute></metronome></direction-type></direction>"
            )
        body += f'<measure number="{number}">{head}{"".join(_note(p, q) for p, q in bar)}</measure>'
    return (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
        f'<part-list><score-part id="P1"><part-name>{part_name}</part-name></score-part></part-list>'
        f'<part id="P1">{body}</part></score-partwise>'
    )


def _note(pitch, quarters: float) -> str:
    duration = f"<duration>{round(quarters * DIVISIONS)}</duration>"
    if pitch is None:
        return f"<note><rest/>{duration}</note>"
    step, rest = pitch[0], pitch[1:]
    alter = _ALTERS.get(rest[0], 0) if rest and rest[0] in _ALTERS else 0
    octave = rest[1:] if alter else rest
    alter_xml = f"<alter>{alter}</alter>" if alter else ""
    return f"<note><pitch><step>{step}</step>{alter_xml}<octave>{octave}</octave></pitch>{duration}</note>"


C_MAJOR_SCALE = ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]
