"""The steps of pitch_mcp.warping on hand-made frames (PIT-1): no audio, no detector."""

import numpy as np
import pytest

from pitch_mcp.warping import (
    assign_frames,
    equal_pitch_runs,
    monotonic_assignment,
    note_in_time,
    piecewise_linear,
)

HOP = 0.02


def notes(*midis, length=0.5):
    return [
        {"midi": m, "start_sec": i * length, "end_sec": (i + 1) * length, "note_name": str(m),
         "freq_hz": 440 * 2 ** ((m - 69) / 12), "measure": 1, "beat": 1.0 + i}
        for i, m in enumerate(midis)
    ]


def frames(*blocks):
    """(midi, seconds) blocks sung back to back, one frame per HOP: (times, midis)."""
    times, midis, t = [], [], 0.0
    for midi, seconds in blocks:
        for _ in range(int(round(seconds / HOP))):
            times.append(t)
            midis.append(midi)
            t += HOP
    return np.array(times), np.array(midis, dtype=np.float64)


class TestMonotonicAssignment:
    def test_follows_the_notes_in_order(self):
        _, midis = frames((60, 0.1), (62, 0.1), (64, 0.1))
        assert monotonic_assignment(midis, np.array([60.0, 62, 64])).tolist() == [0] * 5 + [1] * 5 + [2] * 5

    def test_never_goes_back(self):
        _, midis = frames((60, 0.1), (62, 0.1), (60, 0.1))
        assignment = monotonic_assignment(midis, np.array([60.0, 62, 64]))
        assert (np.diff(assignment) >= 0).all()

    def test_a_take_that_stops_early_leaves_the_later_notes_without_frames(self):
        _, midis = frames((60, 0.2), (62, 0.2))
        assignment = monotonic_assignment(midis, np.array([60.0, 62, 64, 65, 67]))
        assert set(assignment.tolist()) == {0, 1}

    def test_a_skipped_note_is_jumped_when_the_take_is_long_enough(self):
        _, midis = frames((60, 0.2), (64, 0.2))
        assignment = monotonic_assignment(midis, np.array([60.0, 62, 64]))
        assert assignment[0] == 0 and assignment[-1] == 2


class TestPiecewiseLinear:
    def test_no_points_is_the_identity(self):
        assert piecewise_linear(np.array([]), np.array([]))(np.array([1.5])).tolist() == [1.5]

    def test_one_point_is_a_shift(self):
        assert piecewise_linear(np.array([2.0]), np.array([0.5]))(np.array([3.0])).tolist() == [1.5]

    def test_interpolates_and_extends_with_the_end_slopes(self):
        warp = piecewise_linear(np.array([1.0, 3.0]), np.array([0.0, 1.0]))  # slope 0.5
        assert warp(np.array([0.0, 2.0, 5.0])).tolist() == pytest.approx([-0.5, 0.5, 2.0])


class TestRunsAndTime:
    def test_equal_pitch_runs(self):
        assert equal_pitch_runs(notes(60, 60, 62, 60)) == [range(0, 2), range(2, 3), range(3, 4)]

    def test_note_in_time_takes_the_nearer_neighbor_in_a_rest(self):
        seq = notes(60, 62)
        seq[1] = {**seq[1], "start_sec": 1.0, "end_sec": 1.5}
        starts = np.array([n["start_sec"] for n in seq])
        assert [note_in_time(t, seq, starts) for t in (-1.0, 0.2, 0.6, 0.9, 2.0)] == [0, 0, 0, 1, 1]


class TestAssignFrames:
    def test_a_lead_in_and_a_slower_tempo_are_learned(self):
        times, midis = frames((60, 0.8), (62, 0.8), (64, 0.8))  # 0.5 s notes sung 1.6x longer
        times = times + 1.0  # after a one-second lead-in
        by_note, warped = assign_frames(times, midis, notes(60, 62, 64))
        assert [len(f) for f in by_note] == [40, 40, 40]
        assert warped[0] == pytest.approx(0.0, abs=0.05)
        assert warped[-1] == pytest.approx(1.5, abs=0.05)

    def test_a_wrong_note_in_its_own_time_stays_with_its_note(self):
        # E sung as G, then F and G correct: the G sung early must not take G's place.
        times, midis = frames((60, 0.5), (62, 0.5), (67, 0.5), (65, 0.5), (67, 0.5), (69, 0.5))
        by_note, _ = assign_frames(times, midis, notes(60, 62, 64, 65, 67, 69))
        assert [round(float(np.median(midis[f]))) for f in by_note] == [60, 62, 67, 65, 67, 69]
