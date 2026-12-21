"""An .mxl output_path receives a real compressed MusicXML archive (OMR-8)."""

from __future__ import annotations

import asyncio
import json
import zipfile

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_image_to_file
from omr_mcp.server import call_tool_result
from sheet_music_mcp_core.references import load_score

from .test_output_commit import _MUSICXML, image, root, runner  # noqa: F401 (fixtures)


def test_an_mxl_output_is_a_compressed_archive_that_load_score_reads(root, image, runner):
    result = recognize_image_to_file(str(image), "song.mxl")

    assert "error" not in result, result
    written = root / "song.mxl"
    assert zipfile.is_zipfile(written)
    with zipfile.ZipFile(written) as archive:
        assert archive.namelist()[0] == "mimetype"
        assert archive.read("mimetype") == b"application/vnd.recordare.musicxml"
        assert archive.getinfo("mimetype").compress_type == zipfile.ZIP_STORED
    loaded = asyncio.run(load_score({"musicxml_path": str(written)}, None))
    assert loaded == _MUSICXML


def test_the_tool_reads_back_the_mxl_for_its_summary(root, image, runner):
    result = asyncio.run(
        call_tool_result("recognize_sheet_to_file", {"input_path": str(image), "output_path": "song.mxl"})
    )

    assert not result.is_error
    payload = json.loads(result.content[0].text)
    assert payload["score_summary"] is not None
    assert payload["score_summary"]["parts"]


def test_a_musicxml_output_stays_plain_text(root, image, runner):
    recognize_image_to_file(str(image), "song.musicxml")

    assert (root / "song.musicxml").read_text(encoding="utf-8") == _MUSICXML
