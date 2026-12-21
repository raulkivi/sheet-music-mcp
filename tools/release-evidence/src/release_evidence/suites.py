"""The manual suites, what each requires, and which packages each one gates."""

from dataclasses import dataclass

from .checklist import load_rows


@dataclass(frozen=True)
class Suite:
    name: str
    required_tests: tuple[str, ...]
    run_hint: str
    input_device: bool = False  # whether the run records an input-device type
    checklist: str | None = None  # data file in checklists/ (walked by the `checklist` command)
    package: str | None = None  # whose version the record names
    asks: tuple[tuple[str, str], ...] = ()  # (record version key, question) for versions only the owner knows
    version_file: str | None = None  # where the package's version is, from the repository root (default <package>/pyproject.toml)


_PITCH_HINT = (
    "on a clean checkout of that commit, from pitch-mcp/: "
    "PITCH_MANUAL_EVIDENCE=1 PITCH_MANUAL_INPUT_DEVICE=<type> VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m manual"
)


def _walked(
    name: str, checklist: str, package: str, asks: tuple[tuple[str, str], ...], version_file: str | None = None
) -> Suite:
    return Suite(
        name,
        required_tests=tuple(row.id for row in load_rows(name=checklist) if row.required),
        run_hint=f"on a clean checkout of that commit: uv run --project tools/release-evidence release-evidence checklist {name}",
        checklist=checklist,
        package=package,
        asks=asks,
        version_file=version_file,
    )


SUITES = {
    "pitch-mic": Suite(
        "pitch-mic",
        # pitch-mcp/tests/test_manual.py: test_pm1_* and test_pm2_*.
        required_tests=("PM1", "PM2"),
        run_hint=_PITCH_HINT,
        input_device=True,
    ),
    "claude-desktop-host": _walked(
        "claude-desktop-host",
        "claude_desktop_host",
        "render-mcp",
        (("claude-desktop", "Claude Desktop version (Claude menu, About): "),),
    ),
    # Real-backend runs that no CI job can do (Q7): the engines CI mocks, by hand.
    "omr-real-engines": _walked(
        "omr-real-engines",
        "omr_real_engines",
        "omr-mcp",
        (("oemer", "oemer version (pip show oemer, or health_check): "), ("audiveris", "Audiveris version (health_check): ")),
    ),
    "synth-by-ear": _walked(
        "synth-by-ear",
        "synth_by_ear",
        "synth-mcp",
        (("fluidsynth", "FluidSynth version (fluidsynth --version): "), ("soundfont", "Soundfont name (no path): ")),
    ),
    "apps-host-comparer": _walked(
        "apps-host-comparer", "apps_host_comparer", "comparer-mcp", (("mcp-apps-host", "MCP Apps host and version: "),)
    ),
    "apps-host-abc": _walked(
        "apps-host-abc", "apps_host_abc", "musicxml-abc-mcp", (("mcp-apps-host", "MCP Apps host and version: "),)
    ),
    # The local Rehearsal Studio host (ui/packages/studio-host): one complete workflow in a real
    # browser with the six real servers (design phase 7). It gates the Studio host only.
    "studio-host": _walked(
        "studio-host",
        "studio_host",
        "studio-host",
        (
            ("browser", "Browser and version (for example Chrome 140): "),
            ("node", "Node version (node --version): "),
            ("soundfont", "Soundfont name (no path): "),
        ),
        version_file="ui/packages/studio-host/package.json",
    ),
}

# Suites whose evidence a package's release needs (publish.yml for the servers); the rest are not
# gated. "studio-host" is not a tag publish.yml builds: the Studio host's first release runs from a
# checkout, and whatever releases it (by hand now, a publishing workflow later) asks
# `release-evidence suite-for studio-host` and checks each suite named.
PACKAGE_SUITES = {
    "pitch-mcp": ("pitch-mic",),
    "render-mcp": ("claude-desktop-host",),
    "omr-mcp": ("omr-real-engines",),
    "synth-mcp": ("synth-by-ear",),
    "comparer-mcp": ("apps-host-comparer",),
    "musicxml-abc-mcp": ("apps-host-abc",),
    "studio-host": ("studio-host",),
}


def suites_for_package(package: str) -> tuple[Suite, ...]:
    return tuple(SUITES[name] for name in PACKAGE_SUITES.get(package, ()))
