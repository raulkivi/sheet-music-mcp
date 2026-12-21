"""A microphone that does not offer 22 050 Hz (PIT-14): the stream opens at the device's own
rate and the blocks are resampled for the tracker. A fake sounddevice module; no hardware."""

import sys
import threading
import types

import numpy as np
import pytest

from pitch_mcp.engine import TRACKER_SAMPLE_RATE, ProcessingError, ScoreSession, SoundDeviceSource

from .test_engine import FOUR_NOTE_MUSICXML


class OnlyRateStream:
    """An InputStream double for a device that offers one sample rate."""

    rate = 48000
    instances: list = []

    def __init__(self, **kwargs):
        if kwargs["samplerate"] != self.rate:
            raise RuntimeError("Invalid sample rate")
        self.kwargs = kwargs
        OnlyRateStream.instances.append(self)

    def start(self):
        pass

    def stop(self):
        pass

    def close(self):
        pass


@pytest.fixture
def device_48k(monkeypatch):
    OnlyRateStream.instances = []
    module = types.SimpleNamespace(
        InputStream=OnlyRateStream,
        query_devices=lambda device=None, kind=None: {"default_samplerate": 48000.0, "max_input_channels": 1},
    )
    monkeypatch.setitem(sys.modules, "sounddevice", module)
    return OnlyRateStream


def play(callback, audio, block):
    for i in range(0, len(audio) - block + 1, block):
        chunk = audio[i:i + block].astype(np.float32).reshape(-1, 1)
        callback(chunk, block, None, None)


def test_a_device_that_offers_only_48_khz_starts_monitoring(device_48k):
    received, done = [], threading.Event()

    def sink(chunk):
        received.append(chunk)
        if sum(len(c) for c in received) >= 0.98 * TRACKER_SAMPLE_RATE:
            done.set()

    source = SoundDeviceSource()
    source.start(sink)
    [stream] = device_48k.instances
    assert stream.kwargs["samplerate"] == 48000
    t = np.arange(48000) / 48000
    play(stream.kwargs["callback"], 0.5 * np.sin(2 * np.pi * 440 * t), stream.kwargs["blocksize"])
    assert done.wait(2.0)
    source.close()
    total = sum(len(c) for c in received)
    assert total == pytest.approx(TRACKER_SAMPLE_RATE, rel=0.02)


def test_a_session_on_a_48_khz_device_hears_the_right_pitch(device_48k):
    session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
    session.start()
    [stream] = device_48k.instances
    t = np.arange(int(0.4 * 48000)) / 48000
    play(stream.kwargs["callback"], 0.5 * np.sin(2 * np.pi * 261.63 * t), stream.kwargs["blocksize"])
    for _ in range(200):
        position = session.get_position()
        if position["status"] != "no_signal":
            break
        threading.Event().wait(0.01)
    session.stop()
    assert (position["expected_note"], position["status"]) == ("C4", "on_pitch")


def test_a_device_that_opens_at_no_rate_is_still_an_error(monkeypatch):
    def refuse(**kwargs):
        raise RuntimeError("no input device")

    module = types.SimpleNamespace(
        InputStream=refuse,
        query_devices=lambda device=None, kind=None: {"default_samplerate": 44100.0, "max_input_channels": 1},
    )
    monkeypatch.setitem(sys.modules, "sounddevice", module)
    with pytest.raises(ProcessingError) as exc:
        SoundDeviceSource().start(lambda chunk: None)
    assert exc.value.error_code == "PROCESSING_FAILED"
