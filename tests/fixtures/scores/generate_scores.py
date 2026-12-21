#!/usr/bin/env python3
"""Generate the original SATB fixture corpus in this folder.

Every score is composed here from simple chord progressions, so there is no third-party
material. The output is deterministic: running the script twice gives byte-identical files.

Run it with any environment that has music21, for example:

    cd musicxml-abc-mcp && VIRTUAL_ENV= .venv/bin/python ../tests/fixtures/scores/generate_scores.py

Each score is written twice: ``<name>.musicxml`` (plain) and ``<name>.mxl`` (compressed).
"""

from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

from music21 import (
    bar,
    clef,
    dynamics,
    instrument,
    interval,
    key,
    meter,
    metadata,
    note,
    pitch,
    spanner,
    stream,
    tempo,
)

OUT_DIR = Path(__file__).resolve().parent

# Vocal ranges as MIDI numbers (inclusive).
RANGES = {
    "Soprano": (60, 81),
    "Alto": (55, 74),
    "Tenor": (48, 67),
    "Bass": (40, 62),
}
VOICES = ["Soprano", "Alto", "Tenor", "Bass"]

# Scale degree progressions (1-based), cycled over the bars. Quality comes from the scale.
PROGRESSIONS = [
    [1, 4, 5, 1, 6, 2, 5, 1],
    [1, 6, 4, 5, 1, 4, 5, 1],
    [1, 5, 6, 3, 4, 1, 2, 5],
    [1, 2, 5, 1, 4, 5, 1, 1],
]


def _scale_pitches(k: key.Key) -> list[pitch.Pitch]:
    return list(k.getScale().getPitches("C2", "C7"))[:-1]


def _chord_pcs(k: key.Key, degree: int) -> list[int]:
    """Pitch classes (0-11) of the diatonic triad on a scale degree."""
    sc = k.getScale()
    return [sc.pitchFromDegree(((degree - 1 + o) % 7) + 1).pitchClass for o in (0, 2, 4)]


def _nearest(pcs: list[int], target: int, lo: int, hi: int, avoid: set[int]) -> int:
    """MIDI note in [lo, hi] with a pitch class in ``pcs`` nearest to ``target``."""
    cands = [m for m in range(lo, hi + 1) if m % 12 in pcs]
    cands.sort(key=lambda m: (m in avoid, abs(m - target), m))
    return cands[0]


def _voice_chord(k: key.Key, degree: int, prev: list[int] | None) -> list[int]:
    """Return MIDI numbers [S, A, T, B] for a chord, moving the upper voices minimally."""
    pcs = _chord_pcs(k, degree)
    root_pc = pcs[0]
    lows = [m for m in range(RANGES["Bass"][0], RANGES["Bass"][1] + 1) if m % 12 == root_pc]
    bass_target = prev[3] if prev else 48
    bass = min(lows, key=lambda m: (abs(m - bass_target), m))
    start = prev or [67, 62, 55, bass]
    out = [0, 0, 0, bass]
    taken: set[int] = {bass}
    for idx in (2, 1, 0):  # tenor, alto, soprano
        lo, hi = RANGES[VOICES[idx]]
        m = _nearest(pcs, start[idx], lo, hi, taken)
        # keep voices ordered: tenor below alto below soprano
        out[idx] = m
        taken.add(m)
    out[0] = max(out[0], out[1])
    return out


def _bar_rhythm(meter_str: str, variant: int) -> list[float]:
    """Quarter-length rhythm for one bar."""
    if meter_str == "4/4":
        return [[4.0], [2.0, 2.0], [1.0, 1.0, 2.0], [2.0, 1.0, 1.0]][variant % 4]
    if meter_str == "3/4":
        return [[3.0], [2.0, 1.0], [1.0, 1.0, 1.0], [1.0, 2.0]][variant % 4]
    if meter_str == "6/8":
        return [[3.0], [1.5, 1.5], [1.5, 1.0, 0.5], [1.0, 0.5, 1.5]][variant % 4]
    raise ValueError(meter_str)


def _bar_length(meter_str: str) -> float:
    return {"4/4": 4.0, "3/4": 3.0, "6/8": 3.0}[meter_str]


def build_score(
    title: str,
    tonic: str,
    mode: str,
    meter_str: str,
    bars: int,
    progression: int = 0,
    pickup: float | None = None,
    bpm: int = 72,
    beat_unit: str = "quarter",
    dots: int = 0,
    dyn: tuple[str, ...] = ("mf",),
    lyrics: bool = False,
    ties: bool = False,
    accidentals: bool = False,
    transposing_tenor: bool = False,
    repeat: bool = False,
) -> stream.Score:
    k = key.Key(tonic, mode)
    sc = stream.Score()
    sc.metadata = metadata.Metadata()
    sc.metadata.title = title
    sc.metadata.composer = "Generated fixture (original)"

    parts = {v: stream.Part(id=v[0]) for v in VOICES}
    for v, p in parts.items():
        p.partName = v
        p.partAbbreviation = v[0] + "."
    parts["Soprano"].insert(0, instrument.Soprano())
    parts["Alto"].insert(0, instrument.Alto())
    tenor_inst = instrument.Tenor()
    if transposing_tenor:
        tenor_inst.transposition = interval.Interval(-12)
    parts["Tenor"].insert(0, tenor_inst)
    parts["Bass"].insert(0, instrument.Bass())

    prog = PROGRESSIONS[progression % len(PROGRESSIONS)]
    prev: list[int] | None = None
    number = 0 if pickup else 1
    plan: list[tuple[float, int]] = []  # (bar length, degree)
    if pickup:
        plan.append((pickup, prog[-1]))
    for i in range(bars):
        plan.append((_bar_length(meter_str), prog[i % len(prog)]))

    brackets: dict[str, list[stream.Measure]] = {"1": [], "2": []}
    soprano_last: note.Note | None = None
    for bi, (length, degree) in enumerate(plan):
        is_pickup = bool(pickup) and bi == 0
        if is_pickup:
            rhythm = [pickup]  # one note filling the pickup
        else:
            rhythm = _bar_rhythm(meter_str, progression + bi)
        measures = {v: stream.Measure(number=number) for v in VOICES}
        offset = 0.0
        for ni, ql in enumerate(rhythm):
            d = degree
            # a passing second chord in some half-bar spans to keep it varied
            if ni > 0 and not is_pickup:
                d = prog[(bi + ni) % len(prog)]
            midis = _voice_chord(k, d, prev)
            if accidentals and not is_pickup and bi % 3 == 1 and ni == 0:
                # chromatic raised third-of-V style alteration in the alto
                midis[1] = midis[1] + 1 if (midis[1] + 1) % 12 not in _chord_pcs(k, d) else midis[1]
            prev = midis
            for vi, v in enumerate(VOICES):
                n = note.Note(midis[vi], quarterLength=ql)
                if n.pitch.accidental is not None and n.pitch.accidental.name == "natural":
                    n.pitch.accidental = None
                if v == "Tenor" and transposing_tenor:
                    n.pitch.midi = midis[vi] + 12  # written an octave above sounding
                    if n.pitch.accidental is not None and n.pitch.accidental.name == "natural":
                        n.pitch.accidental = None
                # spell flats in flat keys, sharps otherwise
                if k.sharps < 0 and n.pitch.accidental is not None and n.pitch.accidental.name == "sharp":
                    n.pitch = n.pitch.getEnharmonic()
                measures[v].insert(offset, n)
            offset += ql
        number += 1
        for v in VOICES:
            if is_pickup:
                measures[v].showNumber = _no_number()
            parts[v].append(measures[v])

    # Per-part setup on the first measure.
    for vi, v in enumerate(VOICES):
        p = parts[v]
        first = p.getElementsByClass(stream.Measure).first()
        if v in ("Soprano", "Alto"):
            first.insert(0, clef.TrebleClef())
        elif v == "Tenor":
            first.insert(0, clef.Treble8vbClef() if not transposing_tenor else clef.TrebleClef())
        else:
            first.insert(0, clef.BassClef())
        first.insert(0, key.KeySignature(k.sharps))
        first.insert(0, meter.TimeSignature(meter_str))
        if vi == 0:
            ref = note.Note(type=beat_unit)
            ref.duration.dots = dots
            first.insert(0, tempo.MetronomeMark(number=bpm, referent=ref.duration))
        for i, d in enumerate(dyn):
            ms = p.getElementsByClass(stream.Measure)
            target = ms[min(len(ms) - 1, i * 4)]
            target.insert(0, dynamics.Dynamic(d))

    if lyrics:
        syll = ["Sing", "to", "the", "ear", "and", "o", "ver", "all", "let", "voic", "es", "ring"]
        si = 0
        for m in parts["Soprano"].getElementsByClass(stream.Measure):
            for n in m.notes:
                n.addLyric(syll[si % len(syll)])
                si += 1

    if ties:
        ms = list(parts["Soprano"].getElementsByClass(stream.Measure))
        for i in range(1, len(ms) - 1, 3):
            last = ms[i].notes[-1]
            nxt = ms[i + 1].notes[0]
            nxt.pitch = pitch.Pitch(last.pitch.nameWithOctave)
            last.tie = _tie("start")
            nxt.tie = _tie("stop")

    if repeat:
        ms = list(parts["Bass"].getElementsByClass(stream.Measure))
        # bars 1-4 repeated, with a first and a second ending on bars 4 and 5 (count from first full bar)
        base = 1 if pickup else 0
        a, b, c = base + 2, base + 3, base + 4
        for v in VOICES:
            vm = list(parts[v].getElementsByClass(stream.Measure))
            vm[base].leftBarline = bar.Repeat(direction="start")
            vm[b].rightBarline = bar.Repeat(direction="end")
            parts[v].insert(0, spanner.RepeatBracket(vm[b], number=1))
            parts[v].insert(0, spanner.RepeatBracket(vm[c], number=2))
        del ms, a

    for v in VOICES:
        last = parts[v].getElementsByClass(stream.Measure).last()
        last.rightBarline = bar.Barline("final")
        sc.insert(0, parts[v])
    del soprano_last, brackets
    return sc


def _no_number():
    from music21.stream.enums import ShowNumber

    return ShowNumber.NEVER


def _tie(kind: str):
    from music21 import tie

    return tie.Tie(kind)


SPECS = [
    dict(name="satb01_c_major_44", title="Fixture 01 C major", tonic="C", mode="major",
         meter_str="4/4", bars=12, progression=0),
    dict(name="satb02_g_major_44_dynamics", title="Fixture 02 G major dynamics", tonic="G",
         mode="major", meter_str="4/4", bars=12, progression=1, dyn=("p", "mf", "f"), bpm=88),
    dict(name="satb03_d_major_34_pickup", title="Fixture 03 D major pickup", tonic="D",
         mode="major", meter_str="3/4", bars=12, progression=2, pickup=1.0, bpm=96),
    dict(name="satb04_f_major_44_lyrics_ties", title="Fixture 04 F major lyrics", tonic="F",
         mode="major", meter_str="4/4", bars=12, progression=3, lyrics=True, ties=True),
    dict(name="satb05_bb_major_68_dotted_tempo", title="Fixture 05 B-flat major 6/8", tonic="B-",
         mode="major", meter_str="6/8", bars=12, progression=0, bpm=60, beat_unit="quarter",
         dots=1, dyn=("mp", "f")),
    dict(name="satb06_eb_major_44_repeat_endings", title="Fixture 06 E-flat major repeat",
         tonic="E-", mode="major", meter_str="4/4", bars=12, progression=1, repeat=True,
         dyn=("mf",)),
    dict(name="satb07_a_major_34_accidentals", title="Fixture 07 A major accidentals",
         tonic="A", mode="major", meter_str="3/4", bars=12, progression=2, accidentals=True),
    dict(name="satb08_ab_major_44_transposing_tenor", title="Fixture 08 A-flat major tenor 8vb",
         tonic="A-", mode="major", meter_str="4/4", bars=12, progression=3,
         transposing_tenor=True),
    dict(name="satb09_e_major_44_accidentals_ties", title="Fixture 09 E major", tonic="E",
         mode="major", meter_str="4/4", bars=16, progression=0, accidentals=True, ties=True,
         dyn=("f", "p", "mf", "ff")),
    dict(name="satb10_d_minor_34_pickup_lyrics", title="Fixture 10 D minor pickup lyrics",
         tonic="D", mode="minor", meter_str="3/4", bars=12, progression=1, pickup=2.0,
         lyrics=True, dyn=("mp",)),
    dict(name="satb11_e_minor_68_pickup_repeat", title="Fixture 11 E minor 6/8 repeat",
         tonic="E", mode="minor", meter_str="6/8", bars=12, progression=2, pickup=1.5,
         repeat=True, bpm=54, dots=1, dyn=("p", "f")),
    dict(name="satb12_c_minor_44_all_features", title="Fixture 12 C minor", tonic="C",
         mode="minor", meter_str="4/4", bars=16, progression=3, lyrics=True, ties=True,
         accidentals=True, transposing_tenor=True, repeat=True, dyn=("pp", "mf", "ff", "p")),
]


def _clean(xml: str) -> str:
    """Drop the volatile parts (date, software version) so output is deterministic."""
    xml = re.sub(r"\s*<encoding-date>[^<]*</encoding-date>", "", xml)
    xml = re.sub(r"\s*<software>[^<]*</software>", "", xml)
    # music21 pads a pickup measure with an invisible rest; drop it so the bar is truly short.
    xml = re.sub(
        r'\s*<note print-object="no"[^>]*>\s*<rest />.*?</note>', "", xml, flags=re.DOTALL
    )
    # music21 uses random ids for parts and instruments; renumber them in order of appearance.
    ids: dict[str, str] = {}

    def renumber(m: re.Match) -> str:
        token = m.group(0)
        if token not in ids:
            ids[token] = f'"{token[1]}{len(ids) + 1}"'
        return ids[token]

    return re.sub(r'"[PI][0-9a-f]{32}"', renumber, xml)


CONTAINER = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<container><rootfiles>'
    '<rootfile full-path="{name}.xml" media-type="application/vnd.recordare.musicxml+xml"/>'
    "</rootfiles></container>\n"
)


def _write_mxl(path: Path, name: str, xml: str) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for fname, data in (
            ("META-INF/container.xml", CONTAINER.format(name=name)),
            (f"{name}.xml", xml),
        ):
            info = zipfile.ZipInfo(fname, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data.encode("utf-8"))


def main() -> int:
    from music21.musicxml.m21ToXml import GeneralObjectExporter

    for spec in SPECS:
        spec = dict(spec)
        name = spec.pop("name")
        sc = build_score(**spec)
        xml = GeneralObjectExporter(sc).parse().decode("utf-8")
        xml = _clean(xml)
        (OUT_DIR / f"{name}.musicxml").write_text(xml, encoding="utf-8")
        _write_mxl(OUT_DIR / f"{name}.mxl", name, xml)
        print(f"wrote {name} ({len(xml)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
