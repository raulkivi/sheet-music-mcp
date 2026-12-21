"""Publish order (Q4): a server tag fails while its core minimum is not on PyPI."""

from pathlib import Path

import pytest

from release_evidence import core_bound
from release_evidence.cli import main

from .helpers import make_repo

REPO_ROOT = Path(__file__).resolve().parents[3]
SERVERS = ["comparer-mcp", "musicxml-abc-mcp", "omr-mcp", "pitch-mcp", "render-mcp", "synth-mcp"]


def pypi(*versions, yanked=()):
    return {"releases": {v: [{"yanked": v in yanked}] for v in versions}}


def package(root: Path, name: str, requirement: str | None) -> None:
    (root / name).mkdir(parents=True, exist_ok=True)
    deps = f'"mcp>=2", "{requirement}"' if requirement else '"mcp>=2"'
    (root / name / "pyproject.toml").write_text(f'[project]\nname = "{name}"\nversion = "1.0.0"\ndependencies = [{deps}]\n')


class TestBound:
    @pytest.mark.parametrize("name", ["a/b", "..", "x-mcp/sub", "", "X MCP", "-x"])
    def test_a_name_that_is_not_a_plain_package_name_is_refused(self, tmp_path, name):
        package(tmp_path, "a/b", "sheet-music-mcp-core>=0.3.2")
        problem = core_bound.check(name, tmp_path, lambda: pypi("0.3.2"))
        assert problem is not None and "not a package name" in problem

    def test_a_published_minimum_passes(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.3.2,<0.4.0")
        assert core_bound.check("x-mcp", tmp_path, lambda: pypi("0.3.0", "0.3.1", "0.3.2")) is None

    def test_an_unpublished_minimum_fails_and_says_what_to_tag_first(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.3.2,<0.4.0")
        problem = core_bound.check("x-mcp", tmp_path, lambda: pypi("0.3.0", "0.3.1"))
        assert "x-mcp requires sheet-music-mcp-core>=0.3.2" in problem
        assert "sheet-music-mcp-core/v0.3.2" in problem

    def test_a_newer_core_does_not_stand_in_for_the_minimum(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.3.2,<0.4.0")
        assert core_bound.check("x-mcp", tmp_path, lambda: pypi("0.3.1", "0.3.3")) is not None

    def test_a_yanked_minimum_fails(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.3.2")
        assert core_bound.check("x-mcp", tmp_path, lambda: pypi("0.3.2", yanked=("0.3.2",))) is not None

    def test_trailing_zeros_are_the_same_version(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.4")
        assert core_bound.check("x-mcp", tmp_path, lambda: pypi("0.4.0")) is None

    def test_the_core_itself_and_a_package_without_the_core_are_not_checked(self, tmp_path):
        package(tmp_path, "sheet-music-mcp-core", None)
        package(tmp_path, "y-mcp", None)

        def offline():
            raise AssertionError("no lookup needed")

        assert core_bound.check("sheet-music-mcp-core", tmp_path, offline) is None
        assert core_bound.check("y-mcp", tmp_path, offline) is None

    def test_an_unreachable_pypi_blocks_rather_than_passes(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core>=0.3.2")

        def down():
            raise OSError("no network")

        assert "try again" in core_bound.check("x-mcp", tmp_path, down)

    def test_a_dependency_without_a_lower_bound_is_refused(self, tmp_path):
        package(tmp_path, "x-mcp", "sheet-music-mcp-core<0.4.0")
        with pytest.raises(ValueError, match="lower bound"):
            core_bound.check("x-mcp", tmp_path, lambda: pypi("0.3.2"))


@pytest.mark.parametrize("server", SERVERS)
def test_every_server_in_this_repository_declares_a_parseable_core_minimum(server):
    bound = core_bound.core_lower_bound(REPO_ROOT / server / "pyproject.toml")
    assert bound and core_bound._normal(bound) >= (0, 3)


class TestCommand:
    def test_the_command_exits_one_when_the_core_is_not_published(self, tmp_path, monkeypatch):
        repo = make_repo(tmp_path / "repo")
        package(repo, "x-mcp", "sheet-music-mcp-core>=0.3.2")
        monkeypatch.setattr(core_bound, "fetch_pypi", lambda: pypi("0.3.1"))
        said = []

        code = main(["--repo", str(repo), "core-bound", "x-mcp"], say=said.append)

        assert code == 1 and "not on PyPI" in said[0]

    def test_the_command_exits_zero_when_it_is(self, tmp_path, monkeypatch):
        repo = make_repo(tmp_path / "repo")
        package(repo, "x-mcp", "sheet-music-mcp-core>=0.3.1")
        monkeypatch.setattr(core_bound, "fetch_pypi", lambda: pypi("0.3.1"))

        assert main(["--repo", str(repo), "core-bound", "x-mcp"], say=lambda _: None) == 0
