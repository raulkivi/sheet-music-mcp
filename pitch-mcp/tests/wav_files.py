"""Small WAV files for tests that only need analyze_recording to accept a path."""

import wave
from pathlib import Path


def pcm_wav(path: Path, sample_width: int = 2, rate: int = 22050, seconds: float = 0.1) -> Path:
    """Write a silent mono PCM WAV with the given sample width in bytes."""
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(sample_width)
        out.setframerate(rate)
        out.writeframes(bytes(sample_width * int(rate * seconds)))
    return path
