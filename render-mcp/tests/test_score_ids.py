"""Score ids never reach Verovio or the rendered SVG as written.

Verovio copies the ``id`` of a measure, note, accidental or tie end into the SVG ``id`` of what it
draws, and a tie end's id into a ``class`` token (``id-<id>``). It also builds XPath queries from
part and tie ids, so a ``'`` in a part id or a ``"`` in a tied id aborts the whole process.
``score_ids.with_safe_ids`` rewrites the ids before Verovio reads the score.
"""

from __future__ import annotations

import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from render_mcp import engine
from render_mcp.engine import SvgPageRenderer, prepared_score, render_to_image, render_to_pdf
from render_mcp.score_ids import ID_PREFIX, MAX_ID_LENGTH, rewrite_ids, with_safe_ids

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
# Has measures, notes, accidentals and ties: every kind of id Verovio copies into the SVG.
RICH = FIXTURES / "satb12_c_minor_44_all_features.musicxml"
PLAIN = FIXTURES / "satb01_c_major_44.musicxml"

SAFE = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
XLINK_HREF = "{http://www.w3.org/1999/xlink}href"
# Elements whose id names a part or an instrument and is not drawn.
KEYED = {"score-part", "part", "score-instrument", "instrument", "midi-instrument", "midi-device"}

HOSTILE = {
    "double quote": 'a"b',
    "apostrophe": "a'b",
    "angle brackets": "<script>x</script>&amp;",
    "javascript": "javascript:alert(1)",
    "whitespace": " a measure\tstaff\n",
    "long": "A" * 5000,
    "page id": "score",
    "renderer id": "E050-x1",
    "non-ascii": "\u00e9\u4e2d\u0416",
    "hidden unicode": "a\u200b\u202e\ufeffb",
    "empty": "",
}
# A double quote in a tied id aborts an unfixed Verovio; those cases run in a child process only.
IN_PROCESS = {name: value for name, value in HOSTILE.items() if '"' not in value}


def _root(path: Path) -> ET.Element:
    text = path.read_text(encoding="utf-8")
    return ET.fromstring(text[text.index("<score-partwise"):])


def _text(root: ET.Element) -> str:
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def _with_drawn_ids(path: Path, value: str) -> str:
    """The score at ``path`` with ``value`` (made unique) as the id of every element that has none."""
    root = _root(path)
    for index, element in enumerate(root.iter()):
        if element.tag not in KEYED:
            element.set("id", f"{value}{index}")
    return _text(root)


def _with_part_ids(path: Path, suffix: str) -> str:
    """The score at ``path`` with ``suffix`` added to every part id, in the part list and the parts."""
    root = _root(path)
    for element in root.iter():
        if element.tag in ("score-part", "part"):
            element.set("id", element.get("id") + suffix)
    return _text(root)


def _ids(root: ET.Element) -> list[str]:
    return [element.get("id") for element in root.iter() if element.get("id") is not None]


def _assert_safe_svg(svg: str) -> ET.Element:
    """Every id and class token is from the safe alphabet and bounded; ids are unique; links resolve."""
    root = ET.fromstring(svg)
    ids = _ids(root)
    assert len(ids) == len(set(ids)), "duplicate ids"
    for value in ids:
        assert value and set(value) <= SAFE and len(value) <= MAX_ID_LENGTH, repr(value[:80])
    for element in root.iter():
        tokens = (element.get("class") or "").split()
        assert len(tokens) <= 4, tokens
        for token in tokens:
            assert set(token) <= SAFE and len(token) <= MAX_ID_LENGTH + 3, repr(token[:80])
        link = element.get(XLINK_HREF) or element.get("href")
        if link is not None and link.startswith("#"):
            assert link[1:] in ids, link
    return root


def _drawing(svg: str) -> tuple:
    """The SVG without ids or class tokens: element names, path data, glyph placement and text.

    Verovio scopes its style rules with its own random root id, which is left out too.
    """
    root = ET.fromstring(svg)
    scope = root.get("id")
    names = [element.tag for element in root.iter()]
    paths = [element.get("d") for element in root.iter("{http://www.w3.org/2000/svg}path")]
    uses = [
        (element.get("x"), element.get("y"), element.get("transform"), element.get("width"))
        for element in root.iter("{http://www.w3.org/2000/svg}use")
    ]
    texts = [element.text.replace(scope, "") for element in root.iter() if element.text and element.text.strip()]
    return names, paths, uses, texts


def _measures(root: ET.Element) -> int:
    return sum("measure" in (element.get("class") or "").split() for element in root.iter())


class TestRewriteIds:
    def test_a_score_without_drawn_ids_and_with_safe_part_ids_is_returned_unchanged(self):
        text = PLAIN.read_text(encoding="utf-8")

        assert with_safe_ids(text) is text

    @pytest.mark.parametrize("value", HOSTILE.values(), ids=HOSTILE.keys())
    def test_drawn_ids_get_the_prefix_and_only_safe_characters(self, value):
        root = ET.fromstring(with_safe_ids(_with_drawn_ids(RICH, value)).split("\n", 1)[1])

        drawn = [element.get("id") for element in root.iter() if element.tag not in KEYED]
        assert drawn and len(drawn) == len(set(drawn))
        for new in drawn:
            assert new.startswith(ID_PREFIX)
            assert set(new) <= SAFE and len(new) <= MAX_ID_LENGTH

    def test_duplicate_drawn_ids_become_unique(self):
        root = _root(PLAIN)
        for note in root.iter("note"):
            note.set("id", "same")
        root.find("part/measure").set("id", f"{ID_PREFIX}same-2")

        rewrite_ids(root)

        ids = [element.get("id") for element in root.iter() if element.tag not in KEYED and "id" in element.attrib]
        assert len(ids) == len(set(ids)) == 109

    def test_many_duplicates_are_rewritten_quickly(self):
        root = ET.fromstring("<score-partwise>" + '<note id="n"/>' * 20000 + "</score-partwise>")

        rewrite_ids(root)

        assert len(set(_ids(root))) == 20000

    def test_returns_the_mapping_from_each_score_id_to_its_new_id(self):
        root = _root(PLAIN)
        root.find("part/measure").set("id", "m<1>")

        mapping = rewrite_ids(root)

        assert mapping == {"m<1>": root.find("part/measure").get("id")}
        assert mapping["m<1>"] == f"{ID_PREFIX}m1"

    def test_safe_part_and_instrument_ids_are_kept(self):
        root = _root(PLAIN)
        before = [(element.tag, element.get("id")) for element in root.iter() if element.tag in KEYED]

        rewrite_ids(root)

        assert [(element.tag, element.get("id")) for element in root.iter() if element.tag in KEYED] == before

    @pytest.mark.parametrize("suffix", ["'", '"', "<x>", " ", "\u200b", "\u00e9"])
    def test_an_unsafe_part_id_is_rewritten_alike_in_the_part_list_and_the_part(self, suffix):
        root = ET.fromstring(_with_part_ids(PLAIN, suffix).split("\n", 1)[1])

        rewrite_ids(root)

        listed = [element.get("id") for element in root.iterfind("part-list/score-part")]
        parts = [element.get("id") for element in root.iterfind("part")]
        assert listed == parts
        assert len(set(listed)) == 4
        assert all(set(value) <= SAFE for value in listed)

    def test_an_unsafe_instrument_id_is_rewritten_alike_wherever_it_is_named(self):
        root = _root(PLAIN)
        for element in root.iter():
            if element.tag in ("score-instrument", "midi-instrument", "instrument") and element.get("id") == "I2":
                element.set("id", "I'2")

        rewrite_ids(root)

        named = {element.get("id") for element in root.iter() if element.tag in ("score-instrument", "midi-instrument")}
        assert "I'2" not in named
        assert len(named) == 4

    def test_a_drawn_id_never_takes_a_kept_part_id(self):
        root = _root(PLAIN)
        root.find("part/measure").set("id", "P1")
        root.find("part-list/score-part").set("id", f"{ID_PREFIX}P1")
        root.find("part").set("id", f"{ID_PREFIX}P1")

        rewrite_ids(root)

        ids = _ids(root)
        assert ids.count(f"{ID_PREFIX}P1") == 2  # the part list entry and the part


class TestRenderedSvg:
    @pytest.mark.parametrize("value", IN_PROCESS.values(), ids=IN_PROCESS.keys())
    def test_viewer_page_has_only_safe_ids_and_classes(self, value):
        svg = SvgPageRenderer().render(_with_drawn_ids(RICH, value), page=1, width_px=1200, zoom=1)["svg"]

        _assert_safe_svg(svg)

    @pytest.mark.parametrize("value", IN_PROCESS.values(), ids=IN_PROCESS.keys())
    def test_svg_file_has_only_safe_ids_and_classes(self, value, tmp_path):
        out = tmp_path / "page.svg"
        render_to_image(_with_drawn_ids(RICH, value), 1, "svg", 96, str(out))

        _assert_safe_svg(out.read_text(encoding="utf-8"))

    def test_score_ids_reach_the_svg_only_with_the_prefix(self):
        svg = SvgPageRenderer().render(_with_drawn_ids(RICH, "n"), page=1, width_px=1200, zoom=1)["svg"]

        drawn = [value for value in _ids(ET.fromstring(svg)) if value.startswith(ID_PREFIX)]
        assert any(value.startswith(f"{ID_PREFIX}n") for value in drawn)

    def test_a_tie_id_cannot_add_class_names(self):
        plain = SvgPageRenderer().render(RICH.read_text(encoding="utf-8"), page=1, width_px=1200, zoom=1)["svg"]
        hostile = SvgPageRenderer().render(
            _with_drawn_ids(RICH, " measure staff note "), page=1, width_px=1200, zoom=1
        )["svg"]

        assert _measures(ET.fromstring(hostile)) == _measures(ET.fromstring(plain))

    def test_ids_do_not_change_the_drawing(self):
        plain = SvgPageRenderer().render(RICH.read_text(encoding="utf-8"), page=1, width_px=1200, zoom=1)["svg"]
        with_ids = SvgPageRenderer().render(_with_drawn_ids(RICH, "n'<&"), page=1, width_px=1200, zoom=1)["svg"]

        assert _drawing(with_ids) == _drawing(plain)

    def test_png_is_the_same_with_hostile_ids(self, tmp_path):
        plain, hostile = tmp_path / "plain.png", tmp_path / "hostile.png"
        render_to_image(RICH.read_text(encoding="utf-8"), 1, "png", 72, str(plain))
        render_to_image(_with_drawn_ids(RICH, "n'<&"), 1, "png", 72, str(hostile))

        assert hostile.read_bytes() == plain.read_bytes()

    def test_pdf_renders_with_hostile_ids(self, tmp_path):
        _, plain_pages = render_to_pdf(RICH.read_text(encoding="utf-8"), str(tmp_path / "plain.pdf"))
        _, hostile_pages = render_to_pdf(_with_drawn_ids(RICH, "n'<&"), str(tmp_path / "hostile.pdf"))

        assert hostile_pages == plain_pages

    def test_the_score_for_the_viewer_has_safe_ids(self):
        text = prepared_score(_with_part_ids(RICH, "'"), None, None)

        root = ET.fromstring(text.split("\n", 1)[1])
        assert all(set(value) <= SAFE for value in _ids(root))

    def test_part_filter_still_takes_the_score_part_ids(self):
        text = prepared_score(_with_drawn_ids(RICH, "x"), None, ["P1"])

        assert [part.get("id") for part in ET.fromstring(text.split("\n", 1)[1]).iterfind("part")] == ["P1"]


# Verovio aborts the process (pugixml XPath exception, SIGABRT) on these, so they run in a child
# process: a regression fails the test instead of killing the test run.
_CHILD = """
import sys
from pathlib import Path
from render_mcp.engine import SvgPageRenderer, render_to_image
text = Path(sys.argv[1]).read_text(encoding="utf-8")
page = SvgPageRenderer().render(text, page=1, width_px=1200, zoom=1)["svg"]
Path(sys.argv[2]).write_text(page, encoding="utf-8")
render_to_image(text, 1, "png", 36, sys.argv[3])
print("ok")
"""


class TestVerovioAborts:
    @pytest.mark.parametrize(
        "score",
        [
            pytest.param(lambda: _with_drawn_ids(RICH, 'tie"'), id="double quote in a tied id"),
            pytest.param(lambda: _with_part_ids(RICH, "'"), id="apostrophe in a part id"),
        ],
    )
    def test_quotes_in_ids_do_not_abort_the_process(self, score, tmp_path):
        source = tmp_path / "score.musicxml"
        source.write_text(score(), encoding="utf-8")

        child = subprocess.run(
            [sys.executable, "-c", _CHILD, str(source), str(tmp_path / "page.svg"), str(tmp_path / "page.png")],
            capture_output=True,
            text=True,
            timeout=120,
            cwd=Path(engine.__file__).parents[2],
        )

        assert child.returncode == 0, child.stderr[-500:]
        assert child.stdout.strip() == "ok"
        _assert_safe_svg((tmp_path / "page.svg").read_text(encoding="utf-8"))
