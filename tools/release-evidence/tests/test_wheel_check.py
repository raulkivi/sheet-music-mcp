"""Wheel contents (Q5): synthetic wheels for the rules, and a real build of every server wheel."""

import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

from release_evidence import wheel_check
from release_evidence.cli import main

REPO_ROOT = Path(__file__).resolve().parents[3]
SERVERS = ["comparer-mcp", "musicxml-abc-mcp", "omr-mcp", "pitch-mcp", "render-mcp", "synth-mcp"]
ENTRY = "[console_scripts]\nx-mcp = x_mcp.server:main\n"


def make_wheel(tmp_path: Path, extra: dict[str, str] | None = None, *, drop: tuple[str, ...] = ()) -> Path:
    files = {
        "x_mcp/__init__.py": "",
        "x_mcp/server.py": "def main(): ...\n",
        "x_mcp-1.0.0.dist-info/entry_points.txt": ENTRY,
        "x_mcp/ui/assets/setup-doctor.html": "<!doctype html>",
        **(extra or {}),
    }
    path = tmp_path / "x_mcp-1.0.0-py3-none-any.whl"
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in files.items():
            if name not in drop:
                archive.writestr(name, text)
    return path


def problems(wheel: Path, pages=("setup-doctor",)) -> list[str]:
    return wheel_check.inspect_wheel(wheel, "x-mcp", list(pages))


class TestRules:
    def test_a_complete_wheel_has_no_problem(self, tmp_path):
        assert problems(make_wheel(tmp_path)) == []

    def test_a_missing_page_is_named_with_the_fix(self, tmp_path):
        [problem] = problems(make_wheel(tmp_path, drop=("x_mcp/ui/assets/setup-doctor.html",)))
        assert "missing UI page x_mcp/ui/assets/setup-doctor.html" in problem and "copy-assets" in problem

    def test_an_empty_page_fails(self, tmp_path):
        [problem] = problems(make_wheel(tmp_path, {"x_mcp/ui/assets/setup-doctor.html": ""}))
        assert "is empty" in problem

    def test_the_rehearsal_studio_page_fails_the_wheel(self, tmp_path):
        found = problems(make_wheel(tmp_path, {"x_mcp/ui/assets/rehearsal-studio.html": "<!doctype html>"}))
        assert "must not ship x_mcp/ui/assets/rehearsal-studio.html" in found
        assert any("unexpected UI page" in problem for problem in found)

    def test_a_missing_server_module_fails(self, tmp_path):
        assert "missing x_mcp/server.py" in problems(make_wheel(tmp_path, drop=("x_mcp/server.py",)))

    def test_a_missing_entry_point_fails(self, tmp_path):
        found = problems(make_wheel(tmp_path, {"x_mcp-1.0.0.dist-info/entry_points.txt": ""}))
        assert any("entry point" in problem for problem in found)

    def test_tests_and_fixtures_do_not_ship(self, tmp_path):
        found = problems(make_wheel(tmp_path, {"x_mcp/tests/test_a.py": "", "x_mcp/fixtures/a.xml": ""}))
        assert sorted(found) == ["must not ship x_mcp/fixtures/a.xml", "must not ship x_mcp/tests/test_a.py"]

    def test_a_wheel_for_a_server_without_pages_needs_none(self, tmp_path):
        wheel = make_wheel(tmp_path, drop=("x_mcp/ui/assets/setup-doctor.html",))
        assert problems(wheel, pages=()) == []


class TestCommand:
    def test_exit_one_names_the_problem(self, tmp_path):
        wheel = make_wheel(tmp_path, drop=("x_mcp/ui/assets/setup-doctor.html",))
        said = []
        code = main(["check-wheel", str(wheel), "x-mcp", "--page", "setup-doctor"], say=said.append)
        assert code == 1 and "missing UI page" in said[0]

    def test_exit_zero_when_complete(self, tmp_path):
        said = []
        code = main(["check-wheel", str(make_wheel(tmp_path)), "x-mcp", "--page", "setup-doctor"], say=said.append)
        assert code == 0 and "ok" in said[0]


@pytest.fixture(scope="module")
def built(tmp_path_factory) -> dict[str, Path]:
    """Every server wheel, built from this checkout (offline once uv has the build backend)."""
    if shutil.which("uv") is None:
        pytest.skip("uv is not on PATH")
    out = tmp_path_factory.mktemp("wheels")
    wheels = {}
    for server in SERVERS:
        folder = out / server
        done = subprocess.run(
            ["uv", "build", "--wheel", "--out-dir", str(folder), str(REPO_ROOT / server)], capture_output=True, text=True
        )
        assert done.returncode == 0, done.stderr[-800:]
        [wheels[server]] = folder.glob("*.whl")
    return wheels


@pytest.mark.parametrize("server", SERVERS)
def test_a_built_wheel_passes_with_the_pages_present_in_the_source_tree(built, server):
    """Pages are built by ui/ and gitignored: whatever is in src/<pkg>/ui/assets must be in the wheel,
    and nothing else. CI builds the UI first (wheels.yml), so there the full list is required."""
    assets = REPO_ROOT / server / "src" / wheel_check.package_dir(server) / "ui" / "assets"
    present = sorted(path.stem for path in assets.glob("*.html")) if assets.is_dir() else []

    assert wheel_check.inspect_wheel(built[server], server, present) == []


@pytest.mark.parametrize("server", SERVERS)
def test_no_server_wheel_carries_the_rehearsal_studio_page(built, server):
    with zipfile.ZipFile(built[server]) as archive:
        assert not [name for name in archive.namelist() if name.endswith("rehearsal-studio.html")]


def test_a_hung_install_step_is_reported_not_waited_for(monkeypatch, tmp_path):
    import subprocess

    from release_evidence import wheel_check

    calls = []

    def hang(command, **kwargs):
        calls.append(kwargs.get("timeout"))
        raise subprocess.TimeoutExpired(command, kwargs.get("timeout"))

    monkeypatch.setattr(wheel_check.subprocess, "run", hang)
    problems = wheel_check.smoke_installed(tmp_path / "x.whl", "render-mcp", [], [])
    assert problems and "did not finish" in problems[0]
    assert calls == [wheel_check._STEP_TIMEOUT_S]


def test_a_relative_wheel_path_is_installed_from_where_the_command_ran(monkeypatch, tmp_path):
    """The install runs in an empty temp folder, so a relative path (as publish.yml gives) must be made absolute."""
    monkeypatch.chdir(tmp_path)
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist" / "x.whl").write_bytes(b"")
    (tmp_path / "dist" / "core.whl").write_bytes(b"")
    installs = []

    def record(command, **kwargs):
        if command[:3] == ["uv", "pip", "install"]:
            installs.append((command, kwargs.get("cwd")))
            return subprocess.CompletedProcess(command, 1, "", "stop here")
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(wheel_check.subprocess, "run", record)
    wheel_check.smoke_installed(Path("dist/x.whl"), "render-mcp", [], [Path("dist/core.whl")])
    (command, cwd), = installs
    assert str(tmp_path / "dist" / "x.whl") in command
    assert str(tmp_path / "dist" / "core.whl") in command
    assert "dist/x.whl" not in command and cwd != str(tmp_path)


def test_a_server_that_hangs_on_start_is_reported_not_raised(monkeypatch, tmp_path):
    def run(command, **kwargs):
        if "-c" in command and command[command.index("-c") + 1] == wheel_check._LIST:
            raise subprocess.TimeoutExpired(command, kwargs.get("timeout"))
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(wheel_check.subprocess, "run", run)
    problems = wheel_check.smoke_installed(tmp_path / "x.whl", "render-mcp", [], [])
    assert problems == ["listing tools over stdio did not finish within 120 s"]
