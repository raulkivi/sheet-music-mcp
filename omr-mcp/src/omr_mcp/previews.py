"""Source previews for the Recognition Review: the input page as a downscaled JPEG, by job id.

A recognition job gets a random ``job_id``, the recognised score and one stored JPEG per input
page. The app-only ``get_source_preview`` and ``get_recognized_score`` tools look the id up here, so it never sees a path (proposal 5.5, §7).
No MCP imports.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from PIL import Image, ImageOps
from sheet_music_mcp_core.artifacts import DEFAULT_TTL_SECONDS, ArtifactStore
from sheet_music_mcp_core.errors import ProcessingError, public_message
from sheet_music_mcp_core.expiring import EntryNotFound, ExpiringTable
from sheet_music_mcp_core.output_commit import OutputCommitter
from sheet_music_mcp_core.paths import new_output_path

logger = logging.getLogger(__name__)

MAX_PREVIEW_SIDE = 1600
PREVIEW_MIME = "image/jpeg"
_JPEG_QUALITY = 85

_UNKNOWN_JOB_HINT = (
    "Job ids are kept for a limited time and are lost when the server restarts. "
    "Run the recognition again for a new job_id."
)


_COMMITTER = OutputCommitter()


def write_source_preview(image_path: str | Path, *, committer: OutputCommitter | None = None) -> Path:
    """Write a JPEG of ``image_path``, at most ``MAX_PREVIEW_SIDE`` px on its long side, into the output root.

    A fresh file inside the output root, rather than the input itself, because the artifact store
    only serves files there and the input may live anywhere. The file is created through the core
    ``OutputCommitter``, so it never replaces a file nor follows a symlink at its name. Raises
    ProcessingError: INVALID_INPUT if the image cannot be read, the committer's errors otherwise.
    """
    try:
        with Image.open(image_path) as source:
            image = ImageOps.exif_transpose(source)
            image = _on_white(image)
            image.thumbnail((MAX_PREVIEW_SIDE, MAX_PREVIEW_SIDE))
    except (OSError, ValueError, Image.DecompressionBombError) as e:
        message = public_message(e, "Cannot make a preview of the image", logger=logger)
        raise ProcessingError(message, "INVALID_INPUT") from e
    target = new_output_path("source-preview", ".jpg", subdir="previews")
    try:
        (committer or _COMMITTER).commit(
            target, lambda temporary: image.save(temporary, "JPEG", quality=_JPEG_QUALITY)
        )
    except OSError as e:  # The JPEG encoder; the committer raises ProcessingError itself.
        raise ProcessingError(public_message(e, "Cannot write the preview", logger=logger), "PROCESSING_FAILED") from e
    return target


def _on_white(image: Image.Image) -> Image.Image:
    # JPEG has no alpha; converting transparent PNG pixels straight to RGB would turn them black.
    if image.mode in ("RGBA", "LA", "P"):
        rgba = image.convert("RGBA")
        return Image.alpha_composite(Image.new("RGBA", rgba.size, "white"), rgba).convert("RGB")
    return image.convert("RGB")


@dataclass(frozen=True)
class _Job:
    musicxml: str
    artifact_ids: list[str | None]
    # The preview file of each page, so an artifact id the store dropped can be stored again.
    previews: list[Path | None]


class ReviewJobs:
    """Job ids to the recognised score and the stored preview of each page.

    The score lives here, not in ``structuredContent``, so it is not re-sent in results
    (proposal 6.3). Jobs of immediate recognitions expire after ``ttl_seconds`` like the artifacts
    they point to, and the oldest go first beyond ``max_jobs``; each holds a whole score, hence the
    small default. A Studio recognition job registers with ``keep=True``: its entry stays until
    ``discard``, because the job table decides how long a reported job lives (OMR-5).
    """

    def __init__(
        self,
        max_jobs: int = 16,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._jobs: ExpiringTable[str, _Job] = ExpiringTable(
            ttl_seconds=ttl_seconds, max_entries=max_jobs, clock=clock
        )
        self._kept: dict[str, _Job] = {}
        self._kept_lock = threading.Lock()

    def register(
        self,
        store: ArtifactStore,
        musicxml: str,
        previews: list[Path | None],
        *,
        job_id: str | None = None,
        keep: bool = False,
    ) -> str:
        """Store each preview, keep the score and return a new or supplied opaque job id.

        ``keep`` (with a ``job_id``): hold the entry until ``discard``, outside the bounded table.
        """
        artifact_ids = [self._store_page(store, path) for path in previews]
        job = _Job(musicxml, artifact_ids, list(previews))
        if keep:
            if job_id is None:
                raise ValueError("keep=True needs the owner's job_id")
            with self._kept_lock:
                self._kept[job_id] = job
            return job_id
        if job_id is None:
            return self._jobs.put(job)
        self._jobs.set(job_id, job)
        return job_id

    def discard(self, job_id: object) -> None:
        """Remove a canceled or expired job's score and preview handles."""
        self._jobs.discard(job_id)
        with self._kept_lock:
            try:
                self._kept.pop(job_id, None)  # type: ignore[call-overload]
            except TypeError:  # an unhashable id from JSON arguments
                pass

    def has(self, job_id: object) -> bool:
        try:
            self._job(job_id)
        except ProcessingError:
            return False
        return True

    def musicxml(self, job_id: object) -> str:
        """The recognised score of the job; INVALID_PARAMETER if the job is unknown or expired."""
        return self._job(job_id).musicxml

    def available_pages(self, job_id: str) -> list[bool]:
        """Per page, whether a preview can be fetched."""
        return [artifact_id is not None for artifact_id in self._job(job_id).artifact_ids]

    def artifact_id(self, job_id: object, page: object, store: ArtifactStore | None = None) -> str:
        """The artifact holding page ``page`` (1-based) of the job; INVALID_PARAMETER if there is none.

        With ``store``, an id the store has dropped meanwhile (its own TTL or size cap) is stored
        again from the preview file, so a job that is still known keeps its previews.
        """
        job = self._job(job_id)
        artifact_ids = job.artifact_ids
        # bool is an int subclass; True as a page number is a caller bug, not page 1.
        if not isinstance(page, int) or isinstance(page, bool) or not 1 <= page <= len(artifact_ids):
            raise ProcessingError(
                f"page must be a whole number from 1 to {len(artifact_ids)}", "INVALID_PARAMETER"
            )
        artifact_id = artifact_ids[page - 1]
        if artifact_id is None:
            raise ProcessingError(f"Page {page} has no preview", "INVALID_PARAMETER")
        if store is not None:
            try:
                store.info(artifact_id)
            except ProcessingError:
                renewed = self._store_page(store, job.previews[page - 1])
                if renewed is not None:
                    artifact_ids[page - 1] = artifact_id = renewed
        return artifact_id

    def _job(self, job_id: object) -> _Job:
        try:
            with self._kept_lock:
                kept = self._kept.get(job_id)  # type: ignore[call-overload]
        except TypeError:
            kept = None
        if kept is not None:
            return kept
        try:
            return self._jobs.get(job_id)
        except EntryNotFound:
            # The id is not echoed: it is caller-chosen text and may be crafted to look like a path.
            raise ProcessingError("Unknown or expired job_id", "INVALID_PARAMETER", hint=_UNKNOWN_JOB_HINT) from None

    @staticmethod
    def _store_page(store: ArtifactStore, path: Path | None) -> str | None:
        if path is None:
            return None
        try:
            return store.put(path, PREVIEW_MIME)
        except ProcessingError as e:
            logger.warning("Source preview not stored: %s", e)
            return None
