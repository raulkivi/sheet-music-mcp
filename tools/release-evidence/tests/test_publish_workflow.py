"""publish.yml builds once, away from the publishing rights, and uploads the file that was tested."""

import re
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[3] / ".github" / "workflows" / "publish.yml"
# Steps that fetch and run code from npm or PyPI.
RUNS_THIRD_PARTY_CODE = ("uv build", "uv sync", "uv run", "uv pip", "uv tool", "uvx", "pip install", "pipx", "npm ", "npx", "--install", "setup-uv", "setup-node")


def _jobs() -> dict[str, str]:
    text = WORKFLOW.read_text(encoding="utf-8").split("\njobs:\n", 1)[1]
    # Comments describe the jobs in words the checks below look for.
    text = "".join(line for line in text.splitlines(keepends=True) if not line.lstrip().startswith("#"))
    parts = re.split(r"^  ([a-z][a-z-]*):\n", text, flags=re.MULTILINE)
    return dict(zip(parts[1::2], parts[2::2]))


def _needs(job: str) -> set[str]:
    return set(re.findall(r"[a-z][a-z-]*", re.search(r"^    needs:(.*)$", job, flags=re.MULTILINE).group(1)))


def test_the_distributions_are_built_once_in_a_job_that_cannot_publish():
    builders = {name: job for name, job in _jobs().items() if "uv build" in job}
    assert list(builders) == ["build"]
    assert "id-token" not in builders["build"] and "environment:" not in builders["build"]
    assert "actions/upload-artifact@" in builders["build"]


def test_the_job_with_publishing_rights_runs_no_code_from_npm_or_pypi():
    privileged = {name: job for name, job in _jobs().items() if "id-token: write" in job}
    assert list(privileged) == ["publish"]
    assert [step for step in RUNS_THIRD_PARTY_CODE if step in privileged["publish"]] == []


def test_the_install_check_and_the_upload_use_the_built_artifact():
    jobs = _jobs()
    for name in ("wheel-install", "publish"):
        assert "actions/download-artifact@" in jobs[name], name
        assert "build" in _needs(jobs[name]), name
    assert {"evidence", "core-bound", "wheel-install"} <= _needs(jobs["publish"])


def test_every_action_is_pinned_to_a_commit():
    uses = re.findall(r"uses: (\S+)", WORKFLOW.read_text(encoding="utf-8"))
    assert uses and all(re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", use) for use in uses)


def test_the_built_files_are_checked_before_they_are_installed_or_uploaded():
    jobs = _jobs()
    assert re.search(r"^    outputs:\n      sums: ", jobs["build"], flags=re.MULTILINE)
    assert jobs["build"].index("sums=") < jobs["build"].index("actions/upload-artifact@")
    # Only the two distributions are uploaded: `uv build` also writes a .gitignore into dist/.
    assert re.search(r"path: \|\n.+/dist/\*\.whl\n.+/dist/\*\.tar\.gz\n", jobs["build"])
    check = "tools/release-evidence/check-dist.sh dist"
    for name, after in (("wheel-install", "check-wheel"), ("publish", "pypa/gh-action-pypi-publish@")):
        job = jobs[name]
        assert "SUMS: ${{ needs.build.outputs.sums }}" in job, name
        assert job.index("actions/download-artifact@") < job.index(check) < job.index(after), name


def test_the_tool_tests_run_when_the_publish_workflow_changes():
    triggers = (WORKFLOW.parent / "release-evidence.yml").read_text(encoding="utf-8")
    assert triggers.count("- .github/workflows/publish.yml") == 2
