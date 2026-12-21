"""analyze_recording takes 16-bit PCM WAV only, judged by the file's header (PIT-15)."""

import json

import numpy as np
import pytest
from scipy.io import wavfile

from pitch_mcp.server import call_tool
from pitch_mcp.utils import validate_audio_path

from .test_engine import FOUR_NOTE_MUSICXML
from .wav_files import pcm_wav


async def analyze(path):
    [block] = await call_tool("analyze_recording", {"audio_path": str(path), "musicxml": FOUR_NOTE_MUSICXML, "part": "S"})
    return json.loads(block.text)


@pytest.mark.parametrize("make", [
    lambda d: pcm_wav(d / "take.wav", 3),  # 24-bit PCM
    lambda d: pcm_wav(d / "take.wav", 1),  # 8-bit PCM
    lambda d: (wavfile.write(str(d / "take.wav"), 22050, np.zeros(2205, dtype=np.float32)), d / "take.wav")[1],
    lambda d: ((d / "take.wav").write_bytes(b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb" * 500), d / "take.wav")[1],
    lambda d: ((d / "take.wav").write_bytes(b""), d / "take.wav")[1],
], ids=["24_bit", "8_bit", "32_bit_float", "renamed_mp3", "empty"])
async def test_anything_but_16_bit_pcm_is_unsupported(audio_root, make):
    result = await analyze(make(audio_root))
    assert result["error_code"] == "UNSUPPORTED_FORMAT"


def test_16_bit_pcm_is_accepted_whatever_the_extension(tmp_path):
    assert validate_audio_path(str(pcm_wav(tmp_path / "take.wav", 2))) == (True, "")
    assert validate_audio_path(str(pcm_wav(tmp_path / "take.WAVE", 2))) == (True, "")


def test_the_reason_names_what_the_file_is(tmp_path):
    ok, reason = validate_audio_path(str(pcm_wav(tmp_path / "take.wav", 3)))
    assert not ok and "24-bit" in reason
