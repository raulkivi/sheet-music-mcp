"""Allowlisted metadata published for recognition results and jobs."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any


def _nonnegative_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


_FIELDS = {
    "engine": lambda value: (
        isinstance(value, str) and value in {"oemer", "audiveris"}
    ),
    "staves_detected": _nonnegative_integer,
    "measures": _nonnegative_integer,
    "processing_time_ms": _nonnegative_integer,
    "page_count": lambda value: _nonnegative_integer(value) and value >= 1,
    "staff_systems_estimate": _nonnegative_integer,
}

_WARNING_MESSAGES = {
    "LOW_RESOLUTION": "Recognition image resolution is lower than recommended.",
    "PARTS_FEWER_THAN_STAVES": (
        "Fewer parts were recognized than staves were detected; voices may be merged."
    ),
    "EMPTY_MEASURE": "A measure has no notes or rests.",
    "PAGE_RECOGNITION_FAILED": "A recognition page could not be recognized.",
    "MEASURE_COUNT_MISMATCH": "Parts differed in measure count; rests were added to align them.",
}

# The page merge's own sentences (page_merge.py): numbers and fixed words only. Anything else is
# replaced by the generic message, so no engine or caller text crosses this boundary.
_MERGE_MESSAGES = tuple(
    re.compile(pattern)
    for pattern in (
        r"Page \d+ has no music for part \d+; \d+ measures? of rests were added\.",
        r"Part \d+ first appears on page \d+; \d+ measures? of rests were added before it\.",
        r"Page \d+: part \d+ has \d+ measures? where the page has \d+; \d+ measures? of rests "
        r"were added at the end\.",
        r"Page \d+ has \d+ parts? where earlier pages have \d+; parts were matched by order, "
        r"check that each voice sits in its part\.",
    )
)
_PART_ID = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,31}")
# Codes whose items may name a part (a validated part id).
_PART_CODES = {"EMPTY_MEASURE", "MEASURE_COUNT_MISMATCH"}
_LOW_RESOLUTION_MESSAGE = re.compile(r"(Page \d+: )?low resolution; recognition may fail")


def public_recognition_metadata(value: object) -> dict[str, Any]:
    """Return only known, correctly typed recognition metadata."""
    if not isinstance(value, Mapping):
        return {}
    return {
        key: value[key]
        for key, valid in _FIELDS.items()
        if key in value and valid(value[key])
    }


def public_recognition_pages(value: object) -> list[dict[str, Any]]:
    """Return page-indexed recognition counts without untrusted page details."""
    if not isinstance(value, (list, tuple)):
        return []
    pages: list[dict[str, Any]] = []
    for page in value:
        if not isinstance(page, Mapping):
            continue
        index = page.get("index")
        if not _nonnegative_integer(index) or index < 1:
            continue
        item: dict[str, Any] = {"index": index}
        for key in ("staves_detected", "measures"):
            count = page.get(key)
            item[key] = count if count is None or _nonnegative_integer(count) else None
        if isinstance(page.get("has_preview"), bool):
            item["has_preview"] = page["has_preview"]
        pages.append(item)
    return pages


def public_recognition_page_sources(value: object) -> list[dict[str, Any]]:
    """Return ``{"file", "page"}`` entries naming where each recognized page came from."""
    if not isinstance(value, (list, tuple)):
        return []
    sources: list[dict[str, Any]] = []
    for source in value:
        if not isinstance(source, Mapping):
            continue
        file, page = source.get("file"), source.get("page")
        if isinstance(file, str) and file and _nonnegative_integer(page) and page >= 1:
            sources.append({"file": file[:255], "page": page})
    return sources


def public_recognition_warnings(value: object) -> list[dict[str, Any]]:
    """Return schema-shaped diagnostics without engine or caller-provided text."""
    if not isinstance(value, (list, tuple)):
        return []
    warnings: list[dict[str, Any]] = []
    for warning in value:
        if isinstance(warning, Mapping):
            supplied_code = warning.get("code")
            code = (
                supplied_code
                if isinstance(supplied_code, str) and supplied_code in _WARNING_MESSAGES
                else "RECOGNITION_WARNING"
            )
            severity = warning.get("severity")
            if severity not in {"info", "warning", "error"}:
                severity = "warning"
            raw_message = warning.get("message")
            measure = warning.get("measure")
        else:
            code = "RECOGNITION_WARNING"
            severity = "warning"
            raw_message = warning if isinstance(warning, str) else None
            measure = None

        message = _WARNING_MESSAGES.get(code, "Recognition produced a warning.")
        if code == "PAGE_RECOGNITION_FAILED":
            page = None
            if isinstance(raw_message, str):
                match = re.search(r"\bpage\s+(\d+)\b", raw_message, re.IGNORECASE)
                if match is not None:
                    page = int(match.group(1))
            message = (
                f"Page {page} could not be recognized."
                if page is not None
                else _WARNING_MESSAGES[code]
            )
        elif code == "PARTS_FEWER_THAN_STAVES" and isinstance(raw_message, str):
            match = re.fullmatch(
                r"(\d+) parts? recognized but the page has (\d+) "
                r"staves per system; voices may be merged",
                raw_message,
            )
            if match is not None:
                message = (
                    f"{match.group(1)} "
                    f"{'part' if int(match.group(1)) == 1 else 'parts'} "
                    f"recognized but the page has {match.group(2)} staves per "
                    "system; voices may be merged"
                )
        elif code == "EMPTY_MEASURE" and _nonnegative_integer(measure) and measure > 0:
            message = f"Measure {measure} has no notes or rests."
        elif code == "LOW_RESOLUTION" and isinstance(raw_message, str):
            # The engine's own note, with the page prefix of a multi-page batch (OMR-14).
            if _LOW_RESOLUTION_MESSAGE.fullmatch(raw_message):
                message = raw_message
        elif code == "MEASURE_COUNT_MISMATCH" and isinstance(raw_message, str):
            if any(pattern.fullmatch(raw_message) for pattern in _MERGE_MESSAGES):
                message = raw_message

        item = {"code": code, "severity": severity, "message": message}
        part = warning.get("part") if isinstance(warning, Mapping) else None
        if code in _PART_CODES and isinstance(part, str) and _PART_ID.fullmatch(part):
            item["part"] = part
        if code == "EMPTY_MEASURE" and _nonnegative_integer(measure) and measure > 0:
            item["measure"] = measure
        warnings.append(item)
    return warnings


def public_recognition_error_code(value: object) -> str:
    """Return a machine error code, never arbitrary diagnostic text."""
    if isinstance(value, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", value):
        return value
    return "PROCESSING_FAILED"
