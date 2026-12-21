"""Remediation results on real audio (SYN-1 to SYN-13): what FluidSynth actually renders.

Needs libfluidsynth and a soundfont, so everything here is an integration test. The soundfont is
resolved at import (see test_starting_pitches.py). Scores are a few short notes, so each render
takes about a second.
"""

import os
from pathlib import Path

import numpy as np
import pytest

from synth_mcp.engine import extract_midi, synthesize_midi

from .audio_features import read_wav
from .score_builder import Part, Score, note, transpose

DEFAULT_SOUNDFONT = "/usr/share/sounds/sf2/TimGM6mb.sf2"


def _soundfont():
    for candidate in (os.environ.get("SYNTH_SOUNDFONT_PATH"), DEFAULT_SOUNDFONT):
        if candidate and Path(candidate).is_file():
            return candidate
    return None


SOUNDFONT = _soundfont()

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(SOUNDFONT is None, reason="No soundfont: set SYNTH_SOUNDFONT_PATH"),
]


@pytest.fixture
def render(tmp_path, monkeypatch):
    monkeypatch.setenv("SYNTH_SOUNDFONT_PATH", SOUNDFONT)
    counter = iter(range(1000))

    def _render(text, parts=None, tempo_factor=1.0, **practice):
        path = tmp_path / f"render-{next(counter)}.wav"
        duration = synthesize_midi(extract_midi(text, parts, tempo_factor, **practice), str(path))
        return path, duration

    return _render


def fundamental_hz(path, start_s: float, end_s: float) -> float:
    """The strongest fundamental between ``start_s`` and ``end_s`` (harmonic product spectrum)."""
    samples, rate, _ = read_wav(path)
    mono = samples.mean(axis=1)[int(start_s * rate):int(end_s * rate)]
    spectrum = np.abs(np.fft.rfft(mono * np.hanning(len(mono)), n=8 * len(mono)))
    product = spectrum.copy()
    for k in (2, 3):
        decimated = spectrum[::k]
        product[: len(decimated)] *= decimated
        product[len(decimated):] = 0
    freqs = np.fft.rfftfreq(8 * len(mono), 1 / rate)
    band = (freqs > 50) & (freqs < 1500)
    return float(freqs[band][np.argmax(product[band])])


def semitones(f: float, midi: int) -> float:
    return 12 * np.log2(f / (440.0 * 2 ** ((midi - 69) / 12)))


class TestTranspositionOnAudio:
    """SYN-1: the octave tenor sounds an octave below its written pitch."""

    def test_octave_tenor_fundamental(self, render):
        tenor = Part("P1", "Tenor", [note("A4")], extra=transpose(0, 0, -1))
        path, _ = render(Score([tenor]).xml(), timbre="piano")
        found = fundamental_hz(path, 0.2, 1.2)  # 120 BPM: the whole note lasts 2 s
        assert abs(semitones(found, 57)) < 0.5, found  # A3 = 220 Hz, not A4 = 440 Hz


class TestMeasureCutOnAudio:
    """SYN-2: a cut that starts inside a repeat plays each bar once (durations differ by whole
    bars; the release tail cancels out)."""

    def test_cut_into_repeat_lasts_two_bars(self, render):
        from .test_measure_cuts import repeated_score

        _, two_bars = render(repeated_score(), measures=[3, 4])
        _, one_bar = render(repeated_score(), measures=[4, 4])
        assert two_bars - one_bar == pytest.approx(2.0, abs=0.05)  # one 4/4 bar at 120 BPM


class TestTempoOnAudio:
    def test_factor_applies_before_the_first_mark(self, render):
        """SYN-3: bar 1 (no mark) at factor 2 lasts 1 s (240 BPM), not 2 s (unscaled 120)."""
        from .test_tempo_marks import late_mark_score

        _, whole = render(late_mark_score(), tempo_factor=2.0)
        _, from_bar_two = render(late_mark_score(), tempo_factor=2.0, measures=[2, 3])
        assert whole - from_bar_two == pytest.approx(1.0, abs=0.05)

    def test_every_selection_plays_the_same_tempo_map(self, render):
        """SYN-4: S 90 at bar 1 and 100 at bar 4, A 60 at bar 3; every selection lasts as long."""
        from .test_tempo_marks import split_marks_score

        text = split_marks_score()
        durations = [render(text, parts)[1] for parts in (None, ["S"], ["A"])]
        _, last_bar = render(text, ["A"], measures=[4, 4])
        assert max(durations) - min(durations) < 0.05, durations
        # bars 1-3: 4 quarters at 90, 90 and 60 BPM
        assert durations[2] - last_bar == pytest.approx(8 / 1.5 + 4.0, abs=0.05)


class TestLengthOnAudio:
    def test_expected_seconds_is_the_wav_without_its_release_tail(self, render):
        """SYN-7: the limit is checked on expected_seconds; the WAV adds only the release tail."""
        from synth_mcp.engine import expected_seconds

        from .midi_helpers import fixture

        text = fixture("satb_4bars.musicxml")
        _, duration = render(text, tempo_factor=2.0)
        tail = duration - expected_seconds(extract_midi(text, None, 2.0))
        assert 2.5 < tail < 3.6, tail


class TestPickupCountInOnAudio:
    def test_count_in_before_a_pickup_adds_only_the_missing_beats(self, render):
        """SYN-9: 3/4, one-beat pickup, 84 BPM: one count-in bar adds two beats (1.43 s), not three."""
        from synth_mcp.engine import count_in_seconds

        from .midi_helpers import fixture

        text = fixture("pickup_sound_tempo.musicxml")
        _, plain = render(text)
        _, counted = render(text, count_in_bars=1)
        assert counted - plain == pytest.approx(2 * 60 / 84, abs=0.05)
        assert count_in_seconds(extract_midi(text, None, 1.0, count_in_bars=1)) == pytest.approx(2 * 60 / 84)


class TestPartRepeatsOnAudio:
    def test_alto_alone_plays_the_repeat_written_in_the_soprano(self, render):
        """SYN-10: both parts last six bars (the repeat of bars 2-3 is written in the soprano only)."""
        from .test_part_repeats import _score

        text = _score(False)
        _, soprano = render(text, ["S"])
        _, alto = render(text, ["A"])
        assert alto == pytest.approx(soprano, abs=0.05)


class TestHeadroomOnAudio:
    def test_full_mix_at_maximum_gains_does_not_clip(self, render):
        """Plan improvement: four parts at gain 2.0 stay below full scale (peak about 0.9 with
        TimGM6mb; 0.97 with FluidR3_GM, so more parts may clip)."""
        from pathlib import Path

        from .audio_features import clipped_sample_count

        scores = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
        text = (scores / "satb12_c_minor_44_all_features.musicxml").read_text(encoding="utf-8")
        gains = {"S": 2.0, "A": 2.0, "T": 2.0, "B": 2.0}
        path, _ = render(text, tempo_factor=2.0, measures=[1, 4], part_gains=gains)
        samples, _, _ = read_wav(path)
        assert clipped_sample_count(samples) == 0
