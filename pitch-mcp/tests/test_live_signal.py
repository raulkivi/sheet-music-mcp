"""What the live pitch frames report for weak, noisy and hum signals (PIT-10).

Synthesized with numpy at the tracker's rate and fed through the real PitchFrames (live YIN).
"""

import numpy as np
import pytest

from pitch_mcp.aligner import frame_status
from pitch_mcp.engine import TRACKER_SAMPLE_RATE, PitchFrames, ScoreSession

from . import simulated_singer as singer
from .live_singer import sing, take_notes
from .score_builder import melody

RATE = TRACKER_SAMPLE_RATE


def sine(freq, seconds=1.0, amplitude=0.3):
    t = np.arange(int(seconds * RATE)) / RATE
    return amplitude * np.sin(2 * np.pi * freq * t)


def noisy(audio, snr_db, seed=0):
    power = np.mean(audio**2) / 10 ** (snr_db / 10)
    return audio + np.random.default_rng(seed).normal(0.0, np.sqrt(power), len(audio))


def frames(audio):
    return PitchFrames().feed(np.asarray(audio, dtype=np.float32))[5:]  # skip the window filling


def statuses(audio, expected_hz):
    out = []
    for freq, confidence, _ in frames(audio):
        cents = 0 if freq <= 0 else round(1200 * np.log2(freq / expected_hz))
        out.append(frame_status(freq, confidence, cents))
    return out


class TestConfidence:
    def test_a_clean_tone_is_confident(self):
        assert all(c > 0.85 for _, c, _ in frames(sine(220)))

    def test_a_noisy_tone_is_uncertain_not_no_signal(self):
        found = statuses(noisy(sine(220), snr_db=0), 220)
        assert found.count("uncertain") > len(found) / 2, found
        assert found.count("no_signal") < len(found) / 4

    def test_the_confidence_falls_as_the_noise_rises(self):
        medians = [np.median([c for _, c, _ in frames(noisy(sine(220), snr))]) for snr in (20, 6, 0)]
        assert medians[0] > medians[1] > medians[2]

    @pytest.mark.parametrize("snr_db", [10, 6])
    def test_a_correct_take_in_moderate_noise_is_graded_on_pitch(self, snr_db):
        score = melody(["A3", "C4", "E4", "A4"], bpm=60)
        session = ScoreSession(score, "Soprano")
        audio = singer.render(singer.sung_notes(singer.reference_notes(score)))
        sing(session, noisy(audio, snr_db, seed=3))
        assert [n["status"] for n in take_notes(session)] == ["on_pitch"] * 4

    def test_a_wrong_note_in_moderate_noise_is_still_caught(self):
        score = melody(["A3", "C4", "E4", "A4"], bpm=60)
        session = ScoreSession(score, "Soprano")
        sung = singer.sharpen(singer.sung_notes(singer.reference_notes(score)), 2, cents=60)
        sing(session, noisy(singer.render(sung), 6, seed=3))
        assert [n["status"] for n in take_notes(session)] == ["on_pitch", "on_pitch", "sharp", "on_pitch"]

    def test_noise_alone_is_no_signal(self):
        noise = np.random.default_rng(1).normal(0, 0.1, RATE)
        found = statuses(noise, 220)
        assert found.count("no_signal") > 0.9 * len(found)


class TestLevelGate:
    def test_a_quiet_60_hz_hum_gives_no_pitch(self):
        assert all(freq == 0 for freq, _, _ in frames(sine(60, amplitude=0.002)))

    def test_silence_gives_no_pitch(self):
        assert all(freq == 0 for freq, _, _ in frames(np.zeros(RATE)))

    @pytest.mark.parametrize("amplitude", [0.01, 0.02])
    def test_a_quiet_singer_is_still_heard_and_graded(self, amplitude):
        score = melody(["C4", "D4", "E4", "F4"], bpm=120)
        session = ScoreSession(score, "Soprano")
        sing(session, singer.render(singer.sung_notes(singer.reference_notes(score)), amplitude=amplitude))
        assert [n["status"] for n in take_notes(session)] == ["on_pitch"] * 4
