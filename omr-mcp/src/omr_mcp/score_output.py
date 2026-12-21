"""Where ``recognize_sheet_to_file`` writes its score (docs/conventions.md, Output files).

No MCP imports: the engine uses it. The target is chosen and checked before recognition starts,
so a bad ``output_path`` fails in milliseconds instead of after minutes of OMR. The file itself is
created later through the core ``OutputCommitter``, which never replaces a file nor follows a
symlink at the target.
"""

from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path
from typing import Optional

from sheet_music_mcp_core.paths import PathPolicyError, confine_output_path, new_output_path, output_root

__all__ = ["SCORE_OUTPUT_SUFFIXES", "SCORE_OUTPUT_SUBDIR", "encode_score", "output_target"]

SCORE_OUTPUT_SUFFIXES = (".musicxml", ".xml", ".mxl")
SCORE_OUTPUT_SUBDIR = "scores"


def output_target(input_path: str | os.PathLike, output_path: Optional[str]) -> Path:
    """The file to create for the score recognized from ``input_path``.

    Without ``output_path``: a new name ``<output root>/scores/<input stem>-<timestamp>.musicxml``
    (core ``new_output_path``). With it: the path confined to the output root, with a score suffix,
    not existing (not even as a dangling symlink), in an existing writable folder. Raises
    PathPolicyError (INVALID_PARAMETER, with a hint) otherwise.
    """
    if output_path is None:
        return new_output_path(Path(input_path).stem, ".musicxml", subdir=SCORE_OUTPUT_SUBDIR)

    try:
        resolved = Path(confine_output_path(output_path, SCORE_OUTPUT_SUFFIXES))
    except PathPolicyError as e:
        raise _with_hint(e) from None
    requested = Path(output_path).expanduser()
    if not requested.is_absolute():
        requested = output_root() / requested
    if os.path.lexists(requested):
        raise _invalid(f"output_path already exists: {requested}")
    folder = resolved.parent
    if not folder.is_dir():
        raise _invalid(f"The folder of output_path does not exist: {folder}")
    if not os.access(folder, os.W_OK | os.X_OK):
        raise _invalid(f"The folder of output_path is not writable: {folder}")
    return resolved


MXL_MIMETYPE = b"application/vnd.recordare.musicxml"
_MXL_MEMBER = "score.musicxml"
_MXL_CONTAINER = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    "<container><rootfiles>"
    f'<rootfile full-path="{_MXL_MEMBER}" media-type="application/vnd.recordare.musicxml+xml"/>'
    "</rootfiles></container>\n"
)


def encode_score(target: str | os.PathLike, musicxml: bytes) -> bytes:
    """The bytes to write at ``target``: the MusicXML itself, or for ``.mxl`` a compressed MusicXML
    archive (``mimetype`` stored first, ``META-INF/container.xml`` naming the score), so the file is
    what its name says (OMR-8)."""
    if Path(target).suffix.lower() != ".mxl":
        return musicxml
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(zipfile.ZipInfo("mimetype"), MXL_MIMETYPE, compress_type=zipfile.ZIP_STORED)
        archive.writestr("META-INF/container.xml", _MXL_CONTAINER, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr(_MXL_MEMBER, musicxml, compress_type=zipfile.ZIP_DEFLATED)
    return buffer.getvalue()


def _hint() -> str:
    root = output_root()
    return (
        f"Choose a new file name in an existing folder inside {root}, or omit output_path to get a "
        f"new file in {root / SCORE_OUTPUT_SUBDIR}."
    )


def _invalid(message: str) -> PathPolicyError:
    return PathPolicyError(message, "INVALID_PARAMETER", hint=_hint())


def _with_hint(error: PathPolicyError) -> PathPolicyError:
    if error.hint is not None:
        return error
    return PathPolicyError(str(error), error.error_code, hint=_hint(), choices=error.choices)
