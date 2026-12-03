"""PDF handouts: rasterize_pdf and the PDF branch of validate_image_path (UX plan S1)."""

import sys

import pytest
from PIL import Image
from sheet_music_mcp_core.errors import ProcessingError

from omr_mcp import utils


@pytest.fixture
def no_pdfium(monkeypatch):
    """Simulates an install without the ``pdf`` extra."""
    monkeypatch.setitem(sys.modules, "pypdfium2", None)


class TestRasterizePdf:
    def test_one_png_per_page_in_order(self, make_pdf):
        pages = utils.rasterize_pdf(make_pdf(3), dpi=72)
        try:
            assert [p.name for p in pages] == ["page-001.png", "page-002.png", "page-003.png"]
            assert len({p.parent for p in pages}) == 1
            with Image.open(pages[0]) as img:
                assert img.size == (595, 842)
        finally:
            utils.cleanup_pdf_pages(pages)

    def test_default_is_300_dpi(self, make_pdf):
        pages = utils.rasterize_pdf(make_pdf(1))
        try:
            with Image.open(pages[0]) as img:
                # A4 at 300 DPI, to within a pixel of rounding.
                assert abs(img.size[0] - 2480) <= 1 and abs(img.size[1] - 3508) <= 1
        finally:
            utils.cleanup_pdf_pages(pages)

    def test_cleanup_removes_pages_and_folder(self, make_pdf):
        pages = utils.rasterize_pdf(make_pdf(2), dpi=36)
        folder = pages[0].parent
        utils.cleanup_pdf_pages(pages)
        assert not folder.exists()

    def test_empty_pdf_is_unsupported_and_leaves_nothing(self, make_pdf, tmp_path):
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(make_pdf(0))
        assert raised.value.error_code == "UNSUPPORTED_FORMAT"

    def test_corrupt_pdf_is_unsupported(self, tmp_path):
        bad = tmp_path / "bad.pdf"
        bad.write_bytes(b"%PDF-1.4 not really")
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(bad)
        assert raised.value.error_code == "UNSUPPORTED_FORMAT"

    def test_encrypted_pdf_is_unsupported(self, make_pdf, monkeypatch):
        import pypdfium2

        def locked(*args, **kwargs):
            raise pypdfium2.PdfiumError("Failed to load document (PDFium: Incorrect password error).")

        monkeypatch.setattr(pypdfium2, "PdfDocument", locked)
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(make_pdf(1))
        assert raised.value.error_code == "UNSUPPORTED_FORMAT"

    def test_without_the_extra_names_it(self, make_pdf, no_pdfium):
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(make_pdf(1))
        assert raised.value.error_code == "PDF_SUPPORT_MISSING"
        assert "--extra pdf" in raised.value.hint


class TestPdfFormat:
    def test_image_formats_are_unchanged(self):
        assert utils.SUPPORTED_IMAGE_FORMATS == {".png", ".jpg", ".jpeg"}
        assert utils.SUPPORTED_SOURCE_FORMATS == utils.SUPPORTED_IMAGE_FORMATS | {".pdf"}

    def test_pdf_support_available_follows_the_import(self, no_pdfium):
        assert utils.pdf_support_available() is False

    def test_validate_accepts_pdf_when_available(self, make_pdf):
        assert utils.pdf_support_available() is True
        assert utils.validate_image_path(str(make_pdf(1))) == (True, None)

    def test_validate_rejects_pdf_without_the_extra(self, make_pdf, no_pdfium):
        ok, error = utils.validate_image_path(str(make_pdf(1)))
        assert ok is False
        assert "Unsupported format" in error


class TestPdfLimits:
    def test_too_many_pages_are_refused(self, make_pdf, monkeypatch):
        monkeypatch.setattr(utils, "MAX_PDF_PAGES", 2)
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(make_pdf(3), dpi=36)
        assert raised.value.error_code == "INVALID_INPUT"
        assert "2" in str(raised.value)

    def test_oversized_file_is_refused_before_it_is_opened(self, make_pdf, monkeypatch):
        monkeypatch.setattr(utils, "MAX_IMAGE_SIZE", 10)
        with pytest.raises(ProcessingError) as raised:
            utils.rasterize_pdf(make_pdf(1))
        assert raised.value.error_code == "FILE_TOO_LARGE"

    def test_huge_page_is_scaled_down_to_the_pixel_limit(self, tmp_path):
        from tests.conftest import _pdf_bytes

        # A 14400 x 14400 pt page would be 60000 px square at 300 DPI.
        huge = tmp_path / "huge.pdf"
        huge.write_bytes(_pdf_bytes(1).replace(b"[0 0 595 842]", b"[0 0 14400 14400]"))
        pages = utils.rasterize_pdf(huge)
        try:
            with Image.open(pages[0]) as img:
                assert max(img.size) <= utils.MAX_PAGE_LONG_SIDE_PX
        finally:
            utils.cleanup_pdf_pages(pages)
