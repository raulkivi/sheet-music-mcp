import os
import signal
import threading
import time
import re
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from defusedxml.ElementTree import fromstring as _fromstring  # type: ignore[import-untyped]
from pathlib import Path
import hashlib
import logging
from collections.abc import Callable
from contextlib import contextmanager
from typing import Any, Optional

from sheet_music_mcp_core.errors import ProcessingError, error_payload, public_message
from sheet_music_mcp_core.output_commit import OutputCommitter
from sheet_music_mcp_core.paths import max_score_bytes
from sheet_music_mcp_core.scores import read_score_file

from .onnx_compat import fix_negative_convtranspose_pads
from .page_merge import MergedScore, PageMerger
from .score_output import encode_score, output_target
from .stale_temp import private_temp_prefix
from .utils import RESOLUTION_HINT, RefusedInput, ResolutionCheck, check_image_file, check_resolution

logger = logging.getLogger(__name__)

# oemer always prefers the CUDA execution provider on Linux/Windows when a
# GPU is visible. onnxruntime's CUDA provider has been observed to hard-abort
# (a native crash, not a catchable Python exception) on hosts where the
# driver's CUDA runtime doesn't line up with the onnxruntime-gpu build.
# Hiding the GPU makes onnxruntime fall back to CPU cleanly instead. Uses
# setdefault so an operator who has deliberately set CUDA_VISIBLE_DEVICES is
# still respected.
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")

_AUDIVERIS_VERSION = "5.11.0"
_AUDIVERIS_DEB_URL = (
    f"https://github.com/Audiveris/audiveris/releases/download/"
    f"{_AUDIVERIS_VERSION}/Audiveris-{_AUDIVERIS_VERSION}-ubuntu24.04-x86_64.deb"
)
# Pinned so a tampered or substituted download is never extracted. Update together with
# _AUDIVERIS_VERSION (sha256sum of the .deb from the GitHub release).
_AUDIVERIS_DEB_SHA256 = "f20113aaa33b3149ec8d6a09b2a7963360e65fafd92d69389987a85bbc3ec7a3"
_AUDIVERIS_TIMEOUT_SECONDS = 300
# After SIGTERM, how long the Audiveris process group gets before SIGKILL.
_AUDIVERIS_TERM_GRACE_SECONDS = 5


class RecognitionCanceled(Exception):
    """The caller canceled recognition before its result could be published."""


_cancel_context: threading.local = threading.local()


def _current_cancel_event() -> threading.Event | None:
    return getattr(_cancel_context, "event", None)


def _check_canceled() -> None:
    event = _current_cancel_event()
    if event is not None and event.is_set():
        raise RecognitionCanceled("Recognition canceled.")


_workspace_context: threading.local = threading.local()


@contextmanager
def _engine_workspace():
    """A temporary folder that holds every engine output folder of one recognition and is removed
    with everything in it once the result has been read (OMR-12)."""
    with tempfile.TemporaryDirectory(prefix=private_temp_prefix("omr-engine-"), ignore_cleanup_errors=True) as folder:
        previous = getattr(_workspace_context, "folder", None)
        _workspace_context.folder = folder
        try:
            yield folder
        finally:
            _workspace_context.folder = previous


def _engine_output_dir(prefix: str) -> str:
    """A new output folder for an engine run, inside the current workspace when there is one."""
    return tempfile.mkdtemp(prefix=prefix, dir=getattr(_workspace_context, "folder", None))


def _oemer_checkpoint_path() -> Optional[Path]:
    """Return the path oemer stores its downloaded model checkpoints under.

    oemer caches checkpoints inside its own installed package directory
    (``MODULE_PATH/checkpoints/...``), not under the user's home directory.
    """
    try:
        from oemer import MODULE_PATH  # type: ignore[import-untyped]
    except ImportError:
        return None
    return Path(MODULE_PATH) / "checkpoints" / "unet_big" / "model.onnx"


def _audiveris_home() -> Path:
    """Cache directory Audiveris is downloaded/extracted into on first use."""
    override = os.environ.get("OMR_AUDIVERIS_HOME")
    if override:
        return Path(override)
    return Path.home() / ".cache" / "omr-mcp" / "audiveris"


def _audiveris_binary_path() -> Path:
    return _audiveris_home() / "opt" / "audiveris" / "bin" / "Audiveris"


def health_check() -> dict[str, Any]:
    """Check runtime dependencies and return a human-readable status summary.

    Returns a dict with top-level ``status`` ("ok" or "degraded") and a
    ``checks`` mapping with per-dependency results.  Does not import oemer
    beyond a simple availability probe so it stays fast.
    """
    checks: dict[str, dict[str, Any]] = {}

    # --- oemer availability ---
    try:
        import oemer  # noqa: F401  # type: ignore[import-untyped]
        from importlib.metadata import version as pkg_version
        try:
            oemer_version = pkg_version("oemer")
        except Exception:
            oemer_version = "unknown"
        checks["oemer"] = {"status": "ok", "version": oemer_version}
    except ImportError as exc:
        checks["oemer"] = {
            "status": "missing",
            "error": str(exc),
            "hint": "Run 'uv sync' inside omr-mcp/ to install dependencies.",
        }

    # --- oemer model cache ---
    checkpoint_path = _oemer_checkpoint_path()

    if checkpoint_path is not None and checkpoint_path.exists():
        checks["model_cache"] = {
            "status": "ok",
            "path": str(checkpoint_path.parent.parent),
            "note": "Model cache found — ready to recognise sheet music.",
        }
    else:
        checks["model_cache"] = {
            "status": "missing",
            "path": None,
            "note": (
                "Model cache not found. On first use oemer will download ~100 MB of "
                "model checkpoints (this may take 5–10 minutes). Subsequent runs are fast."
            ),
        }

    # --- Audiveris (optional alternate engine) ---
    # Not required for the server to function (default engine is oemer), so its absence
    # doesn't affect overall status — only oemer/model_cache are load-bearing there.
    audiveris_binary = _audiveris_binary_path()
    if audiveris_binary.exists():
        checks["audiveris"] = {
            "status": "ok",
            "path": str(audiveris_binary),
            "version": _AUDIVERIS_VERSION,
            "note": "Optional alternate engine (engine=\"audiveris\") — ready to use.",
        }
    else:
        checks["audiveris"] = {
            "status": "not_installed",
            "path": None,
            "note": (
                "Optional alternate engine, better suited to multi-staff (SATB) scores "
                "than oemer. Not required — downloads automatically (~80 MB) on first use "
                "of engine=\"audiveris\"."
            ),
        }

    # --- PDF pages (optional extra) ---
    try:
        import pypdfium2  # noqa: F401
        from importlib.metadata import version as pkg_version

        checks["pdf"] = {"status": "ok", "version": pkg_version("pypdfium2")}
    except ImportError:
        checks["pdf"] = {"status": "not_installed", "note": "Install the extra: uv sync --extra pdf"}

    overall = "ok" if checks["oemer"]["status"] == "ok" and checks["model_cache"]["status"] == "ok" else "degraded"
    return {"status": overall, "checks": checks}


def _extract_musicxml_metadata(musicxml_content: str) -> dict[str, Any]:
    """Extract metadata from MusicXML content."""
    metadata = {}

    # Count staves (parts)
    staves_matches = re.findall(r'<part\s+id=', musicxml_content)
    metadata["staves_detected"] = len(staves_matches) if staves_matches else 0

    metadata["measures"] = _count_measures(musicxml_content)
    return metadata


def _count_measures(musicxml_content: str) -> int:
    """Measures of the longest part, counted by position: labels such as "X1", a pickup numbered 0
    or a number repeated on a later page never change the count (OMR-2)."""
    try:
        root = _fromstring(musicxml_content)
    except Exception:
        # Text that does not parse: count the distinct numeric labels as before.
        return len(set(re.findall(r'<measure\s[^>]*?number="(\d+)"', musicxml_content)))
    parts = list(root.iter("part"))
    if not parts:
        return len(root.findall("measure"))
    return max(len(part.findall("measure")) for part in parts)


def _ensure_oemer_checkpoints() -> None:
    """Download oemer's model checkpoints on first use (~100 MB, one-time)."""
    from oemer.ete import CHECKPOINTS_URL, download_file  # type: ignore[import-untyped]

    checkpoint_path = _oemer_checkpoint_path()
    if checkpoint_path is None or checkpoint_path.exists():
        return

    logger.info("Downloading oemer model checkpoints (first run only, ~100 MB)...")
    module_path = checkpoint_path.parent.parent
    for title, url in CHECKPOINTS_URL.items():
        save_dir = "unet_big" if title.startswith("1st") else "seg_net"
        save_path = module_path / save_dir / title.split("_")[1]
        download_file(title, url, str(save_path))


_OEMER_LOCK = threading.Lock()
_AUDIVERIS_INSTALL_LOCK = threading.Lock()


def _run_oemer(image_path: str) -> str:
    with _OEMER_LOCK:
        return _run_oemer_serialized(image_path)


def _run_oemer_serialized(image_path: str) -> str:
    """Run oemer on an image and return the output path."""
    from argparse import Namespace
    from oemer.ete import clear_data, extract  # type: ignore[import-untyped]

    _check_canceled()
    _ensure_oemer_checkpoints()
    # Runs every time, not only after a download: checkpoints cached by an
    # older omr-mcp are still unpatched. A no-op once the model is fixed.
    checkpoint_path = _oemer_checkpoint_path()
    if checkpoint_path is not None:
        fix_negative_convtranspose_pads(checkpoint_path)

    output_dir = _engine_output_dir("oemer_")
    args = Namespace(
        img_path=image_path,
        output_path=output_dir,
        use_tf=False,
        save_cache=False,
        without_deskew=False,
    )
    # oemer keeps prediction state in module-level layers between calls —
    # clear it first so consecutive recognitions don't see stale data.
    _check_canceled()
    clear_data()
    result = extract(args)
    _check_canceled()
    return result


def _ensure_audiveris_installed() -> Path:
    """Download and extract Audiveris on first use (~80 MB download, ~190 MB extracted).

    Audiveris ships as a self-contained Ubuntu .deb bundling its own JRE — extracted
    directly with ``dpkg-deb -x`` into a user cache dir rather than a system-wide
    ``dpkg -i``/``apt install``, so this never needs root and never touches system
    package state (unlike system libraries the other servers depend on via apt).
    """
    binary = _audiveris_binary_path()
    if binary.exists():
        return binary

    with _AUDIVERIS_INSTALL_LOCK:
        binary = _audiveris_binary_path()
        if binary.exists():
            return binary
        home = _audiveris_home()
        home.mkdir(parents=True, exist_ok=True)
        deb_path = home / "audiveris.deb"

        logger.info(
            "Downloading Audiveris OMR engine "
            f"(first run only, ~80 MB): {_AUDIVERIS_DEB_URL}"
        )
        urllib.request.urlretrieve(_AUDIVERIS_DEB_URL, deb_path)

        try:
            digest = hashlib.sha256(deb_path.read_bytes()).hexdigest()
            if digest != _AUDIVERIS_DEB_SHA256:
                raise RuntimeError(
                    "Audiveris download failed the SHA-256 check "
                    f"(got {digest}); not extracting it."
                )
            subprocess.run(
                ["dpkg-deb", "-x", str(deb_path), str(home)],
                check=True, capture_output=True, text=True,
            )
        except FileNotFoundError:
            raise RuntimeError(
                "'dpkg-deb' is required to install the Audiveris engine but was not found. "
                "It ships with dpkg on Debian/Ubuntu; on other distributions, extract "
                f"{deb_path} manually into {home}."
            )
        except subprocess.CalledProcessError as e:
            raise RuntimeError(f"Failed to extract Audiveris package: {e.stderr}")
        finally:
            deb_path.unlink(missing_ok=True)

        if not binary.exists():
            raise RuntimeError(
                f"Audiveris extraction completed but expected binary not found at {binary}"
            )
        return binary


def _run_audiveris(image_path: str) -> str:
    """Run Audiveris on an image and return the path to the exported MusicXML.

    Unlike oemer, Audiveris genuinely needs adequate source resolution — it refuses
    to process an image below ~300 DPI (interline value too small to reliably detect
    staff lines) rather than silently degrading, so a low-resolution input surfaces
    as a clear failure here instead of a garbled result.
    """
    binary = _ensure_audiveris_installed()
    output_dir = _engine_output_dir("audiveris_")

    command = [str(binary), "-batch", "-export", "-output", output_dir, image_path]
    log_path = Path(output_dir) / "audiveris.log"
    with log_path.open("w+", encoding="utf-8", errors="replace") as log:
        _run_audiveris_process(command, log, _current_cancel_event())
        log.flush()
        log.seek(0)
        log_text = log.read()

    stem = Path(image_path).stem
    mxl_path = Path(output_dir) / f"{stem}.mxl"
    if not mxl_path.exists():
        # Audiveris can exit 0 even when it rejects every sheet (e.g. resolution too
        # low), so presence of the expected output file is the real success signal,
        # not the exit code. Its log names local paths: it goes to the server log only.
        logger.warning("Audiveris produced no output. Log tail: %s", log_text[-800:])
        raise RuntimeError(
            "Audiveris did not produce output MusicXML. This usually means the image "
            "resolution was too low for reliable staff-line detection (300+ DPI "
            "recommended) or no recognizable staves were found."
        )

    # Bounded while unpacking: the archive's own size says nothing about the score inside.
    musicxml_content = read_score_file(mxl_path, max_bytes=max_score_bytes())

    result_path = Path(output_dir) / f"{stem}.musicxml"
    result_path.write_text(musicxml_content, encoding="utf-8")
    return str(result_path)


def _run_audiveris_process(command: list[str], log, cancel: threading.Event | None) -> None:
    """Run Audiveris in its own process group until it exits, is canceled or runs out of time.

    On cancel or timeout the whole group is stopped (``_stop_process_group``), so neither the
    launcher nor a JVM it started keeps running (OMR-13). Errors name no path.
    """
    process = subprocess.Popen(
        command,
        stdout=log,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    deadline = time.monotonic() + _AUDIVERIS_TIMEOUT_SECONDS
    try:
        while process.poll() is None:
            if cancel is not None and cancel.wait(0.05):
                raise RecognitionCanceled("Recognition canceled.")
            if cancel is None:
                time.sleep(0.05)
            if time.monotonic() >= deadline:
                raise RuntimeError(
                    f"Audiveris did not finish within {_AUDIVERIS_TIMEOUT_SECONDS} seconds"
                )
    except BaseException:
        _stop_process_group(process)
        raise


def _stop_process_group(process: subprocess.Popen) -> None:
    """SIGTERM the process group, wait a grace period, then SIGKILL whatever is left of it."""
    killpg = getattr(os, "killpg", None)
    if killpg is None:  # no process groups (Windows): stop the launcher itself
        process.kill()
        process.wait()
        return
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            killpg(process.pid, sig)
        except (ProcessLookupError, PermissionError):
            pass
        try:
            process.wait(timeout=_AUDIVERIS_TERM_GRACE_SECONDS)
        except subprocess.TimeoutExpired:
            pass  # still running: the next signal is SIGKILL


_ENGINE_RUNNERS = {
    "oemer": _run_oemer,
    "audiveris": _run_audiveris,
}


def _audiveris_precheck(image_path: str, engine: str) -> Optional[ResolutionCheck]:
    """Run the pixel-size pre-check for Audiveris; ``None`` when it doesn't apply.

    oemer normalizes every input to a fixed internal size, so only Audiveris is
    checked. An image Pillow can't read is not judged here: the engine reports it
    as before.
    """
    if engine != "audiveris":
        return None
    try:
        return check_resolution(image_path)
    except Exception as e:
        logger.debug(f"Resolution pre-check skipped for {image_path}: {e}")
        return None


def _input_error(image_path) -> Optional[dict[str, Any]]:
    """The FR-5 checks before any engine runs (OMR-11): an error payload, or None.

    A ``RefusedInput`` (a page the server already refused) gives its own error unchecked.
    """
    if isinstance(image_path, RefusedInput):
        return image_path.error.to_payload()
    path = Path(image_path)
    if path.suffix.lower() == ".pdf":
        # PDFs are rasterized by the server first; the engines take PNG or JPEG pages only.
        return error_payload(f"Unsupported format: {path.suffix}. Supported formats: PNG, JPEG", "UNSUPPORTED_FORMAT")
    try:
        check_image_file(str(path))
    except ProcessingError as e:
        return e.to_payload()
    return None


def _too_small_error(check: ResolutionCheck, message: Optional[str] = None) -> dict[str, Any]:
    return error_payload(message or check.message or "", "INVALID_INPUT", hint=RESOLUTION_HINT)


def _with_warnings(result: dict[str, Any], warnings: list[str]) -> dict[str, Any]:
    """Add a top-level ``warnings`` list, only when there is something to say."""
    if warnings:
        result["warnings"] = warnings
    return result


def recognize_image(
    image_path: str,
    engine: str = "oemer",
    *,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """Process sheet music image and return MusicXML.

    Args:
        image_path: Path to a PNG/JPEG image.
        engine: "oemer" (default) or "audiveris". Audiveris handles multi-staff (SATB)
            scores correctly where oemer either flattens them into one part or crashes
            outright (see docs/HANDOVER.md) — at the cost of a much larger first-use
            download and requiring 300+ DPI source images.
    """
    path = Path(image_path)
    input_error = _input_error(image_path)
    if input_error is not None:
        return input_error

    run_fn = _ENGINE_RUNNERS.get(engine)
    if run_fn is None:
        return _unknown_engine_error(engine)

    warnings: list[str] = []
    check = _audiveris_precheck(str(path), engine)
    if check is not None and check.verdict == "too_small":
        return _too_small_error(check)
    if check is not None and check.verdict == "low" and check.message:
        warnings.append(check.message)

    start_time = time.time()
    previous_cancel = getattr(_cancel_context, "event", None)
    _cancel_context.event = cancel_event

    try:
        _check_canceled()
        logger.info(f"Starting OMR processing for: {path} (engine={engine})")
        with _engine_workspace():
            result_path = run_fn(str(path))
            _check_canceled()

            if not Path(result_path).exists():
                return {
                    "error": "OMR processing completed but produced no output file",
                    "error_code": "PROCESSING_FAILED",
                }

            with open(result_path, "r", encoding="utf-8") as f:
                musicxml_content = f.read()

        processing_time_ms = int((time.time() - start_time) * 1000)
        xml_metadata = _extract_musicxml_metadata(musicxml_content)

        logger.info(f"OMR processing completed successfully in {processing_time_ms}ms")

        return _with_warnings({
            "musicxml": musicxml_content,
            "metadata": {
                "source": str(path),
                "staves_detected": xml_metadata["staves_detected"],
                "measures": xml_metadata["measures"],
                "processing_time_ms": processing_time_ms,
                "engine": engine,
            }
        }, warnings)

    except RecognitionCanceled:
        raise
    except ProcessingError as e:
        # The engine's score is over the size limit or is not a readable score file.
        return e.to_payload()
    except ImportError as e:
        hint = "Please install with: pip install oemer" if engine == "oemer" else str(e)
        return {
            "error": f"{engine} backend not available: {str(e)}. {hint}",
            "error_code": "PROCESSING_FAILED",
        }
    except Exception as e:
        processing_time_ms = int((time.time() - start_time) * 1000)
        logger.error(f"OMR processing failed after {processing_time_ms}ms: {str(e)}")
        return {
            "error": public_message(e, "OMR processing failed", logger=logger),
            "error_code": "PROCESSING_FAILED",
            "metadata": {
                "source": str(path),
                "processing_time_ms": processing_time_ms,
                "engine": engine,
            }
        }
    finally:
        if previous_cancel is None:
            _cancel_context.__dict__.pop("event", None)
        else:
            _cancel_context.event = previous_cancel


# Path-free reason per page error code, for multi-page error messages and logs (OMR-7).
_PAGE_FAILURE_REASONS = {
    "FILE_NOT_FOUND": "file not found",
    "UNSUPPORTED_FORMAT": "unsupported format (PNG or JPEG expected)",
    "FILE_TOO_LARGE": "file too large",
    "INVALID_INPUT": "image could not be read",
    "INVALID_PARAMETER": "invalid parameter",
    "PROCESSING_FAILED": "could not be recognized",
}


def _unknown_engine_error(engine: object) -> dict[str, Any]:
    return error_payload(
        f"Unknown engine: {engine!r}",
        "INVALID_PARAMETER",
        hint="Pass one of the listed engines.",
        choices=sorted(_ENGINE_RUNNERS),
    )


def _merge_pages(musicxml_pages: list[str]) -> MergedScore:
    """Merge per-page MusicXML into one score with the warnings the merge raised (page_merge)."""
    return PageMerger().merge(musicxml_pages)


def _merge_musicxml_pages(musicxml_pages: list[str]) -> str:
    """Merge per-page MusicXML documents into a single score (text only; see ``_merge_pages``)."""
    return _merge_pages(musicxml_pages).musicxml


def recognize_images(
    image_paths: list[str],
    engine: str = "oemer",
    *,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[int, int, str], None] | None = None,
    allow_partial: bool = False,
) -> dict[str, Any]:
    """Process multiple sheet music images in page order and return merged MusicXML.

    Args:
        image_paths: Ordered list of image file paths (or base64 strings).
        engine: "oemer" (default) or "audiveris" — see recognize_image().

    Returns:
        dict with 'musicxml' and 'metadata' (including 'page_count'), or 'error'.
    """
    if not image_paths:
        return {"error": "No images provided", "error_code": "INVALID_PARAMETER"}
    if engine not in _ENGINE_RUNNERS:
        # Once, before any page: every page would fail the same way (OMR-7).
        return _unknown_engine_error(engine)

    # Fail fast: refuse the whole batch before any page runs if one page is too
    # small for Audiveris, rather than spending minutes on the pages before it.
    for i, path in enumerate(image_paths):
        if cancel_event is not None and cancel_event.is_set():
            raise RecognitionCanceled("Recognition canceled.")
        check = _audiveris_precheck(path, engine)
        if check is not None and check.verdict == "too_small":
            return _too_small_error(
                check,
                f"Page {i + 1} is below Audiveris' minimum input resolution.",
            )

    page_results = []
    errors = []
    warnings: list[str] = []

    total = len(image_paths)
    for i, path in enumerate(image_paths):
        if cancel_event is not None and cancel_event.is_set():
            raise RecognitionCanceled("Recognition canceled.")
        try:
            result = (
                recognize_image(path, engine=engine)
                if cancel_event is None
                else recognize_image(path, engine=engine, cancel_event=cancel_event)
            )
        except RecognitionCanceled:
            raise
        if "error" not in result and total > 1 and result["metadata"].get("staves_detected", 0) < 1:
            # A page with no parts would add no measures to the merged score and vanish from it.
            result = {"error": "No parts recognized", "error_code": "PROCESSING_FAILED"}
        if "error" in result:
            logger.warning(
                "Recognition failed for page %s (%s, %s): %s",
                i + 1,
                engine,
                path,
                result["error"],
            )
            code = result.get("error_code", "PROCESSING_FAILED")
            errors.append({
                "index": i + 1,
                "error": _PAGE_FAILURE_REASONS.get(code, _PAGE_FAILURE_REASONS["PROCESSING_FAILED"]),
                "error_code": code,
            })
        else:
            warnings.extend(f"Page {i + 1}: {w}" for w in result.pop("warnings", []))
            page_results.append((i + 1, result))
        if on_progress is not None:
            on_progress(i + 1, total, f"Processed page {i + 1} of {total}.")

    if errors and not allow_partial:
        details = "; ".join(
            f"Page {error['index']}: {error['error']}"
            for error in errors
        )
        # The first failing page's own code; the message names every page's reason, no path.
        return {
            "error": f"Failed to process {len(errors)} page(s): {details}",
            "error_code": errors[0]["error_code"],
        }
    if not page_results:
        return {
            "error": "No page produced a recognized score",
            "error_code": errors[0]["error_code"] if errors else "PROCESSING_FAILED",
        }

    pages = [
        {
            "index": i,
            "staves_detected": next(
                (
                    result["metadata"]["staves_detected"]
                    for page_index, result in page_results
                    if page_index == i
                ),
                None,
            ),
            "measures": next(
                (
                    result["metadata"]["measures"]
                    for page_index, result in page_results
                    if page_index == i
                ),
                None,
            ),
        }
        for i in range(1, len(image_paths) + 1)
    ]

    if len(page_results) == 1:
        result = page_results[0][1]
        if allow_partial and result["metadata"].get("staves_detected", 0) < 1:
            return {
                "error": "No recognized parts",
                "error_code": "PROCESSING_FAILED",
            }
        result["metadata"]["page_count"] = len(image_paths)
        result["_pages"] = pages
        if errors:
            # Page errors stay out of the plain-text notes, which the server reads as
            # LOW_RESOLUTION; it reports them as PAGE_RECOGNITION_FAILED (OMR-9).
            result["_page_errors"] = errors
        return _with_warnings(result, warnings)

    merged = _merge_pages([result["musicxml"] for _, result in page_results])
    merged_xml = merged.musicxml
    xml_meta = _extract_musicxml_metadata(merged_xml)
    total_time = sum(result["metadata"]["processing_time_ms"] for _, result in page_results)

    if allow_partial and xml_meta["staves_detected"] < 1:
        return {"error": "No recognized parts", "error_code": "PROCESSING_FAILED"}

    completed = {
        "musicxml": merged_xml,
        "metadata": {
            "page_count": len(image_paths),
            "staves_detected": xml_meta["staves_detected"],
            "measures": xml_meta["measures"],
            "processing_time_ms": total_time,
            "engine": engine,
        },
        # Internal: the server moves this into structuredContent and drops it from the text.
        "_pages": pages,
    }
    if merged.warnings:
        # Internal, already structured (MEASURE_COUNT_MISMATCH): the server adds them to warnings[].
        completed["_merge_warnings"] = [dict(item) for item in merged.warnings]
    if errors:
        completed["_page_errors"] = errors  # PAGE_RECOGNITION_FAILED, never a plain-text note
    return _with_warnings(completed, warnings)


_COMMITTER = OutputCommitter()


def recognize_image_to_file(
    input_path: str,
    output_path: Optional[str] = None,
    engine: str = "oemer",
    *,
    committer: Optional[OutputCommitter] = None,
) -> dict[str, Any]:
    """Process sheet music image and save MusicXML to file.

    Args:
        input_path: Path to a PNG/JPEG image.
        output_path: Path for the new MusicXML file inside the output root. Omitted: a new
            ``<output root>/scores/<input stem>-<timestamp>.musicxml``. Checked before
            recognition starts; an existing file is never replaced.
        engine: "oemer" (default) or "audiveris" — see recognize_image().
        committer: publishes the file exclusively (core ``OutputCommitter``); injectable for tests.
    """
    path = Path(input_path)
    input_error = _input_error(input_path)
    if input_error is not None:
        return input_error

    run_fn = _ENGINE_RUNNERS.get(engine)
    if run_fn is None:
        return _unknown_engine_error(engine)

    warnings: list[str] = []
    check = _audiveris_precheck(str(path), engine)
    if check is not None and check.verdict == "too_small":
        return _too_small_error(check)
    if check is not None and check.verdict == "low" and check.message:
        warnings.append(check.message)

    # Before recognition, which can take minutes: a bad output_path fails fast.
    try:
        target = output_target(path, output_path)
    except ProcessingError as e:
        return e.to_payload()

    start_time = time.time()

    try:
        logger.info(f"Starting OMR processing for: {path} (engine={engine})")
        with _engine_workspace():
            result_path = run_fn(str(path))

            if not Path(result_path).exists():
                return {
                    "error": "OMR processing completed but produced no output file",
                    "error_code": "PROCESSING_FAILED",
                }

            musicxml_bytes = Path(result_path).read_bytes()
        # Decode first: output that is not UTF-8 must fail before a file is published.
        musicxml_content = musicxml_bytes.decode("utf-8")
        (committer or _COMMITTER).commit_bytes(target, encode_score(target, musicxml_bytes))

        processing_time_ms = int((time.time() - start_time) * 1000)
        xml_metadata = _extract_musicxml_metadata(musicxml_content)

        logger.info(f"OMR processing completed successfully in {processing_time_ms}ms")

        return _with_warnings({
            "output_path": str(target),
            "metadata": {
                "source": str(path),
                "staves_detected": xml_metadata["staves_detected"],
                "measures": xml_metadata["measures"],
                "processing_time_ms": processing_time_ms,
                "engine": engine,
            }
        }, warnings)

    except ProcessingError as e:
        # The committer: the target was taken meanwhile, or its folder cannot be written.
        return e.to_payload()
    except ImportError as e:
        hint = "Please install with: pip install oemer" if engine == "oemer" else str(e)
        return {
            "error": f"{engine} backend not available: {str(e)}. {hint}",
            "error_code": "PROCESSING_FAILED",
        }
    except Exception as e:
        processing_time_ms = int((time.time() - start_time) * 1000)
        logger.error(f"OMR processing failed after {processing_time_ms}ms: {str(e)}")
        return {
            "error": public_message(e, "OMR processing failed", logger=logger),
            "error_code": "PROCESSING_FAILED",
            "metadata": {
                "source": str(path),
                "processing_time_ms": processing_time_ms,
                "engine": engine,
            }
        }
