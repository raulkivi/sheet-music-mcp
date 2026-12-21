"""SYN-6: a multi-staff part (piano) is selected, mixed and focused by the ID and name that
describe_score reports for it."""

import json

import pytest
from sheet_music_mcp_core.references import describe_score

from synth_mcp.engine import describe_mix, extract_midi
from synth_mcp.server import call_tool

from .midi_helpers import cc7, fake_render, melodic_tracks, read_midi
from .score_builder import Part, Score

PIANO_CLEFS = '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>'


def _piano_measure(right: str, left: str) -> str:
    return (
        f"<note><pitch><step>{right[0]}</step><octave>{right[1]}</octave></pitch><duration>4</duration>"
        "<voice>1</voice><type>whole</type><staff>1</staff></note>"
        "<backup><duration>4</duration></backup>"
        f"<note><pitch><step>{left[0]}</step><octave>{left[1]}</octave></pitch><duration>4</duration>"
        "<voice>5</voice><type>whole</type><staff>2</staff></note>"
    )


def alto_and_piano() -> str:
    alto = Part("P1", "Alto", ['<note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>'])
    piano = Part("P2", "Piano", [_piano_measure("E5", "C3")], clef=PIANO_CLEFS, extra="<staves>2</staves>")
    return Score([alto, piano]).xml()


SCORE = alto_and_piano()


def _notes(midi_bytes):
    _, tracks = read_midi(midi_bytes)
    return sorted(e.value for t in melodic_tracks(tracks) for e in t.of("note_on"))


def test_describe_score_reports_one_piano_part():
    assert [p["id"] for p in describe_score(SCORE)["parts"]] == ["P1", "P2"]


@pytest.mark.parametrize("request_", ["P2", "Piano"])
def test_piano_by_described_id_or_name_plays_both_staves(request_):
    assert _notes(extract_midi(SCORE, [request_], 1.0)) == [48, 76]


def test_part_gains_by_described_id_reach_both_staves():
    _, tracks = read_midi(extract_midi(SCORE, None, 1.0, part_gains={"P2": 0.5}))
    assert [cc7(t) for t in melodic_tracks(tracks)] == [[100], [50], [50]]


def test_focus_part_by_name_covers_both_staves():
    _, tracks = read_midi(extract_midi(SCORE, None, 1.0, preset="learning", focus_part="Piano"))
    assert [cc7(t) for t in melodic_tracks(tracks)] == [[50], [114], [114]]


def test_describe_mix_uses_the_same_selection():
    mix = describe_mix(SCORE, ["P2"], part_gains={"P2": 0.5})
    assert [(p["included"], p["gain"]) for p in mix] == [(False, 0.0), (True, 0.5), (True, 0.5)]


async def test_synthesize_accepts_the_described_piano(monkeypatch):
    monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)
    result = await call_tool(
        "synthesize", {"musicxml": SCORE, "parts": ["P2"], "part_gains": {"P2": 0.5}}
    )
    payload = json.loads(result[0].text)
    assert "error" not in payload, payload


async def test_synthesize_learning_preset_on_the_piano(monkeypatch):
    monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)
    result = await call_tool("synthesize", {"musicxml": SCORE, "preset": "learning", "focus_part": "Piano"})
    assert "error" not in json.loads(result[0].text)


def test_a_single_staff_can_still_be_chosen():
    assert _notes(extract_midi(SCORE, ["P2-Staff2"], 1.0)) == [48]
