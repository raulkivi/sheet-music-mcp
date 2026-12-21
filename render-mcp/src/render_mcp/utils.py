import logging

# Shared with the other servers; PathPolicyError is a ValueError, so callers keep working.
from sheet_music_mcp_core.paths import confine_output_path, new_output_path  # noqa: F401

logger = logging.getLogger(__name__)

# Default output files go to <output root>/render/, readable back by the other servers.
DEFAULT_OUTPUT_SUBDIR = "render"

VALID_IMAGE_FORMATS = ("png", "svg")
BACKGROUNDS = ("white", "transparent")
DPI_MIN = 72
DPI_MAX = 600
DPI_DEFAULT = 150
PAGE_DEFAULT = 1


def validate_image_format(fmt: str) -> tuple[bool, str]:
    """Validate an image format string.

    Returns:
        (True, "") if valid, (False, error_message) if invalid.
    """
    if fmt not in VALID_IMAGE_FORMATS:
        return False, (
            f"Unsupported image format {fmt!r}. "
            f"Valid formats: {', '.join(VALID_IMAGE_FORMATS)}"
        )
    return True, ""


def validate_background(background: str) -> tuple[bool, str]:
    """Validate a PNG background: ``white`` or ``transparent``."""
    if background not in BACKGROUNDS:
        return False, f"Unsupported background {background!r}. Valid backgrounds: {', '.join(BACKGROUNDS)}"
    return True, ""


def validate_dpi(dpi: int) -> tuple[bool, str]:
    """Validate DPI value (must be in range DPI_MIN–DPI_MAX).

    Returns:
        (True, "") if valid, (False, error_message) if invalid.
    """
    if not isinstance(dpi, int):
        return False, f"dpi must be an integer, got {type(dpi).__name__}"
    if dpi < DPI_MIN or dpi > DPI_MAX:
        return False, (
            f"dpi must be between {DPI_MIN} and {DPI_MAX}, got {dpi}"
        )
    return True, ""


def validate_page(page: int) -> tuple[bool, str]:
    """Validate a page number (must be a positive integer).

    Returns:
        (True, "") if valid, (False, error_message) if invalid.
    """
    if not isinstance(page, int):
        return False, f"page must be an integer, got {type(page).__name__}"
    if page < 1:
        return False, f"page must be at least 1, got {page}"
    return True, ""


def generate_pdf_path(output_path: str | None) -> str:
    """Return output_path confined to the output root, else a new
    ``<output root>/render/score-<timestamp>.pdf`` (core ``new_output_path``)."""
    if output_path:
        return confine_output_path(output_path, (".pdf",))
    return str(new_output_path("score", ".pdf", subdir=DEFAULT_OUTPUT_SUBDIR))


def generate_image_path(output_path: str | None, fmt: str) -> str:
    """Return output_path confined to the output root, else a new
    ``<output root>/render/score-<timestamp>.<fmt>`` (core ``new_output_path``)."""
    if output_path:
        return confine_output_path(output_path, (f".{fmt}",))
    return str(new_output_path("score", f".{fmt}", subdir=DEFAULT_OUTPUT_SUBDIR))
