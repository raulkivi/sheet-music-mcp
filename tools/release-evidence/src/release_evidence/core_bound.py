"""Publish order: a server's minimum core version must already be on PyPI (Q4).

A wheel that requires ``sheet-music-mcp-core>=X`` is uninstallable, or resolves to a core that
lacks the API it imports, until X is published. ``publish.yml`` runs this before it uploads a
server, so tag the core first. Standard library only; the PyPI lookup is injectable for tests.
"""

import json
import re
import tomllib
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

CORE = "sheet-music-mcp-core"
PYPI_URL = f"https://pypi.org/pypi/{CORE}/json"
# A tag names the package; only a plain name may become a folder to read.
_PACKAGE_NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_LOWER_BOUND = re.compile(rf"^{re.escape(CORE)}\s*(?:\[[^\]]*\])?\s*>=\s*([0-9][0-9A-Za-z.]*)")


def core_lower_bound(pyproject: Path) -> str | None:
    """The ``>=`` version a package requires of the core, or None when it does not depend on it."""
    data = tomllib.loads(pyproject.read_text("utf-8"))
    for requirement in data.get("project", {}).get("dependencies", []):
        match = _LOWER_BOUND.match(requirement.strip())
        if match:
            return match.group(1)
    if any(requirement.strip().startswith(CORE) for requirement in data.get("project", {}).get("dependencies", [])):
        raise ValueError(f"{pyproject} depends on {CORE} without a >= lower bound.")
    return None


def _normal(version: str) -> tuple[int, ...]:
    parts = version.split(".")
    if not all(part.isdigit() for part in parts):
        raise ValueError(f"Version {version!r} is not a plain release number like 0.3.2.")
    numbers = [int(part) for part in parts]
    while len(numbers) > 1 and numbers[-1] == 0:
        numbers.pop()
    return tuple(numbers)


def published_versions(payload: dict) -> set[tuple[int, ...]]:
    """Release versions on PyPI that still have an installable (not yanked) file."""
    found = set()
    for version, files in payload.get("releases", {}).items():
        if any(not item.get("yanked", False) for item in files):
            try:
                found.add(_normal(version))
            except ValueError:
                continue  # a pre-release or local tag never satisfies a plain bound
    return found


def fetch_pypi(url: str = PYPI_URL) -> dict:
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310 (fixed https URL)
        return json.load(response)


def check(package: str, root: Path, fetch: Callable[[], dict] | None = None) -> str | None:
    """None when the package may be released, else why not."""
    if package == CORE:
        return None
    if not _PACKAGE_NAME.match(package):
        return f"{package!r} is not a package name; expected a tag like render-mcp/v1.2.3."
    pyproject = root / package / "pyproject.toml"
    bound = core_lower_bound(pyproject)
    if bound is None:
        return None
    try:
        published = published_versions((fetch or fetch_pypi)())
    except (urllib.error.URLError, OSError, ValueError) as error:
        return f"Could not read the published {CORE} versions from PyPI ({error}); try again."
    if _normal(bound) not in published:
        return (
            f"{package} requires {CORE}>={bound}, which is not on PyPI. "
            f"Publish a {CORE}/v{bound} release first, then tag {package}."
        )
    return None
