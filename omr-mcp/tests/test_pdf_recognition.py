"""PDF handouts through the server: recognize_sheets, start_recognition, previews, capabilities
and health (UX plan S1). Rasterizing is real (pypdfium2 from the dev environment); OMR is stubbed."""

import asyncio
import json
import sys
import time
from pathlib import Path

import jsonschema
import pytest

import omr_mcp.server as srv

from .test_recognition_review import XML, _ctx, _page_image, _tools


@pytest.fixture(autouse=True)
def output_root(tmp_path, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path / "out"))
    # The test images live in tmp_path, outside the output root: a configured input folder.
    monkeypatch.setenv("SHEET_MUSIC_INPUT_ROOTS", str(tmp_path))


@pytest.fixture
def seen(monkeypatch):
    """Records the page paths the engine receives, and whether each file existed then."""
    record = {"paths": [], "existed": []}

    def fake(paths, engine="oemer", **kwargs):
        record["paths"] = [str(p) for p in paths]
        record["existed"] = [Path(p).is_file() for p in paths]
        return {
            "musicxml": XML,
            "metadata": {"page_count": len(paths), "staves_detected": 1, "measures": 4,
                         "processing_time_ms": 1, "engine": engine},
        }

    monkeypatch.setattr(srv, "recognize_images", fake)
    return record


@pytest.fixture
def no_pdfium(monkeypatch):
    monkeypatch.setitem(sys.modules, "pypdfium2", None)


def _call(name, arguments, ctx=None):
    return asyncio.run(srv.call_tool_result(name, arguments, ctx))


def _wait(job_id):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        status = _call("get_recognition_job", {"job_id": job_id}).structured_content
        if status["state"] in {"succeeded", "partial", "failed"}:
            return status
        time.sleep(0.01)
    raise AssertionError("job did not finish")


def _wait_removed(path: Path) -> None:
    # The worker marks the job finished before its cleanup runs, so poll.
    deadline = time.monotonic() + 5
    while path.exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not path.exists(), f"{path} was not cleaned up"


class TestRecognizeSheetsWithPdf:
    def test_expands_pages_in_order_and_reports_page_sources(self, make_pdf, seen):
        pdf = make_pdf(3)

        result = _call("recognize_sheets", {"images": [str(pdf)]}, _ctx(ui=False))

        assert not result.is_error
        assert [Path(p).name for p in seen["paths"]] == ["page-001.png", "page-002.png", "page-003.png"]
        assert seen["existed"] == [True, True, True]
        expected = [{"file": "handout.pdf", "page": n} for n in (1, 2, 3)]
        assert result.structured_content["page_sources"] == expected
        assert json.loads(result.content[0].text)["page_sources"] == expected
        jsonschema.validate(result.structured_content, _tools()["recognize_sheets"].output_schema)

    def test_page_files_are_removed_afterwards(self, make_pdf, seen):
        _call("recognize_sheets", {"images": [str(make_pdf(2))]}, _ctx(ui=False))

        assert not Path(seen["paths"][0]).parent.exists()

    def test_mixed_list_keeps_order(self, make_pdf, seen, tmp_path):
        png = _page_image(tmp_path, "b.png", (100, 100))
        pdf = make_pdf(2, "a.pdf")

        result = _call("recognize_sheets", {"images": [str(pdf), str(png)]}, _ctx(ui=False))

        assert [Path(p).name for p in seen["paths"]] == ["page-001.png", "page-002.png", "b.png"]
        assert result.structured_content["page_sources"] == [
            {"file": "a.pdf", "page": 1},
            {"file": "a.pdf", "page": 2},
            {"file": "b.png", "page": 1},
        ]

    def test_images_alone_carry_no_page_sources(self, seen, tmp_path):
        png = _page_image(tmp_path, "b.png", (100, 100))

        result = _call("recognize_sheets", {"images": [str(png)]}, _ctx(ui=False))

        assert "page_sources" not in result.structured_content

    def test_without_the_extra_the_error_names_it(self, make_pdf, seen, no_pdfium):
        result = _call("recognize_sheets", {"images": [str(make_pdf(1))]}, _ctx(ui=False))

        assert result.is_error
        payload = json.loads(result.content[0].text)
        assert payload["error_code"] == "PDF_SUPPORT_MISSING"
        assert "--extra pdf" in payload["hint"]
        assert seen["paths"] == []

    def test_unreadable_pdf_is_unsupported_format(self, tmp_path, seen):
        bad = tmp_path / "bad.pdf"
        bad.write_bytes(b"%PDF-1.4 broken")

        result = _call("recognize_sheets", {"images": [str(bad)]}, _ctx(ui=False))

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "UNSUPPORTED_FORMAT"

    def test_failed_later_input_removes_earlier_pdf_pages(self, make_pdf, tmp_path, seen):
        bad = tmp_path / "bad.pdf"
        bad.write_bytes(b"%PDF-1.4 broken")
        before = set(Path(tempfile_dir()).glob("omr-pdf-*"))

        _call("recognize_sheets", {"images": [str(make_pdf(2)), str(bad)]}, _ctx(ui=False))

        assert set(Path(tempfile_dir()).glob("omr-pdf-*")) == before

    def test_recognize_sheet_takes_a_one_page_pdf_only(self, make_pdf, monkeypatch):
        monkeypatch.setattr(srv, "recognize_image", lambda path, engine="oemer": {
            "musicxml": XML, "metadata": {"staves_detected": 1, "measures": 1, "engine": engine}})

        ok = _call("recognize_sheet", {"image": str(make_pdf(1))}, _ctx(ui=False))
        many = _call("recognize_sheet", {"image": str(make_pdf(2))}, _ctx(ui=False))

        assert not ok.is_error
        assert ok.structured_content["page_sources"] == [{"file": "handout.pdf", "page": 1}]
        assert many.is_error
        assert json.loads(many.content[0].text)["error_code"] == "INVALID_PARAMETER"


def tempfile_dir():
    import tempfile

    return tempfile.gettempdir()


class TestStartRecognitionWithPdf:
    def test_job_reports_page_sources_serves_previews_and_cleans_pages(self, make_pdf, seen):
        started = _call("start_recognition", {"images": [str(make_pdf(3))]}, _ctx(ui=True))
        job_id = started.structured_content["job_id"]

        status = _wait(job_id)

        assert status["state"] == "succeeded"
        assert status["page_sources"] == [{"file": "handout.pdf", "page": n} for n in (1, 2, 3)]
        assert [p["index"] for p in status["pages"]] == [1, 2, 3]
        jsonschema.validate(status, _tools()["get_recognition_job"].output_schema)
        preview = _call("get_source_preview", {"job_id": job_id, "page": 2}, _ctx(ui=True))
        assert not preview.is_error
        assert preview.structured_content["page"] == 2
        _wait_removed(Path(seen["paths"][0]).parent)

    def test_without_the_extra_the_job_is_refused(self, make_pdf, no_pdfium):
        result = _call("start_recognition", {"images": [str(make_pdf(1))]}, _ctx(ui=True))

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "PDF_SUPPORT_MISSING"


class TestCapabilities:
    @pytest.mark.parametrize("tool", ["list_capabilities", "list_supported_formats"])
    def test_pdf_listed_when_the_rasterizer_imports(self, tool):
        data = json.loads(asyncio.run(srv.call_tool(tool, {}))[0].text)

        assert "pdf" in data["input_formats"]

    @pytest.mark.parametrize("tool", ["list_capabilities", "list_supported_formats"])
    def test_pdf_hidden_without_the_extra(self, tool, no_pdfium):
        data = json.loads(asyncio.run(srv.call_tool(tool, {}))[0].text)

        assert "pdf" not in data["input_formats"]
        assert "png" in data["input_formats"]


def _inline_pdf(pages: int, mime: str = "data:application/pdf;base64,") -> str:
    import base64

    from .conftest import _pdf_bytes

    return mime + base64.b64encode(_pdf_bytes(pages)).decode()


class TestInlinePdf:
    def test_two_page_inline_pdf_yields_two_pages_named_inline_pdf(self, seen):
        result = _call("recognize_sheets", {"images": [_inline_pdf(2)]}, _ctx(ui=False))

        assert not result.is_error
        assert [Path(p).name for p in seen["paths"]] == ["page-001.png", "page-002.png"]
        assert result.structured_content["page_sources"] == [
            {"file": "inline PDF", "page": 1},
            {"file": "inline PDF", "page": 2},
        ]
        assert not Path(seen["paths"][0]).parent.exists()

    def test_pdf_without_mime_is_detected_by_magic(self, seen):
        result = _call("recognize_sheets", {"images": [_inline_pdf(1, "")]}, _ctx(ui=False))

        assert not result.is_error
        assert result.structured_content["page_sources"] == [{"file": "inline PDF", "page": 1}]

    def test_several_inline_pdfs_are_numbered_in_request_order(self, make_pdf, seen, tmp_path):
        png = _page_image(tmp_path, "b.png", (100, 100))
        images = [str(make_pdf(1, "a.pdf")), _inline_pdf(1), str(png), _inline_pdf(2)]

        result = _call("recognize_sheets", {"images": images}, _ctx(ui=False))

        assert [s["file"] for s in result.structured_content["page_sources"]] == [
            "a.pdf", "inline PDF 1", "b.png", "inline PDF 2", "inline PDF 2",
        ]

    def test_invalid_base64_stays_invalid_input(self, seen):
        result = _call(
            "recognize_sheet",
            {"image": "data:application/pdf;base64,@@@@", "format": "base64"},
            _ctx(ui=False),
        )

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_INPUT"

    def test_oversize_decoded_data_is_file_too_large(self, seen, monkeypatch):
        import omr_mcp.utils as utils

        monkeypatch.setattr(utils, "MAX_IMAGE_SIZE", 100)

        result = _call("recognize_sheets", {"images": [_inline_pdf(1)]}, _ctx(ui=False))

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "FILE_TOO_LARGE"
        assert seen["paths"] == []

    def test_without_the_extra_the_error_names_it(self, seen, no_pdfium):
        result = _call("recognize_sheets", {"images": [_inline_pdf(1)]}, _ctx(ui=False))

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "PDF_SUPPORT_MISSING"

    def test_recognize_sheet_takes_a_one_page_inline_pdf(self, monkeypatch):
        monkeypatch.setattr(srv, "recognize_image", lambda path, engine="oemer": {
            "musicxml": XML, "metadata": {"staves_detected": 1, "measures": 1, "engine": engine}})

        result = _call("recognize_sheet", {"image": _inline_pdf(1)}, _ctx(ui=False))

        assert not result.is_error
        assert result.structured_content["page_sources"] == [{"file": "inline PDF", "page": 1}]

    def test_recognize_sheet_rejects_a_two_page_inline_pdf(self, seen):
        result = _call("recognize_sheet", {"image": _inline_pdf(2)}, _ctx(ui=False))

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"

    def test_start_recognition_owns_and_cleans_inline_pdf_pages(self, seen):
        started = _call("start_recognition", {"images": [_inline_pdf(2)]}).structured_content

        status = _wait(started["job_id"])

        assert status["state"] == "succeeded"
        assert status["page_sources"] == [
            {"file": "inline PDF", "page": 1},
            {"file": "inline PDF", "page": 2},
        ]
        _wait_removed(Path(seen["paths"][0]).parent)
