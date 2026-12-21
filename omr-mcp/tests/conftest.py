"""pytest configuration for omr-mcp tests."""

import base64
import io

import pytest
from PIL import Image
from sheet_music_mcp_core.artifacts import InMemoryArtifactStore
from sheet_music_mcp_core.ui import InMemoryAssetSource, UiRegistry

import omr_mcp.server as server
from omr_mcp.previews import ReviewJobs

def _png(size) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, "white").save(buffer, format="PNG")
    return buffer.getvalue()


# Real, readable PNGs for tests whose engine is a fake: the FR-5 checks open every input (OMR-11).
TINY_PNG = _png((4, 4))
# Long enough for the Audiveris resolution pre-check to pass without a warning.
AUDIVERIS_PNG = _png((2600, 40))

REVIEW_HTML = "<!doctype html><title>Recognition Review</title>"
REHEARSAL_HTML = "<!doctype html><title>Rehearsal Studio</title>"
SETUP_HTML = "<!doctype html><title>Setup Doctor</title>"


@pytest.fixture
def inline_png_base64() -> str:
    image = Image.new("RGB", (4, 4), "white")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def registry(*, packaged: bool) -> UiRegistry:
    """The server's UI registry over in-memory assets, with or without the built app."""
    assets = (
        {
            server.RECOGNITION_REVIEW.asset: REVIEW_HTML,
            server.SETUP_DOCTOR.asset: SETUP_HTML,
        }
        if packaged
        else {}
    )
    return UiRegistry(
        [server.RECOGNITION_REVIEW, server.SETUP_DOCTOR],
        InMemoryAssetSource(assets),
    )


@pytest.fixture(autouse=True)
def isolated_output_root(tmp_path, monkeypatch):
    """Default output root for every test, so a default output path never lands in the home folder.

    Input images must be inside the read roots: with tmp_path as the output root, images written
    to tmp_path are readable. No SHEET_MUSIC_INPUT_ROOTS from the developer's environment applies.
    """
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)


@pytest.fixture(autouse=True)
def unpackaged_ui(monkeypatch):
    """Tests see a source checkout without a UI build, whatever a local build left behind."""
    monkeypatch.setattr(server, "ui_registry", registry(packaged=False))


@pytest.fixture
def packaged_ui(monkeypatch):
    """The Recognition Review HTML is packaged, as in a released wheel."""
    monkeypatch.setattr(server, "ui_registry", registry(packaged=True))


@pytest.fixture(autouse=True)
def artifact_store(monkeypatch):
    """Previews go to memory and every test starts with no jobs."""
    store = InMemoryArtifactStore()
    monkeypatch.setattr(server, "artifact_store", store)
    monkeypatch.setattr(server, "review_jobs", ReviewJobs())
    monkeypatch.setattr(
        server,
        "recognition_jobs",
        server.RecognitionJobs(
            server._run_recognition_job,
            server._publish_recognition_job,
            lambda job_id: server.review_jobs.discard(job_id),
            server._cleanup_owned_paths,
        ),
    )
    return store


def pytest_collection_modifyitems(config, items):
    """Skip integration-marked tests unless explicitly requested with -m integration."""
    mark_expr = config.option.markexpr if hasattr(config.option, "markexpr") else ""
    if mark_expr == "integration":
        return  # user is explicitly running integration tests — don't skip

    skip_integration = pytest.mark.skip(
        reason="Integration test — run with: uv run pytest tests/ -v -m integration"
    )
    for item in items:
        if item.get_closest_marker("integration"):
            item.add_marker(skip_integration)


def _pdf_bytes(pages: int) -> bytes:
    """A minimal valid PDF with ``pages`` blank A4 pages (hand-written; no PDF library needed)."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + i} 0 R" for i in range(pages))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {pages} >>")
    objects += ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>"] * pages
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


@pytest.fixture
def make_pdf(tmp_path):
    """``make_pdf(pages, name="handout.pdf")`` writes a blank-page PDF under tmp_path."""

    def make(pages: int = 3, name: str = "handout.pdf"):
        path = tmp_path / name
        path.write_bytes(_pdf_bytes(pages))
        return path

    return make
