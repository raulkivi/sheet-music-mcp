"""Utility functions for OMR MCP server."""

import base64
import binascii
import re
import tempfile
from pathlib import Path
from typing import NamedTuple, Optional, Tuple
from PIL import Image
import logging

# Moved to the shared core in UX Wave 2; re-exported so existing imports keep working.
from sheet_music_mcp_core.paths import confine_output_path  # noqa: F401

logger = logging.getLogger(__name__)

SUPPORTED_IMAGE_FORMATS = {".png", ".jpg", ".jpeg"}
MAX_IMAGE_SIZE = 50 * 1024 * 1024  # 50MB

# Audiveris resolution pre-check. Pixel size only: DPI metadata is unreliable
# (phone JPEGs usually claim 72 DPI whatever their real resolution). An A4 page at
# 300 DPI is 2480 x 3508 px, so ~2500 px on the long side is the realistic floor;
# Audiveris rejects images well below that after a slow start-up.
RESOLUTION_MIN_LONG_SIDE_PX = 1500  # below this: fail before running Audiveris
RESOLUTION_RECOMMENDED_LONG_SIDE_PX = 2500  # below this: run, but warn
RESOLUTION_LOW_WARNING = "low resolution; recognition may fail"
RESOLUTION_HINT = (
    "Audiveris needs about 300 DPI: rescan or photograph closer "
    f"(at least {RESOLUTION_RECOMMENDED_LONG_SIDE_PX} px on the long side)"
)
_DATA_URL_PREFIX = re.compile(r"^data:[^,]*;base64,(.*)$", re.IGNORECASE | re.DOTALL)


def _base64_payload(value: str) -> str:
    if value.lower().startswith("data:"):
        match = _DATA_URL_PREFIX.fullmatch(value)
        if match is None:
            raise ValueError("data URL must use the base64 encoding")
        value = match.group(1)
    return "".join(value.split())


def _decode_base64(value: str) -> bytes:
    payload = _base64_payload(value)
    if not payload:
        raise ValueError("base64 data is empty")
    padding = (-len(payload)) % 4
    if padding:
        payload += "=" * padding
    try:
        return base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("invalid base64 data") from error


def is_base64_image_data(value: str) -> bool:
    """Whether ``value`` is unambiguously encoded inline data.

    This deliberately validates bytes rather than relying on length or path separators. Base64
    images commonly contain ``/`` and small fixtures can be shorter than a path heuristic.
    """
    try:
        _decode_base64(value)
        return True
    except (TypeError, ValueError):
        return False


class ResolutionCheck(NamedTuple):
    """Result of :func:`check_resolution`.

    ``verdict`` is ``"ok"``, ``"low"`` (run, but warn) or ``"too_small"`` (refuse).
    ``message`` is ``None`` for ``"ok"``.
    """

    long_side_px: int
    verdict: str
    message: Optional[str]


def check_resolution(path) -> ResolutionCheck:
    """Classify an image by the pixel length of its longest side.

    Reads only the image header. Raises ``OSError`` (incl. Pillow's
    ``UnidentifiedImageError``) if the file can't be read as an image.
    """
    with Image.open(path) as img:
        long_side = max(img.size)
    if long_side < RESOLUTION_MIN_LONG_SIDE_PX:
        return ResolutionCheck(
            long_side,
            "too_small",
            f"Image is too small for Audiveris: {long_side} px on the long side "
            f"(minimum {RESOLUTION_MIN_LONG_SIDE_PX} px)",
        )
    if long_side < RESOLUTION_RECOMMENDED_LONG_SIDE_PX:
        return ResolutionCheck(long_side, "low", RESOLUTION_LOW_WARNING)
    return ResolutionCheck(long_side, "ok", None)

def validate_image_path(image_path: str) -> Tuple[bool, Optional[str]]:
    """
    Validate if the given path is a valid image file.
    
    Returns:
        Tuple of (is_valid, error_message)
    """
    path = Path(image_path)
    
    if not path.exists():
        return False, f"File not found: {image_path}"
    
    if path.suffix.lower() not in SUPPORTED_IMAGE_FORMATS:
        return False, f"Unsupported format: {path.suffix}. Supported: {', '.join(SUPPORTED_IMAGE_FORMATS)}"
    
    if path.stat().st_size > MAX_IMAGE_SIZE:
        return False, f"File too large: {path.stat().st_size} bytes (max: {MAX_IMAGE_SIZE} bytes)"
    
    try:
        # Try to open the image to verify it's valid
        with Image.open(path) as img:
            img.verify()
        return True, None
    except Exception as e:
        return False, f"Invalid image file: {str(e)}"

def decode_base64_image(base64_data: str, output_path: Optional[str] = None) -> Tuple[bool, str]:
    """
    Decode base64 image data and save to a temporary file.
    
    Args:
        base64_data: Base64 encoded image data
        output_path: Optional path to save the decoded image
        
    Returns:
        Tuple of (success, file_path_or_error_message)
    """
    owned_path: Path | None = None
    try:
        image_bytes = _decode_base64(base64_data)
        if output_path is None:
            suffix = ".jpg" if image_bytes.startswith(b"\xff\xd8") else ".png"
            temp_file = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
            output_path = temp_file.name
            owned_path = Path(output_path)
            temp_file.close()

        Path(output_path).write_bytes(image_bytes)
        is_valid, error = validate_image_path(output_path)
        if not is_valid:
            if owned_path is not None:
                owned_path.unlink(missing_ok=True)
            return False, error

        return True, output_path
    except Exception as error:
        if owned_path is not None:
            owned_path.unlink(missing_ok=True)
        logger.error("Failed to decode base64 image: %s", error)
        return False, f"Failed to decode base64 image: {error}"

def format_file_size(size_bytes: int) -> str:
    """Format file size in human-readable format."""
    for unit in ["B", "KB", "MB", "GB"]:
        if size_bytes < 1024:
            return f"{size_bytes:.1f} {unit}"
        size_bytes /= 1024
    return f"{size_bytes:.1f} TB"

def get_image_info(image_path: str) -> dict:
    """Get basic information about an image file."""
    try:
        path = Path(image_path)
        with Image.open(path) as img:
            return {
                "width": img.width,
                "height": img.height,
                "format": img.format,
                "mode": img.mode,
                "file_size": path.stat().st_size,
                "file_size_formatted": format_file_size(path.stat().st_size)
            }
    except Exception as e:
        logger.error(f"Failed to get image info for {image_path}: {str(e)}")
        return {"error": str(e)}

