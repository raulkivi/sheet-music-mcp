"""``score_id`` in render results and the app-only ``get_score_xml`` (MCP Apps plan, APP-1, APP-9).

The Score Viewer opens on a ``render_to_pdf`` or ``render_to_image`` call. With ``musicxml_path``
it has no score of its own, so each successful render answers with an opaque ``score_id`` and the
viewer fetches the score as rendered (``measures`` and ``parts`` applied) by that id. No path
reaches the page and the id is not a path.
"""

from pathlib import Path

import pytest

import render_mcp.server as server
from render_mcp.server import call_tool_result, list_tools

from .test_server import VALID_MUSICXML

TWO_BARS = VALID_MUSICXML.replace(
    "    </measure>\n  </part>",
    "    </measure>\n    <measure number=\"2\">\n      <note>\n        <pitch><step>E</step><octave>5</octave></pitch>\n"
    "        <duration>4</duration><type>whole</type>\n      </note>\n    </measure>\n  </part>",
)


@pytest.fixture(autouse=True)
def output_root(tmp_path, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    return tmp_path


@pytest.fixture(autouse=True)
def fake_render(monkeypatch):
    """The engine writes small files, so the tests need no rendering backend."""

    def fake_pdf(musicxml, output_path, measures=None, **kwargs):
        Path(output_path).write_bytes(b"%PDF-1.4\n%%EOF\n")
        return output_path, 1

    def fake_image(musicxml, page, fmt, dpi, output_path, measures=None, **kwargs):
        Path(output_path).write_text("<svg/>")
        return {"image_path": output_path, "format": fmt, "page": page, "total_pages": 1, "backend": "verovio"}

    monkeypatch.setattr(server, "render_to_pdf", fake_pdf)
    monkeypatch.setattr(server, "render_to_image", fake_image)
    monkeypatch.setattr(server, "score_book", server.RenderedScores())


def _score_file(root: Path, text: str = TWO_BARS) -> str:
    path = root / "satb.musicxml"
    path.write_text(text, encoding="utf-8")
    return str(path)


async def _fetch(score_id):
    return await call_tool_result("get_score_xml", {"score_id": score_id})


class TestScoreId:
    async def test_a_pdf_render_from_a_path_returns_a_score_id_that_is_not_a_path(self, output_root):
        result = await call_tool_result("render_to_pdf", {"musicxml_path": _score_file(output_root)})
        score_id = result.structured_content["score_id"]
        assert isinstance(score_id, str) and score_id
        assert "/" not in score_id and "satb" not in score_id

    async def test_an_image_render_returns_a_score_id(self, output_root):
        result = await call_tool_result(
            "render_to_image", {"musicxml_path": _score_file(output_root), "format": "svg"}
        )
        assert isinstance(result.structured_content["score_id"], str)

    async def test_a_failed_render_returns_no_score_id(self, output_root):
        result = await call_tool_result("render_to_pdf", {"musicxml_path": str(output_root / "missing.musicxml")})
        assert result.is_error
        assert result.structured_content is None


class TestGetScoreXml:
    async def test_returns_the_score_the_render_read(self, output_root):
        made = await call_tool_result("render_to_pdf", {"musicxml_path": _score_file(output_root)})
        score_id = made.structured_content["score_id"]
        fetched = await _fetch(score_id)
        assert not fetched.is_error
        assert fetched.structured_content["score_id"] == score_id
        xml = fetched.structured_content["musicxml"]
        assert "<step>C</step>" in xml and "<step>E</step>" in xml

    async def test_returns_only_the_rendered_measures(self, output_root):
        made = await call_tool_result(
            "render_to_pdf", {"musicxml_path": _score_file(output_root), "measures": [2, 2]}
        )
        xml = (await _fetch(made.structured_content["score_id"])).structured_content["musicxml"]
        assert "<step>E</step>" in xml
        assert "<step>C</step>" not in xml

    async def test_unknown_id_is_invalid_parameter(self):
        result = await _fetch("no-such-score")
        assert result.is_error
        assert '"error_code": "INVALID_PARAMETER"' in result.content[0].text

    async def test_is_app_only_and_linked_to_the_viewer_when_packaged(self, packaged_ui):
        tool = next(t for t in await list_tools() if t.name == "get_score_xml")
        assert tool.meta == {"ui": {"resourceUri": "ui://render/score-viewer", "visibility": ["app"]}}
        assert tool.input_schema["required"] == ["score_id"]
        assert "get_score_xml" in server.APP_ONLY_TOOLS

    async def test_entries_are_bounded(self, output_root):
        book = server.RenderedScores(max_entries=2)
        ids = [book.remember(f"<score-partwise>{n}</score-partwise>") for n in range(3)]
        with pytest.raises(server.ProcessingError):
            book.get(ids[0])
        assert book.get(ids[2]).musicxml.startswith("<score-partwise>2")


class TestBlockingWork:
    async def test_the_score_is_prepared_through_the_shared_blocking_pool(self, output_root, monkeypatch):
        """Work off the event loop goes through core's run_blocking, as every other tool does."""
        rendered = await call_tool_result("render_to_pdf", {"musicxml_path": _score_file(output_root)})
        seen = []
        real = server.run_blocking

        async def spy(function, /, *args, **kwargs):
            seen.append(function)
            return await real(function, *args, **kwargs)

        monkeypatch.setattr(server, "run_blocking", spy)
        result = await _fetch(rendered.structured_content["score_id"])
        assert not result.is_error
        assert server.prepared_score in seen
