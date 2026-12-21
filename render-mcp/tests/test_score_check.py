"""Scores Verovio would draw as a blank or partial page are errors, not success (REN-3).

Verovio reads only partwise MusicXML without a namespace, and silently drops a part that the
part list and the parts do not both name. ``score_check.renderable_score`` converts timewise
scores and rejects the rest with INVALID_INPUT before any backend runs.
"""

import json
import xml.etree.ElementTree as ET

import pytest

from render_mcp import engine, score_check
from render_mcp.engine import ProcessingError, SvgPageRenderer
from render_mcp.server import call_tool_result

from .test_server import VALID_MUSICXML

ATTRIBUTES = (
    "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>"
    "<clef><sign>G</sign><line>2</line></clef></attributes>"
)


def note(step: str) -> str:
    return f"<note><pitch><step>{step}</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>"


def score_part(part_id: str) -> str:
    return f'<score-part id="{part_id}"><part-name>{part_id}</part-name></score-part>'


TIMEWISE = (
    '<score-timewise version="3.1"><part-list>' + score_part("P1") + score_part("P2") + "</part-list>"
    f'<measure number="1"><part id="P1">{ATTRIBUTES}{note("C")}</part><part id="P2">{ATTRIBUTES}{note("E")}</part></measure>'
    f'<measure number="2"><part id="P1">{note("D")}</part><part id="P2">{note("F")}</part></measure>'
    "</score-timewise>"
)
EMPTY_PART_LIST = f'<score-partwise version="3.1"><part-list/><part id="P1"><measure number="1">{ATTRIBUTES}{note("C")}</measure></part></score-partwise>'
PART_WITHOUT_MEASURES = (
    '<score-partwise version="3.1"><part-list>' + score_part("P1") + '</part-list><part id="P1"/></score-partwise>'
)
NAMESPACED = (
    '<score-partwise xmlns="http://www.musicxml.org/ns" version="3.1"><part-list>' + score_part("P1")
    + f'</part-list><part id="P1"><measure number="1">{ATTRIBUTES}{note("C")}</measure></part></score-partwise>'
)
UNDECLARED_PART = (
    '<score-partwise version="3.1"><part-list>' + score_part("P1") + "</part-list>"
    f'<part id="P1"><measure number="1">{ATTRIBUTES}{note("C")}</measure></part>'
    f'<part id="P2"><measure number="1">{ATTRIBUTES}{note("E")}</measure></part></score-partwise>'
)
MISSING_PART = (
    '<score-partwise version="3.1"><part-list>' + score_part("P1") + score_part("P2") + "</part-list>"
    f'<part id="P1"><measure number="1">{ATTRIBUTES}{note("C")}</measure></part></score-partwise>'
)

UNUSABLE = {
    "empty part list": EMPTY_PART_LIST,
    "part without measures": PART_WITHOUT_MEASURES,
    "namespaced root": NAMESPACED,
    "part not in the part list": UNDECLARED_PART,
    "listed part without music": MISSING_PART,
}


class TestRenderableScore:
    @pytest.mark.parametrize("text", UNUSABLE.values(), ids=UNUSABLE.keys())
    def test_unusable_score_is_invalid_input(self, text):
        with pytest.raises(ProcessingError) as error:
            score_check.renderable_score(text)
        assert error.value.error_code == "INVALID_INPUT"

    def test_errors_name_the_part(self):
        with pytest.raises(ProcessingError, match="P2"):
            score_check.renderable_score(UNDECLARED_PART)
        with pytest.raises(ProcessingError, match="P2"):
            score_check.renderable_score(MISSING_PART)

    def test_timewise_becomes_partwise_with_every_note(self):
        root = ET.fromstring(score_check.renderable_score(TIMEWISE))
        assert root.tag == "score-partwise"
        steps = {
            part.get("id"): [s.text for s in part.iter("step")] for part in root.findall("part")
        }
        assert steps == {"P1": ["C", "D"], "P2": ["E", "F"]}
        assert [m.get("number") for m in root.find("part").findall("measure")] == ["1", "2"]

    def test_partwise_score_is_returned_unchanged(self):
        assert score_check.renderable_score(VALID_MUSICXML) == VALID_MUSICXML


class TestRenderTools:
    @pytest.mark.parametrize("tool, extra", [
        ("render_to_pdf", {}),
        ("render_to_image", {"format": "svg"}),
        ("render_page_svg", {"page": 1, "width_px": 800, "zoom": 1}),
        ("get_pdf", {}),
    ])
    @pytest.mark.parametrize("text", UNUSABLE.values(), ids=UNUSABLE.keys())
    async def test_unusable_score_is_an_error_in_every_render_tool(self, tool, extra, text):
        result = await call_tool_result(tool, {"musicxml": text, **extra})
        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_INPUT"

    def test_timewise_score_draws_every_part(self):
        page = SvgPageRenderer().render(TIMEWISE, 1, 1000, 1)
        assert page["svg"].count('class="note"') == 4


class _BlankToolkit:
    """A toolkit that loads anything and draws a page without a single measure."""

    def setOptions(self, options):
        pass

    def setResourcePath(self, path):
        pass

    def loadData(self, text):
        return True

    def getPageCount(self):
        return 1

    def renderToSVG(self, page):
        return '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="100px"></svg>'


class TestBlankPageNet:
    """Whatever slips past the check: a first page without measures is not a success."""

    @pytest.mark.parametrize("fmt", ["pdf", "png", "svg"])
    def test_a_page_without_measures_is_an_error(self, fmt, tmp_path, monkeypatch):
        monkeypatch.setattr(engine, "_MUSESCORE_CMD", None)
        monkeypatch.setattr(engine, "_verovio_toolkit", _BlankToolkit)
        out = str(tmp_path / f"out.{fmt}")
        with pytest.raises(ProcessingError) as error:
            if fmt == "pdf":
                engine.render_to_pdf(VALID_MUSICXML, out)
            else:
                engine.render_to_image(VALID_MUSICXML, 1, fmt, 96, out)
        assert error.value.error_code == "PROCESSING_FAILED"
        assert not list(tmp_path.iterdir())
