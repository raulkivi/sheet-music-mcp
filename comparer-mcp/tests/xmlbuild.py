"""Hand-built MusicXML for engine tests: small, explicit and independent of music21's exporter.

    score(part("P1", "Soprano", measure("1", n("C4"), n("D4", 3), key=0, time="4/4")))

Durations are in quarter notes; ``divisions`` is 4, so sixteenths are the smallest value.
"""

from __future__ import annotations

from xml.sax.saxutils import escape

DIVISIONS = 4
_TYPES = {
    0.25: "16th", 0.5: "eighth", 0.75: "eighth", 1.0: "quarter", 1.5: "quarter",
    2.0: "half", 3.0: "half", 4.0: "whole", 6.0: "whole",
}
_DOTTED = {0.75, 1.5, 3.0, 6.0}
_ALTERS = {"#": 1, "##": 2, "-": -1, "b": -1, "--": -2, "bb": -2, "": 0}


def _pitch(name: str) -> str:
    step, rest = name[0].upper(), name[1:]
    octave = rest.lstrip("#b-")
    accidental = rest[: len(rest) - len(octave)]
    alter = _ALTERS[accidental]
    alter_xml = f"<alter>{alter}</alter>" if alter else ""
    return f"<pitch><step>{step}</step>{alter_xml}<octave>{int(octave)}</octave></pitch>"


def n(
    pitch: str | None = "C4",
    ql: float = 1.0,
    *,
    voice: str | None = None,
    lyric: str | None = None,
    tie: str | None = None,
    articulations: tuple[str, ...] = (),
    chord: bool = False,
    unpitched: str | None = None,
    grace: bool = False,
    staff: int | None = None,
) -> str:
    """One ``<note>``: a pitch like "C#4" or "Bb3", None for a rest, or ``unpitched="E4"``."""
    parts = []
    if grace:
        parts.append('<grace slash="yes"/>')
    if chord:
        parts.append("<chord/>")
    if unpitched is not None:
        parts.append(
            f"<unpitched><display-step>{unpitched[0]}</display-step>"
            f"<display-octave>{unpitched[1:]}</display-octave></unpitched>"
        )
    elif pitch is None:
        parts.append("<rest/>")
    else:
        parts.append(_pitch(pitch))
    if not grace:
        parts.append(f"<duration>{int(round(ql * DIVISIONS))}</duration>")
    for kind in _tie_kinds(tie):
        parts.append(f'<tie type="{kind}"/>')
    if voice is not None:
        parts.append(f"<voice>{escape(voice)}</voice>")
    parts.append(f"<type>{_TYPES.get(ql, 'eighth' if grace else 'quarter')}</type>")
    if ql in _DOTTED and not grace:
        parts.append("<dot/>")
    if staff is not None:
        parts.append(f"<staff>{staff}</staff>")
    notations = []
    for kind in _tie_kinds(tie):
        notations.append(f'<tied type="{kind}"/>')
    if articulations:
        notations.append("<articulations>" + "".join(f"<{a}/>" for a in articulations) + "</articulations>")
    if notations:
        parts.append("<notations>" + "".join(notations) + "</notations>")
    if lyric is not None:
        parts.append(f'<lyric number="1"><syllabic>single</syllabic><text>{escape(lyric)}</text></lyric>')
    return "<note>" + "".join(parts) + "</note>"


def _tie_kinds(tie: str | None) -> list[str]:
    if tie is None:
        return []
    if tie == "continue":
        return ["stop", "start"]
    return [tie]


def backup(ql: float) -> str:
    return f"<backup><duration>{int(round(ql * DIVISIONS))}</duration></backup>"


def forward(ql: float, voice: str | None = None) -> str:
    voice_xml = f"<voice>{voice}</voice>" if voice is not None else ""
    return f"<forward><duration>{int(round(ql * DIVISIONS))}</duration>{voice_xml}</forward>"


def harmony(root: str = "C", kind: str = "major") -> str:
    return f"<harmony><root><root-step>{root}</root-step></root><kind>{kind}</kind></harmony>"


def measure(
    label: str | None,
    *content: str,
    key: int | None = None,
    mode: str | None = None,
    time: str | None = None,
    implicit: bool = False,
    divisions: bool = False,
    clef: str | None = None,
    transpose: int | None = None,
) -> str:
    """One ``<measure>``; ``label`` None omits the number attribute."""
    attributes = []
    if divisions:
        attributes.append(f"<divisions>{DIVISIONS}</divisions>")
    if key is not None:
        mode_xml = f"<mode>{mode}</mode>" if mode else ""
        attributes.append(f"<key><fifths>{key}</fifths>{mode_xml}</key>")
    if time is not None:
        beats, beat_type = time.split("/")
        attributes.append(f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>")
    if clef is not None:
        sign, line = clef[0], clef[1:]
        attributes.append(f"<clef><sign>{sign}</sign><line>{line}</line></clef>")
    if transpose is not None:
        attributes.append(f"<transpose><diatonic>0</diatonic><chromatic>{transpose}</chromatic></transpose>")
    attrs = "<attributes>" + "".join(attributes) + "</attributes>" if attributes else ""
    number = f' number="{escape(label)}"' if label is not None else ""
    implicit_xml = ' implicit="yes"' if implicit else ""
    return f"<measure{number}{implicit_xml}>{attrs}{''.join(content)}</measure>"


def part(part_id: str, name: str | None, *measures: str) -> tuple[str, str | None, tuple[str, ...]]:
    """A part; the first measure gets ``<divisions>`` unless it already has attributes for it."""
    return part_id, name, measures


def score(*parts: tuple[str, str | None, tuple[str, ...]], timewise: bool = False) -> str:
    entries = []
    bodies = []
    for part_id, name, measures in parts:
        name_xml = f"<part-name>{escape(name)}</part-name>" if name is not None else "<part-name/>"
        entries.append(f'<score-part id="{part_id}">{name_xml}</score-part>')
        bodies.append(f'<part id="{part_id}">{"".join(_with_divisions(measures))}</part>')
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">'
        f"<part-list>{''.join(entries)}</part-list>{''.join(bodies)}</score-partwise>"
    )


def _with_divisions(measures: tuple[str, ...]) -> list[str]:
    if not measures:
        return []
    first = measures[0]
    if "<divisions>" not in first:
        tag_end = first.index(">") + 1
        if "<attributes>" in first:
            first = first.replace("<attributes>", f"<attributes><divisions>{DIVISIONS}</divisions>", 1)
        else:
            first = first[:tag_end] + f"<attributes><divisions>{DIVISIONS}</divisions></attributes>" + first[tag_end:]
    return [first, *measures[1:]]


def bar(label: str, *pitches: str, **attributes) -> str:
    """A 4/4 measure of quarter notes (``pitches`` must fill it: four names, None for a rest)."""
    return measure(label, *(n(p) for p in pitches), **attributes)
