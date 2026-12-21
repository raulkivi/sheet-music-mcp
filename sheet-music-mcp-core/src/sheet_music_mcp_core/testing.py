"""Test support: compare the musical content of two scores (docs/conventions.md, Test Support).

``score_digest()`` reduces a music21 score to plain JSON-compatible data: per part, the ordered
measures with their printed numbers and, per measure, the ordered events (note, chord, rest) with
spelled pitches, duration in quarter lengths, tie state and voice. ``diff_digests()`` lists the
first differences in words. Use it in tests that convert a score and must prove no note changed.

No MCP imports, no music21 import at module load (score objects are duck-typed; music21 is
imported only to load a path), no runtime dependency. Import it from tests, not from servers.
"""

from __future__ import annotations

import json
import os
import re
from os import PathLike
from pathlib import Path
from typing import Any

DEFAULT_DIFF_LIMIT = 5
_DEFAULT_VOICE = "1"


class ScoreDigestMismatch(AssertionError):
    """Two scores differ in musical content; the message lists the first differences."""


def score_digest(
    score: Any,
    *,
    enharmonic: bool = False,
    ignore_part_names: bool = False,
    round_places: int = 6,
) -> dict:
    """Return a comparable, JSON-serializable digest of ``score`` (a music21 score or a path).

    ``enharmonic=True`` compares pitches by sounding height (C-sharp equals D-flat); the default
    keeps the spelling. ``ignore_part_names=True`` drops part names, which formats often rewrite.
    ``round_places`` rounds quarter lengths so float noise does not matter.
    """
    score = _load(score)
    parts = [
        _part_digest(part, enharmonic, ignore_part_names, round_places)
        for part in _parts_of(score)
    ]
    return {"part_count": len(parts), "parts": parts}


def diff_digests(expected: dict, actual: dict, *, limit: int = DEFAULT_DIFF_LIMIT) -> list[str]:
    """Return up to ``limit`` readable differences between two digests; empty when equal."""
    found: list[str] = []
    for message in _iter_differences(expected, actual):
        found.append(message)
        if len(found) >= limit:
            break
    return found


def assert_same_content(expected: Any, actual: Any, *, limit: int = DEFAULT_DIFF_LIMIT, **options: Any) -> None:
    """Raise ``ScoreDigestMismatch`` listing the first differences between two scores or paths.

    ``options`` are the ``score_digest`` keyword arguments, applied to both scores.
    """
    differences = diff_digests(score_digest(expected, **options), score_digest(actual, **options), limit=limit)
    if differences:
        raise ScoreDigestMismatch("scores differ:\n" + "\n".join(f"  - {line}" for line in differences))


# -- digest construction ---------------------------------------------------------------------


def _load(score: Any) -> Any:
    if isinstance(score, (str, PathLike)):
        from music21 import converter

        return converter.parse(str(score))
    return score


def _parts_of(score: Any) -> list:
    parts = list(score.parts) if hasattr(score, "parts") else []
    return parts or [score]


def _part_digest(part: Any, enharmonic: bool, ignore_name: bool, places: int) -> dict:
    measures = [_measure_digest(m, enharmonic, places) for m in part.getElementsByClass("Measure")]
    digest: dict = {"bar_count": len(measures), "measures": measures}
    if not ignore_name:
        digest["name"] = _part_name(part)
    return digest


def _part_name(part: Any) -> str:
    return str(getattr(part, "partName", None) or getattr(part, "id", None) or "")


def _measure_digest(measure: Any, enharmonic: bool, places: int) -> dict:
    return {
        "number": _printed_number(measure),
        "events": [
            _event_digest(element, voice, enharmonic, places)
            for voice, element in _events_in_order(measure)
        ],
    }


def _printed_number(measure: Any) -> str:
    return f"{measure.number}{getattr(measure, 'numberSuffix', None) or ''}"


def _events_in_order(measure: Any):
    voices = list(measure.getElementsByClass("Voice"))
    if not voices:
        for element in measure.notesAndRests:
            yield _DEFAULT_VOICE, element
        return
    for index, voice in enumerate(voices, start=1):
        label = str(getattr(voice, "id", None) or index)
        for element in voice.notesAndRests:
            yield label, element
    for element in measure.notesAndRests:  # events outside any voice
        yield _DEFAULT_VOICE, element


def _event_digest(element: Any, voice: str, enharmonic: bool, places: int) -> dict:
    return {
        "kind": _kind(element),
        "pitches": _pitches(element, enharmonic),
        "duration": round(float(element.duration.quarterLength), places),
        "tie": _tie_state(element),
        "voice": voice,
    }


def _kind(element: Any) -> str:
    if element.isRest:
        return "rest"
    return "chord" if element.isChord else "note"


def _pitches(element: Any, enharmonic: bool) -> list[str]:
    if element.isRest:
        return []
    return [_spell(pitch, enharmonic) for pitch in element.pitches]


def _spell(pitch: Any, enharmonic: bool) -> str:
    if enharmonic:
        return str(int(round(pitch.ps)))
    return str(pitch.nameWithOctave)


def _tie_state(element: Any) -> str | None:
    if element.isRest:
        return None
    if element.isChord:
        states = [getattr(n.tie, "type", None) for n in element.notes]
        return None if all(s is None for s in states) else ",".join(s or "none" for s in states)
    return getattr(element.tie, "type", None)


# -- comparison ------------------------------------------------------------------------------


def _iter_differences(expected: dict, actual: dict):
    if expected["part_count"] != actual["part_count"]:
        yield f"part count: expected {expected['part_count']}, actual {actual['part_count']}"
    for index, (exp, act) in enumerate(zip(expected["parts"], actual["parts"]), start=1):
        yield from _part_differences(index, exp, act)


def _part_differences(index: int, expected: dict, actual: dict):
    label = _part_label(index, expected)
    if expected.get("name") != actual.get("name") and "name" in expected and "name" in actual:
        yield f"{label}: name expected {expected['name']!r}, actual {actual['name']!r}"
    if expected["bar_count"] != actual["bar_count"]:
        yield f"{label}: bar count expected {expected['bar_count']}, actual {actual['bar_count']}"
    exp_measures, act_measures = expected["measures"], actual["measures"]
    for position, exp in enumerate(exp_measures):
        if position >= len(act_measures):
            yield f"{label}, measure {exp['number']}: missing in actual"
            continue
        yield from _measure_differences(label, exp, act_measures[position])
    for act in act_measures[len(exp_measures):]:
        yield f"{label}, measure {act['number']}: unexpected extra measure in actual"


def _part_label(index: int, digest: dict) -> str:
    name = digest.get("name")
    return f"part {index} ({name})" if name else f"part {index}"


def _measure_differences(label: str, expected: dict, actual: dict):
    where = f"{label}, measure {expected['number']}"
    if expected["number"] != actual["number"]:
        yield f"{where}: printed number expected {expected['number']}, actual {actual['number']}"
    exp_events, act_events = expected["events"], actual["events"]
    if len(exp_events) != len(act_events):
        yield f"{where}: event count expected {len(exp_events)}, actual {len(act_events)}"
    for position, (exp, act) in enumerate(zip(exp_events, act_events), start=1):
        for key in exp:
            if exp[key] != act[key]:
                yield f"{where}, event {position}: {key} expected {_show(exp[key])}, actual {_show(act[key])}"


def _show(value: Any) -> str:
    return ", ".join(value) if isinstance(value, list) else repr(value) if isinstance(value, str) else str(value)


# --- UI contract fixtures ---------------------------------------------------------------------
# A server test runs a UI-linked tool, normalizes what varies per run and compares the result with
# a JSON fixture under ui/test/fixtures/contracts/<server>/. The UI's Vitest suite reads the same
# files, so a result the page cannot read fails there, and a changed result fails here.

UPDATE_ENV = "UPDATE_UI_CONTRACTS"
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


class UiContractDrift(AssertionError):
    """A tool's result no longer matches the fixture the UI reads."""


def volatile_ids(data: Any, *patterns: str) -> Any:
    """``data`` with every UUID, and every match of the regular expressions in ``patterns``,
    replaced by ``<id-n>`` in order of first appearance (one name per distinct value)."""
    seen: dict[str, str] = {}
    pattern = re.compile("|".join([_UUID.pattern, *patterns]))

    def name(match: re.Match) -> str:
        return seen.setdefault(match.group(0), f"<id-{len(seen) + 1}>")

    return json.loads(pattern.sub(name, json.dumps(data)))


def check_ui_contract(path: str | PathLike, result: Any, *, normalize=volatile_ids) -> None:
    """Compare a ``CallToolResult`` (duck-typed) with the fixture at ``path``.

    With ``UPDATE_UI_CONTRACTS=1`` in the environment the fixture is written instead. Only a
    successful result is a contract; an error envelope is not.
    """
    if getattr(result, "is_error", False):
        raise UiContractDrift("the tool returned an error result; a contract fixture needs a success")
    payload = normalize(
        {
            "content": [block.model_dump(mode="json", by_alias=True, exclude_none=True) for block in result.content],
            "structuredContent": result.structured_content,
        }
    )
    fixture = Path(path)
    text = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=True) + "\n"
    if os.environ.get(UPDATE_ENV) == "1":
        fixture.parent.mkdir(parents=True, exist_ok=True)
        fixture.write_text(text, encoding="utf-8")
        return
    if not fixture.exists():
        raise UiContractDrift(f"fixture missing: {fixture}; run the test with {UPDATE_ENV}=1 to create it")
    if json.loads(fixture.read_text(encoding="utf-8")) != json.loads(text):
        raise UiContractDrift(f"result differs from {fixture}; if the change is intended run with {UPDATE_ENV}=1 and commit the fixture")
