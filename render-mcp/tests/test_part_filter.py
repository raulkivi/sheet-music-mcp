"""Server-side part selection for text-only clients (remediation plan, P3).

``render_to_pdf`` and ``render_to_image`` take ``parts`` (IDs, names or voices, resolved with the
core's shared resolver) and draw only those parts, as the Score Viewer's part filter does.
"""

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

import render_mcp.server as server
from render_mcp.engine import ProcessingError
from render_mcp.part_filter import keep_parts
from render_mcp.server import call_tool_result

FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores" / "satb01_c_major_44.musicxml"


def satb() -> str:
    return FIXTURE.read_text(encoding="utf-8")


def part_ids(text: str) -> tuple[list[str], list[str]]:
    root = ET.fromstring(text.encode("utf-8"))
    return [p.get("id") for p in root.iterfind("part-list/score-part")], [p.get("id") for p in root.iterfind("part")]


class TestKeepParts:
    def test_keeps_the_resolved_parts_in_score_order(self):
        listed, music = part_ids(keep_parts(satb(), ["Bass", "S"]))
        assert listed == music
        assert len(listed) == 2
        names = {p.findtext("part-name") for p in ET.fromstring(keep_parts(satb(), ["Bass", "S"]).encode()).iterfind("part-list/score-part")}
        assert names == {"Soprano", "Bass"}

    def test_unknown_part_is_invalid_parameter_with_the_choices(self):
        with pytest.raises(ProcessingError) as error:
            keep_parts(satb(), ["Viola"])
        assert error.value.error_code == "INVALID_PARAMETER"
        assert "Viola" in str(error.value)

    def test_none_keeps_the_score_unchanged(self):
        assert keep_parts(satb(), None) == satb()


class TestRenderTools:
    @pytest.mark.parametrize("tool", ["render_to_pdf", "render_to_image"])
    async def test_engine_receives_only_the_selected_parts(self, tool, monkeypatch, tmp_path):
        received = {}

        def pdf(text, path, **kwargs):
            received.update(kwargs)
            Path(path).write_bytes(b"%PDF")
            return path, 1

        def image(text, page, fmt, dpi, path, **kwargs):
            received.update(kwargs)
            Path(path).write_bytes(b"<svg/>")
            return {"image_path": path, "format": fmt, "page": page, "total_pages": 1, "backend": "verovio"}

        monkeypatch.setattr(server, "render_to_pdf", pdf)
        monkeypatch.setattr(server, "render_to_image", image)
        result = await call_tool_result(tool, {"musicxml": satb(), "parts": ["Alto"]})
        assert not result.is_error, result.content
        assert received["parts"] == ["Alto"]

    @pytest.mark.parametrize("tool", ["render_to_pdf", "render_to_image"])
    async def test_unknown_part_is_an_error(self, tool):
        result = await call_tool_result(tool, {"musicxml": satb(), "parts": ["Viola"]})
        assert result.is_error
        data = json.loads(result.content[0].text)
        assert data["error_code"] == "INVALID_PARAMETER"

    @pytest.mark.integration
    def test_real_svg_draws_only_the_selected_part(self, tmp_path):
        from render_mcp.engine import render_to_image

        out = tmp_path / "alto.svg"
        render_to_image(satb(), 1, "svg", 96, str(out), parts=["Alto"])
        svg = out.read_text(encoding="utf-8")
        assert "Alto" in svg and "Soprano" not in svg and "Tenor" not in svg
