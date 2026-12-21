"""starting_pitches offers its clip by id as well as by path (owner decision 2026-12-21).

The clip is registered in the server's artifact store, like a synthesize track, and read back in
bounded chunks with read_audio_chunk, so a host that never passes paths (the local Rehearsal
Studio) can still play it. Everything the tool returned before is unchanged. FluidSynth is never
used: clip.synthesize_midi is replaced by a fake that writes a short WAV.
"""

import asyncio
import base64
import json
import math
import struct
import wave
from pathlib import Path

import jsonschema
import pytest
from mcp import Client
from sheet_music_mcp_core.artifacts import MAX_CHUNK_BYTES, ArtifactError, FileArtifactStore, InMemoryArtifactStore

import synth_mcp.clip as clip
import synth_mcp.server as server
from synth_mcp.presenter import STARTING_PITCHES_OUTPUT_SCHEMA
from synth_mcp.server import app, call_tool, call_tool_result, list_tools

from .conftest import use_store
from .midi_helpers import fixture

SATB = fixture("satb_4bars.musicxml")


@pytest.fixture(autouse=True)
def output_root(tmp_path, monkeypatch):
    root = tmp_path / "root"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    monkeypatch.delenv("SYNTH_SOUNDFONT_PATH", raising=False)
    return root


@pytest.fixture
def rendered(monkeypatch):
    """A fake FluidSynth writing 1 s of a stereo 44.1 kHz tone; the clip is then mono 16 kHz."""

    def fake(midi_bytes, output_path):
        rate, frames = 44100, 44100
        with wave.open(str(output_path), "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(
                b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate))) * 2 for i in range(frames))
            )
        return 1.0

    monkeypatch.setattr(clip, "synthesize_midi", fake)


def _text(result) -> dict:
    return json.loads(result.content[0].text)


def _code(result) -> str:
    return _text(result)["error_code"]


async def _pitches(**arguments):
    result = await call_tool_result("starting_pitches", {"musicxml": SATB, **arguments})
    assert not result.is_error, result.content
    return result


async def _read_all(audio_id: str, size: int) -> bytes:
    pieces, offset = [], 0
    while True:
        chunk = await call_tool_result("read_audio_chunk", {"audio_id": audio_id, "offset": offset, "length": size})
        assert not chunk.is_error, chunk.content
        assert chunk.structured_content["length"] <= size
        pieces.append(base64.b64decode(chunk.structured_content["data_b64"]))
        if chunk.structured_content["eof"]:
            return b"".join(pieces)
        offset += chunk.structured_content["length"]


class TestTheId:
    async def test_the_clip_has_an_id_and_its_byte_length(self, rendered):
        result = await _pitches()

        data = _text(result)
        path = Path(data["audio_path"])
        assert isinstance(data["audio_id"], str) and data["audio_id"]
        assert data["byte_length"] == path.stat().st_size
        assert str(path) not in data["audio_id"]

    async def test_structured_content_carries_the_id_and_no_path(self, rendered):
        result = await _pitches()

        structured = result.structured_content
        jsonschema.validate(structured, STARTING_PITCHES_OUTPUT_SCHEMA)
        data = _text(result)
        assert structured == {
            "text": data["text"],
            "parts": data["parts"],
            "duration_seconds": data["duration_seconds"],
            "audio_id": data["audio_id"],
            "byte_length": data["byte_length"],
        }
        assert data["audio_path"] not in json.dumps(structured)

    async def test_a_caller_chosen_output_path_also_gets_an_id(self, rendered, output_root):
        result = await _pitches(output_path="start.wav")

        assert _text(result)["audio_path"] == str(output_root / "start.wav")
        assert await _read_all(result.structured_content["audio_id"], 4096) == (output_root / "start.wav").read_bytes()

    async def test_each_call_gets_its_own_id(self, rendered):
        first = await _pitches()
        second = await _pitches()

        assert first.structured_content["audio_id"] != second.structured_content["audio_id"]

    async def test_the_real_file_store_takes_the_clip(self, rendered, monkeypatch, output_root):
        use_store(monkeypatch, FileArtifactStore(output_root=output_root, auto_sweep=False))
        result = await _pitches()

        audio_id = result.structured_content["audio_id"]
        assert await _read_all(audio_id, 1000) == Path(_text(result)["audio_path"]).read_bytes()


class TestChunks:
    @pytest.mark.parametrize("size", (1, 777, 32000, MAX_CHUNK_BYTES))
    async def test_chunks_reassemble_to_exactly_the_file(self, rendered, size):
        result = await _pitches(parts=["S"])

        got = await _read_all(result.structured_content["audio_id"], size)

        assert got == Path(_text(result)["audio_path"]).read_bytes()
        assert len(got) == result.structured_content["byte_length"]

    async def test_unknown_id_is_invalid_parameter(self):
        result = await call_tool_result("read_audio_chunk", {"audio_id": "nope", "offset": 0, "length": 10})

        assert result.is_error
        assert _code(result) == "INVALID_PARAMETER"

    async def test_expired_id_is_invalid_parameter(self, rendered, monkeypatch):
        now = [0.0]
        use_store(monkeypatch, InMemoryArtifactStore(ttl_seconds=5, clock=lambda: now[0]))
        result = await _pitches()

        now[0] = 5
        expired = await call_tool_result(
            "read_audio_chunk", {"audio_id": result.structured_content["audio_id"], "offset": 0, "length": 10}
        )

        assert expired.is_error
        assert _code(expired) == "INVALID_PARAMETER"

    async def test_expiry_never_deletes_the_clip(self, rendered, monkeypatch):
        now = [0.0]
        use_store(monkeypatch, InMemoryArtifactStore(ttl_seconds=5, clock=lambda: now[0]))
        result = await _pitches()

        now[0] = 5
        await call_tool_result("read_audio_chunk", {"audio_id": result.structured_content["audio_id"], "offset": 0, "length": 10})

        assert Path(_text(result)["audio_path"]).is_file()

    async def test_negative_offset_is_invalid_parameter(self, rendered):
        result = await _pitches()

        bad = await call_tool_result(
            "read_audio_chunk", {"audio_id": result.structured_content["audio_id"], "offset": -1, "length": 10}
        )

        assert bad.is_error
        assert _code(bad) == "INVALID_PARAMETER"

    async def test_offset_past_the_end_reads_nothing(self, rendered):
        # The shared chunk rule: at or past the end there are no bytes, and eof is true.
        result = await _pitches()
        size = result.structured_content["byte_length"]

        past = await call_tool_result(
            "read_audio_chunk", {"audio_id": result.structured_content["audio_id"], "offset": size + 10, "length": 10}
        )

        assert not past.is_error
        assert past.structured_content["length"] == 0
        assert past.structured_content["eof"] is True
        assert past.structured_content["data_b64"] == ""

    async def test_a_chunk_over_the_limit_is_invalid_parameter(self, rendered):
        result = await _pitches()

        bad = await call_tool_result(
            "read_audio_chunk",
            {"audio_id": result.structured_content["audio_id"], "offset": 0, "length": MAX_CHUNK_BYTES + 1},
        )

        assert bad.is_error
        assert _code(bad) == "INVALID_PARAMETER"

    async def test_read_audio_chunk_names_starting_pitches(self):
        tool = next(t for t in await list_tools() if t.name == "read_audio_chunk")

        assert "starting_pitches" in tool.description
        assert tool.input_schema["properties"]["length"]["maximum"] == MAX_CHUNK_BYTES


class TestWithoutAudio:
    async def test_no_soundfont_gives_null_id_in_the_text_and_none_in_structured(self):
        result = await call_tool_result("starting_pitches", {"musicxml": SATB})

        assert not result.is_error
        data = _text(result)
        assert data["audio_id"] is None and data["byte_length"] is None
        assert data["audio_path"] is None
        structured = result.structured_content
        jsonschema.validate(structured, STARTING_PITCHES_OUTPUT_SCHEMA)
        assert "audio_id" not in structured and "byte_length" not in structured
        assert structured["audio_unavailable"] == data["audio_unavailable"]
        assert structured["duration_seconds"] is None

    async def test_a_store_failure_keeps_the_clip(self, rendered, monkeypatch):
        class Refusing(InMemoryArtifactStore):
            def put(self, path, kind):
                raise OSError("disk trouble")

        use_store(monkeypatch, Refusing())
        result = await _pitches()

        data = _text(result)
        assert Path(data["audio_path"]).is_file()
        assert data["audio_id"] is None and data["byte_length"] is None
        assert "audio_id" not in result.structured_content
        assert [b.type for b in result.content] == ["text", "audio", "resource_link"]


class TestStoreErrors:
    """Only the store's own errors and OSError degrade to a clip by path; anything else is a bug."""

    async def test_an_artifact_error_keeps_the_clip(self, rendered, monkeypatch, caplog):
        class Refusing(InMemoryArtifactStore):
            def put(self, path, kind):
                raise ArtifactError("Artifact path must not contain symlinks", "INVALID_PARAMETER")

        use_store(monkeypatch, Refusing())
        result = await _pitches()

        data = _text(result)
        assert Path(data["audio_path"]).is_file()
        assert data["audio_id"] is None and data["byte_length"] is None
        assert [b.type for b in result.content] == ["text", "audio", "resource_link"]
        assert "not offered by id" in caplog.text

    async def test_an_unrelated_error_is_not_hidden(self, rendered, monkeypatch):
        class Broken(InMemoryArtifactStore):
            def put(self, path, kind):
                raise TypeError("a bug")

        use_store(monkeypatch, Broken())

        with pytest.raises(TypeError):
            await call_tool_result("starting_pitches", {"musicxml": SATB})

    def test_an_unrelated_error_is_processing_failed_over_the_protocol(self, rendered, monkeypatch):
        class Broken(InMemoryArtifactStore):
            def put(self, path, kind):
                raise TypeError("a bug")

        use_store(monkeypatch, Broken())

        async def go():
            async with Client(app) as client:
                return await client.call_tool("starting_pitches", {"musicxml": SATB})

        result = asyncio.run(go())

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "PROCESSING_FAILED"


class _Recording(InMemoryArtifactStore):
    def __init__(self):
        super().__init__()
        self.stored: list[Path] = []

    def put(self, path, kind):
        self.stored.append(Path(path))
        return super().put(path, kind)


class TestOutputPathConfinement:
    """A caller's output_path that leaves the output root is refused and never stored (security review)."""

    async def test_a_path_outside_the_root_is_refused_and_not_stored(self, rendered, monkeypatch, tmp_path):
        store = _Recording()
        use_store(monkeypatch, store)

        result = await call_tool_result(
            "starting_pitches", {"musicxml": SATB, "output_path": str(tmp_path / "outside.wav")}
        )

        assert result.is_error and _code(result) == "INVALID_PARAMETER"
        assert store.stored == []
        assert not (tmp_path / "outside.wav").exists()

    async def test_a_symlinked_file_is_refused_and_not_stored(self, rendered, monkeypatch, tmp_path, output_root):
        store = _Recording()
        use_store(monkeypatch, store)
        victim = tmp_path / "victim.wav"
        victim.write_bytes(b"precious")
        (output_root / "start.wav").symlink_to(victim)

        result = await call_tool_result("starting_pitches", {"musicxml": SATB, "output_path": "start.wav"})

        assert result.is_error and _code(result) == "INVALID_PARAMETER"
        assert store.stored == []
        assert victim.read_bytes() == b"precious"

    async def test_a_symlinked_folder_leading_out_is_refused_and_not_stored(
        self, rendered, monkeypatch, tmp_path, output_root
    ):
        store = _Recording()
        use_store(monkeypatch, store)
        outside = tmp_path / "outside"
        outside.mkdir()
        (output_root / "out").symlink_to(outside, target_is_directory=True)

        result = await call_tool_result("starting_pitches", {"musicxml": SATB, "output_path": "out/start.wav"})

        assert result.is_error and _code(result) == "INVALID_PARAMETER"
        assert store.stored == []
        assert list(outside.iterdir()) == []


class TestExistingBehavior:
    async def test_content_blocks_and_fields_are_as_before(self, rendered, output_root):
        result = await call_tool("starting_pitches", {"musicxml": SATB})

        assert [b.type for b in result] == ["text", "audio", "resource_link"]
        data = json.loads(result[0].text)
        assert set(data) == {"text", "parts", "audio_path", "duration_seconds", "audio_id", "byte_length"}
        assert data["text"] == "S: D5, A: A4, T: F#4, B: D3"
        assert Path(data["audio_path"]).parent == output_root / "audio"

    async def test_errors_keep_their_envelope(self):
        result = await call_tool_result("starting_pitches", {"musicxml": SATB, "parts": ["Viola"]})

        assert result.is_error
        assert _code(result) == "INVALID_PARAMETER"
        assert _text(result)["choices"]

    async def test_the_tool_declares_its_output_schema(self):
        tool = next(t for t in await list_tools() if t.name == "starting_pitches")

        assert tool.output_schema == STARTING_PITCHES_OUTPUT_SCHEMA

    def test_over_the_protocol_end_to_end(self, rendered):
        async def go():
            async with Client(app) as client:
                made = await client.call_tool("starting_pitches", {"musicxml": SATB})
                audio_id = made.structured_content["audio_id"]
                got = b""
                while True:
                    chunk = await client.call_tool(
                        "read_audio_chunk", {"audio_id": audio_id, "offset": len(got), "length": 5000}
                    )
                    got += base64.b64decode(chunk.structured_content["data_b64"])
                    if chunk.structured_content["eof"]:
                        return made, got

        made, got = asyncio.run(go())

        assert not made.is_error
        assert got == Path(json.loads(made.content[0].text)["audio_path"]).read_bytes()

    def test_an_error_over_the_protocol_is_an_error_result(self):
        async def go():
            async with Client(app) as client:
                return await client.call_tool("starting_pitches", {"musicxml": "not xml"})

        result = asyncio.run(go())

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_INPUT"
