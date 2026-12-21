"""Golden path (Q3): the deepest OMR layer that runs without oemer or Audiveris, in the default run.

The recognition engine is the only fake: it hands back one page of a committed SATB fixture per
call, as a real engine would (renumbered from 1, attributes restated). Everything after it is the
real code: ``recognize_images``, the page merge and the metadata. The merged score must hold every
note, rest and measure of the original fixture, in the original parts.

What stays integration (``-m integration``, needs oemer or Audiveris and its models): reading
notes from an actual image, in ``test_integration.py``.
"""

from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_images

from .conftest import TINY_PNG
from .test_page_merge import FIXTURES, _cut_into_pages, _digest, _parts
from .test_page_merge_flow import PageRunner

CASES = [
    ("satb01_c_major_44.musicxml", [5, 4, 3]),
    ("satb06_eb_major_44_repeat_endings.musicxml", [4, 100]),
    ("satb12_c_minor_44_all_features.musicxml", [3, 3, 100]),
]


def _run(monkeypatch, tmp_path: Path, pages: list[str]) -> dict:
    runner = PageRunner(tmp_path, pages)
    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", runner)
    images = []
    for n in range(len(pages)):
        image = tmp_path / f"page{n}.png"
        image.write_bytes(TINY_PNG)
        images.append(str(image))
    return recognize_images(images)


@pytest.mark.parametrize("name, sizes", CASES, ids=[name for name, _ in CASES])
def test_recognized_pages_come_back_as_the_original_score(monkeypatch, tmp_path, name, sizes):
    path = FIXTURES / name
    original = path.read_text(encoding="utf-8")

    result = _run(monkeypatch, tmp_path, _cut_into_pages(path, sizes))

    assert "error" not in result, result
    assert _digest(result["musicxml"]) == _digest(original)
    assert result["metadata"]["page_count"] == len(sizes)
    assert [p.get("id") for p in _parts(result["musicxml"])] == [
        p.get("id") for p in ET.fromstring(original.encode()).findall("part")
    ]


def test_a_page_the_engine_returns_changed_is_not_the_original(monkeypatch, tmp_path):
    """The comparison has teeth: one flipped pitch on the last page changes the digest."""
    path = FIXTURES / CASES[0][0]
    pages = _cut_into_pages(path, CASES[0][1])
    pages[-1] = pages[-1].replace("<step>C</step>", "<step>D</step>", 1)

    result = _run(monkeypatch, tmp_path, pages)

    assert _digest(result["musicxml"]) != _digest(path.read_text(encoding="utf-8"))
