"""Build small MusicXML scores inline for MIDI-level tests (no files, no music21).

Each part is a list of measure bodies (XML text inside ``<measure>``). The first measure gets
``<attributes>`` with divisions 1 (a quarter is 1), the key, time and clef, plus ``extra`` (for
example a ``<transpose>``). ``note()`` writes a pitched note or rest.
"""

from dataclasses import dataclass

_STEPS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_TYPES = {1: "quarter", 2: "half", 3: "half", 4: "whole", 0.5: "eighth", 1.5: "quarter", 6: "whole"}


def note(pitch: str | None, quarters: float = 4, *, tie: str | None = None, chord: bool = False) -> str:
    """``<note>`` for ``pitch`` like "D4", "F#5", "Bb3" (None for a rest), ``quarters`` long."""
    duration = f"<duration>{int(quarters)}</duration>" if quarters == int(quarters) else ""
    if not duration:
        raise ValueError("score_builder uses divisions 1: whole quarters only")
    body = "<chord/>" if chord else ""
    if pitch is None:
        body += "<rest/>"
    else:
        step, rest = pitch[0], pitch[1:]
        alter = 0
        while rest and rest[0] in "#b":
            alter += 1 if rest[0] == "#" else -1
            rest = rest[1:]
        alter_xml = f"<alter>{alter}</alter>" if alter else ""
        body += f"<pitch><step>{step}</step>{alter_xml}<octave>{rest}</octave></pitch>"
    ties = ""
    notations = ""
    if tie:
        kinds = ["stop", "start"] if tie == "continue" else [tie]
        ties = "".join(f'<tie type="{k}"/>' for k in kinds)
        notations = "<notations>" + "".join(f'<tied type="{k}"/>' for k in kinds) + "</notations>"
    kind = _TYPES.get(quarters, "quarter")
    return f"<note>{body}{duration}{ties}<type>{kind}</type>{notations}</note>"


def tempo(bpm: float) -> str:
    """A metronome direction with its ``<sound tempo>``, quarter = ``bpm``."""
    return (
        '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>'
        f"<per-minute>{bpm:g}</per-minute></metronome></direction-type>"
        f'<sound tempo="{bpm:g}"/></direction>'
    )


@dataclass
class Part:
    id: str
    name: str
    measures: list[str]
    clef: str = "<clef><sign>G</sign><line>2</line></clef>"
    extra: str = ""  # more <attributes> children (transpose, staves)
    numbers: list[str] | None = None  # printed measure numbers; default 1, 2, ...
    implicit_first: bool = False
    instrument: str = ""  # <score-instrument> / <midi-instrument> XML inside <score-part>


@dataclass
class Score:
    parts: list[Part]
    time: tuple[int, int] = (4, 4)
    fifths: int = 0

    def xml(self) -> str:
        part_list = "".join(
            f'<score-part id="{p.id}"><part-name>{p.name}</part-name>{p.instrument}</score-part>'
            for p in self.parts
        )
        bodies = []
        for p in self.parts:
            numbers = p.numbers or [str(n) for n in range(1, len(p.measures) + 1)]
            measures = []
            for index, (number, body) in enumerate(zip(numbers, p.measures)):
                implicit = ' implicit="yes"' if index == 0 and p.implicit_first else ""
                attributes = ""
                if index == 0:
                    beats, beat_type = self.time
                    attributes = (
                        f"<attributes><divisions>1</divisions><key><fifths>{self.fifths}</fifths></key>"
                        f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>"
                        f"{_staves(p.extra)}{p.clef}{_rest_of(p.extra)}</attributes>"
                    )
                measures.append(f'<measure number="{number}"{implicit}>{attributes}{body}</measure>')
            bodies.append(f'<part id="{p.id}">{"".join(measures)}</part>')
        return (
            '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="3.1">'
            f"<part-list>{part_list}</part-list>{''.join(bodies)}</score-partwise>"
        )


def _staves(extra: str) -> str:
    start = extra.find("<staves>")
    return extra[start:extra.find("</staves>") + len("</staves>")] if start >= 0 else ""


def _rest_of(extra: str) -> str:
    staves = _staves(extra)
    return extra.replace(staves, "") if staves else extra


def transpose(diatonic: int, chromatic: int, octave_change: int = 0) -> str:
    octave = f"<octave-change>{octave_change}</octave-change>" if octave_change else ""
    return f"<transpose><diatonic>{diatonic}</diatonic><chromatic>{chromatic}</chromatic>{octave}</transpose>"


def midi_number(pitch: str) -> int:
    """MIDI number of a pitch like "D4" or "F#5"."""
    step, rest = pitch[0], pitch[1:]
    alter = 0
    while rest and rest[0] in "#b":
        alter += 1 if rest[0] == "#" else -1
        rest = rest[1:]
    return 12 * (int(rest) + 1) + _STEPS[step] + alter
