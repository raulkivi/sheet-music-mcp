"""Which suites gate which package, and what each suite requires."""

import pytest

from release_evidence.checklist import load_rows
from release_evidence.record import KNOWN_SUITES
from release_evidence.suites import PACKAGE_SUITES, SUITES, suites_for_package


def names(package):
    return [suite.name for suite in suites_for_package(package)]


class TestSuitesForPackage:
    @pytest.mark.parametrize("package, suite", [
        ("pitch-mcp", "pitch-mic"),
        ("render-mcp", "claude-desktop-host"),
        ("omr-mcp", "omr-real-engines"),
        ("synth-mcp", "synth-by-ear"),
        ("comparer-mcp", "apps-host-comparer"),
        ("musicxml-abc-mcp", "apps-host-abc"),
    ])
    def test_every_server_needs_its_real_backend_or_host_run(self, package, suite):
        assert names(package) == [suite]

    @pytest.mark.parametrize("package", ["sheet-music-mcp-core", "unknown"])
    def test_other_packages_are_not_gated(self, package):
        assert names(package) == []

    def test_every_suite_is_known_to_the_record_and_gates_a_package(self):
        assert set(SUITES) == set(KNOWN_SUITES)
        assert {name for suites in PACKAGE_SUITES.values() for name in suites} == set(SUITES)


class TestRequiredTests:
    def test_pitch_mic_requires_the_two_manual_tests(self):
        assert SUITES["pitch-mic"].required_tests == ("PM1", "PM2")

    @pytest.mark.parametrize("name, checklist", [
        ("claude-desktop-host", "claude_desktop_host"),
        ("omr-real-engines", "omr_real_engines"),
        ("synth-by-ear", "synth_by_ear"),
        ("apps-host-comparer", "apps_host_comparer"),
        ("apps-host-abc", "apps_host_abc"),
    ])
    def test_a_walked_suite_requires_every_required_checklist_row(self, name, checklist):
        rows = [row.id for row in load_rows(name=checklist) if row.required]
        assert rows and SUITES[name].required_tests == tuple(rows)

    def test_the_real_engine_suites_cover_both_omr_engines_and_fluidsynth(self):
        text = " ".join(row.text for row in load_rows(name="omr_real_engines"))
        assert "oemer" in text and "Audiveris" in text and "multi-page" in text
        assert "FluidSynth" in " ".join(s.asks[0][1] for s in [SUITES["synth-by-ear"]])

    def test_only_the_microphone_run_takes_an_input_device(self):
        assert [name for name, suite in SUITES.items() if suite.input_device] == ["pitch-mic"]

    def test_each_suite_tells_the_owner_how_to_run_it(self):
        assert "PITCH_MANUAL_EVIDENCE=1" in SUITES["pitch-mic"].run_hint
        for name, suite in SUITES.items():
            if suite.checklist:
                assert f"release-evidence checklist {name}" in suite.run_hint
