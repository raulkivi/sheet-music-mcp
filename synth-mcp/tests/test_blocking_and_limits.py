"""SYN-7: synthesis leaves the event loop free, and output length is bounded."""

import asyncio
import json
import time
from pathlib import Path

import pytest

from synth_mcp import engine
from synth_mcp.server import call_tool

from .midi_helpers import fake_render, fixture

SATB = fixture("satb_4bars.musicxml")  # 90 BPM for bars 1-2, 120 from bar 3: 16/3 s + 4 s
LONG = (Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
        / "satb12_c_minor_44_all_features.musicxml").read_text(encoding="utf-8")


class TestExpectedSeconds:
    def test_follows_the_tempo_map(self):
        assert engine.expected_seconds(engine.extract_midi(SATB, None, 1.0)) == pytest.approx(16 / 3 + 4)

    def test_scales_with_the_tempo_factor(self):
        assert engine.expected_seconds(engine.extract_midi(SATB, None, 0.5)) == pytest.approx(2 * (16 / 3 + 4))

    def test_counts_repeats_and_count_in(self):
        midi = engine.extract_midi(SATB, None, 1.0, repeat=2, count_in_bars=1)
        # one 4/4 count-in bar at 90 (8/3 s), then the music twice
        assert engine.expected_seconds(midi) == pytest.approx(8 / 3 + 2 * (16 / 3 + 4))


class TestLengthLimit:
    async def test_huge_request_is_rejected_before_rendering(self, monkeypatch):
        rendered = []
        monkeypatch.setattr("synth_mcp.server.synthesize_midi", lambda *a: rendered.append(a) or fake_render(*a))

        result = await call_tool("synthesize", {"musicxml": LONG, "repeat": 20, "tempo_factor": 0.25})
        payload = json.loads(result[0].text)

        assert payload["error_code"] == "INVALID_PARAMETER"
        assert "minutes" in payload["hint"]
        assert rendered == []

    async def test_limit_comes_from_the_environment(self, monkeypatch):
        monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)
        monkeypatch.setenv("SYNTH_MAX_AUDIO_SECONDS", "5")

        result = await call_tool("synthesize", {"musicxml": SATB})

        assert json.loads(result[0].text)["error_code"] == "INVALID_PARAMETER"

    async def test_ordinary_request_is_rendered(self, monkeypatch):
        monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)

        result = await call_tool("synthesize", {"musicxml": LONG})

        assert "error" not in json.loads(result[0].text)

    @pytest.mark.parametrize("value", ["abc", "-1", "0"])
    def test_invalid_limit_falls_back_to_the_default(self, monkeypatch, value):
        monkeypatch.setenv("SYNTH_MAX_AUDIO_SECONDS", value)
        assert engine.max_audio_seconds() == engine.DEFAULT_MAX_AUDIO_SECONDS


class TestEventLoop:
    async def test_ticker_runs_during_a_slow_render(self, monkeypatch):
        def slow_render(midi_bytes, output_path):
            time.sleep(0.3)
            return fake_render(midi_bytes, output_path)

        monkeypatch.setattr("synth_mcp.server.synthesize_midi", slow_render)
        ticks = 0

        async def ticker():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1

        task = asyncio.create_task(ticker())
        try:
            result = await call_tool("synthesize", {"musicxml": SATB})
        finally:
            task.cancel()
        assert "error" not in json.loads(result[0].text)
        assert ticks >= 10

    async def test_ticker_runs_during_slow_midi_extraction(self, monkeypatch):
        real = engine.extract_midi

        def slow_extract(*args, **kwargs):
            time.sleep(0.3)
            return real(*args, **kwargs)

        monkeypatch.setattr("synth_mcp.server.extract_midi", slow_extract)
        monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)
        ticks = 0

        async def ticker():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1

        task = asyncio.create_task(ticker())
        try:
            await call_tool("synthesize", {"musicxml": SATB})
        finally:
            task.cancel()
        assert ticks >= 10
