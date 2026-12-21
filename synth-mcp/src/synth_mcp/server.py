import asyncio
import json
import logging
import os
from pathlib import Path

import mcp.server.stdio
from mcp.server import Server
from mcp.types import CallToolResult, TextContent, Tool, ToolAnnotations
from sheet_music_mcp_core.annotations import READ_ONLY, WRITES_FILE
from sheet_music_mcp_core.artifacts import MAX_CHUNK_BYTES, ArtifactError, FileArtifactStore, chunk_payload
from sheet_music_mcp_core.blocking import run_blocking
from sheet_music_mcp_core.content import audio_block, error_content, file_link, processing_error_content
from sheet_music_mcp_core.errors import public_message
from sheet_music_mcp_core.health import HEALTH_OUTPUT_SCHEMA, setup_doctor_resource
from sheet_music_mcp_core.measures import MEASURES_PROPERTY, select_measures
from sheet_music_mcp_core.output_commit import OutputCommitter
from sheet_music_mcp_core.params import aliased
from sheet_music_mcp_core.references import (
    DESCRIBE_SCORE_TOOL,
    describe_score_tool,
    exactly_one,
    load_score,
    score_input_properties,
)
from sheet_music_mcp_core.ui import (
    PackageAssetSource,
    UiRegistry,
    UiResource,
)
from sheet_music_mcp_core.wiring import make_handlers, make_resource_handlers

from . import __version__
from .clip import clip_midi, clip_seconds, pitches_text, render_clip, starting_pitches
from . import health
from .health import build_health_report, fluidsynth_version, health_text, probe
from .engine import (
    ProcessingError,
    check_length,
    count_in_seconds,
    describe_mix,
    extract_midi,
    parse_parts,
    resolve_part_ids,
    synthesize_midi,
    wav_format,
)
from .presenter import (
    CHUNK_OUTPUT_SCHEMA,
    PARTS_OUTPUT_SCHEMA,
    SCORE_OUTPUT_SCHEMA,
    STARTING_PITCHES_OUTPUT_SCHEMA,
    SYNTH_OUTPUT_SCHEMA,
    present_chunk,
    present_parts,
    present_score,
    present_starting_pitches,
    present_track,
)
from .practice import MAX_COUNT_IN_BARS, MAX_GAIN, MAX_REPEAT, PRESETS, TIMBRES
from .scorebook import ScoreBook
from .utils import confine_output_path, generate_output_path, validate_tempo_factor

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# Sent to the client at initialize (docs/conventions.md, Server Instructions).
INSTRUCTIONS = (
    "Renders chosen voice parts of a MusicXML score to a WAV practice track. "
    "Call synthesize with parts as IDs, names or voices (e.g. 'P1', 'Alto', 'S'; default: all "
    "parts) and tempo_factor (0.75 = 75% speed); get_parts lists the parts. Needs an SF2 "
    "soundfont in SYNTH_SOUNDFONT_PATH; run health_check if synthesis fails. "
    "Prefer musicxml_path (a .musicxml, .xml or .mxl file, such as a path another tool returned) "
    "over inline musicxml text, and use describe_score to learn part IDs cheaply. "
    "For practice tracks, synthesize also takes measures [start, end] (printed bar numbers), "
    "repeat, count_in_bars, metronome, timbre and preset ('learning' / 'karaoke' with "
    "focus_part) or part_gains; starting_pitches gives each part's first note as text and audio."
)

PRACTICE_PLAYER = UiResource(
    "ui://synth/practice-player",
    "practice-player.html",
    "Practice Player",
    "Plays a rendered practice track with a mixer for each voice part, over the score.",
)

# The standard Setup Doctor app every server ships (docs/conventions.md, Health Reports):
# health_check links to it so the report's fixes are one copy away.
SETUP_DOCTOR = setup_doctor_resource("synth")

# Reads the HTML packaged under synth_mcp/ui/assets/; tests replace ui_registry with in-memory
# assets. Without a UI build the apps are hidden and the tools carry no _meta.ui link.
DEFAULT_UI_REGISTRY = UiRegistry(
    [PRACTICE_PLAYER, SETUP_DOCTOR],
    PackageAssetSource("synth_mcp"),
)
ui_registry = DEFAULT_UI_REGISTRY

# One store per process: the WAVs synthesize wrote, read back in chunks by the app (the iframe
# cannot open audio_path). The score book keeps each track's MusicXML in step with it.
artifact_store = FileArtifactStore()
score_book = ScoreBook(lambda: artifact_store)

# synthesize's practice options, passed to extract_midi only when the caller gave them.
PRACTICE_PARAMETERS = (
    "measures", "repeat", "count_in_bars", "metronome", "timbre", "part_gains", "preset", "focus_part",
)


def _practice_properties() -> dict:
    """Schema properties for synthesize's practice options (docs/conventions.md, Practice Audio)."""
    return {
        **MEASURES_PROPERTY,
        "repeat": {
            "type": "integer",
            "minimum": 1,
            "maximum": MAX_REPEAT,
            "description": "Play the (selected) music this many times. Default: 1.",
        },
        "count_in_bars": {
            "type": "integer",
            "minimum": 0,
            "maximum": MAX_COUNT_IN_BARS,
            "description": (
                "Bars of wood-block clicks before the music, in its first time signature and "
                "tempo. Default: 0."
            ),
        },
        "metronome": {
            "type": "boolean",
            "description": "Click on every beat of the music too. Default: false.",
        },
        "timbre": {
            "type": "string",
            "enum": list(TIMBRES),
            "description": (
                "Sound for every part: 'score' keeps the score's instruments (default); "
                "'piano', 'choir' or 'organ' replace them."
            ),
        },
        "part_gains": {
            "type": "object",
            "additionalProperties": {"type": "number", "minimum": 0.0, "maximum": MAX_GAIN},
            "description": (
                "Per-part volume: part ID, name or voice → gain 0.0 (silent) to 2.0, 1.0 = "
                "normal. Parts not listed get 1.0, or the preset's gain. Example: {\"Alto\": 1.5}."
            ),
        },
        "preset": {
            "type": "string",
            "enum": list(PRESETS),
            "description": (
                "Base gains: 'learning' = focus_part loud (1.5), others soft (0.5); "
                "'karaoke' = focus_part muted, others normal; 'equal' = all 1.0. "
                "part_gains entries override it."
            ),
        },
        "focus_part": {
            "type": "string",
            "description": (
                "The part (ID, name or voice) a 'learning' or 'karaoke' preset is for; "
                "required by those presets."
            ),
        },
    }



def _score_input() -> dict:
    """Schema properties for the musicxml / musicxml_path pair (Score References)."""
    properties = score_input_properties("musicxml", "musicxml_path", what="the score")
    properties["musicxml"]["description"] = (
        "MusicXML document as a string. Give this or 'musicxml_path', not both."
    )
    return properties


async def list_tools():
    return [
        Tool(
            name="get_parts",
            title="List voice parts",
            annotations=ToolAnnotations(**READ_ONLY),
            description="List all voice parts available in a MusicXML score",
            input_schema={
                "type": "object",
                "properties": _score_input(),
                **exactly_one("musicxml", "musicxml_path"),
            },
            output_schema=PARTS_OUTPUT_SCHEMA,
        ),
        Tool(
            name="synthesize",
            title="Play voice parts",
            annotations=ToolAnnotations(**WRITES_FILE),
            description=(
                "Synthesize audio from a MusicXML score. "
                "Optionally select specific voice parts and adjust the tempo."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    **_score_input(),
                    "parts": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": (
                            "Parts to include, each a part ID, name or voice "
                            "(e.g. 'P1', 'Soprano', 'S'). Default: all parts."
                        ),
                    },
                    "part_ids": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": "(Deprecated: use `parts`) Parts to include.",
                    },
                    "tempo_factor": {
                        "type": "number",
                        "description": (
                            "Tempo multiplier: 1.0 = score tempo, 0.75 = 75% speed. "
                            "Valid range: 0.25–4.0. Default: 1.0"
                        ),
                    },
                    "output_path": {
                        "type": "string",
                        "description": (
                            "Path of the .wav file to write, inside the output folder "
                            "(auto-generated if omitted)"
                        ),
                    },
                    **_practice_properties(),
                },
                **exactly_one("musicxml", "musicxml_path"),
            },
            output_schema=SYNTH_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_PLAYER),
        ),
        Tool(
            name="starting_pitches",
            title="Play starting pitches",
            annotations=ToolAnnotations(**WRITES_FILE),
            description=(
                "Give each part's first note, as text ('S: D5, A: A4, T: F#4, B: D3') and as a "
                "short piano clip: each note for 1 s, then the chord for 2 s. The clip is inline "
                "audio when small, else a file link, and its audio_id reads it with "
                "read_audio_chunk; without a soundfont the text comes alone."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    **_score_input(),
                    "parts": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": (
                            "Parts to include, each a part ID, name or voice "
                            "(e.g. 'P1', 'Soprano', 'S'). Default: all parts."
                        ),
                    },
                    "part_ids": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": "(Deprecated: use `parts`) Parts to include.",
                    },
                    "output_path": {
                        "type": "string",
                        "description": (
                            "Path to write the WAV clip (default: audio/starting-pitches-"
                            "<timestamp>.wav in the output folder)"
                        ),
                    },
                },
                **exactly_one("musicxml", "musicxml_path"),
            },
            output_schema=STARTING_PITCHES_OUTPUT_SCHEMA,
        ),
        Tool(
            name="list_capabilities",
            title="Synth capabilities",
            annotations=ToolAnnotations(**READ_ONLY),
            description="List supported formats and available tools for this synthesis server",
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
        ),
        Tool(
            name="health_check",
            title="Synth health check",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Check whether all runtime dependencies are available and correctly configured. "
                "Returns a human-readable status summary. Call this first to verify the server "
                "is ready before attempting synthesis."
            ),
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
            output_schema=HEALTH_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SETUP_DOCTOR),
        ),
        DESCRIBE_SCORE_TOOL,
        Tool(
            name="read_audio_chunk",
            title="Read audio chunk",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Practice Player app only: a base64 slice of a synthesized WAV, by the "
                "audio_id synthesize or starting_pitches returned. Takes an id, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "audio_id": {"type": "string", "description": "audio_id from synthesize or starting_pitches"},
                    "offset": {"type": "integer", "minimum": 0, "description": "First byte to read"},
                    "length": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_CHUNK_BYTES,
                        "description": "Bytes to read (at most 1 MiB)",
                    },
                },
                "required": ["audio_id", "offset", "length"],
                "additionalProperties": False,
            },
            output_schema=CHUNK_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_PLAYER, app_only=True),
        ),
        Tool(
            name="get_score_xml",
            title="Score of a synthesized track",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Practice Player app only: the MusicXML a synthesized track was made "
                "from, so the app can draw it. Takes an audio_id, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "audio_id": {"type": "string", "description": "audio_id from synthesize"},
                },
                "required": ["audio_id"],
                "additionalProperties": False,
            },
            output_schema=SCORE_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_PLAYER, app_only=True),
        ),
    ]


def _error(content: list) -> CallToolResult:
    # isError, so clients skip output_schema validation of the absent structured content.
    return CallToolResult(content=content, is_error=True)


def _result(presented: tuple[list, dict]) -> CallToolResult:
    content, structured = presented
    return CallToolResult(content=content, structured_content=structured)


async def _get_parts(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await load_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))

    try:
        return _result(present_parts({"parts": parse_parts(musicxml)}))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


_COMMITTER = OutputCommitter()


def _midi_for(musicxml: str, part_ids, tempo_factor, practice: dict) -> bytes:
    """MIDI bytes for the request, or INVALID_PARAMETER when the track would be too long."""
    midi_bytes = extract_midi(musicxml, part_ids, tempo_factor, **practice)
    check_length(midi_bytes)
    return midi_bytes


def _render_to_new_file(midi_bytes: bytes, target: str) -> float:
    """Render into a temporary file beside ``target``, then publish it there with the core's
    ``OutputCommitter``, which never replaces a file nor follows a symlink at ``target``.

    A file or symlink that appeared at ``target`` since ``confine_output_path`` checked it (another
    call with the same ``output_path``) makes this call fail with INVALID_PARAMETER instead of
    overwriting it. Each WAV is a new file, so an artifact id stored for an earlier WAV never reads
    new bytes (FileArtifactStore compares inodes).
    """
    return _COMMITTER.commit(target, lambda temporary: synthesize_midi(midi_bytes, str(temporary)))


async def _synthesize(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await load_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    tempo_factor = arguments.get("tempo_factor", 1.0)
    output_path = arguments.get("output_path")

    ok, err = validate_tempo_factor(tempo_factor)
    if not ok:
        return _error(error_content(err, "INVALID_PARAMETER"))

    try:
        requested = aliased(arguments, "parts", "part_ids")  # None → all parts
    except ProcessingError as e:
        return _error(processing_error_content(e))
    if requested is not None and not isinstance(requested, list):
        return _error(error_content("parts must be a list of strings", "INVALID_PARAMETER"))

    part_ids = None
    if requested is not None:
        try:
            part_ids = await run_blocking(resolve_part_ids, musicxml, requested)
        except ProcessingError as e:
            return _error(processing_error_content(e))

    try:
        resolved_output = generate_output_path(output_path)
    except ValueError as e:
        return _error(error_content(str(e), "INVALID_PARAMETER"))

    # Only the options the caller gave: every default reproduces the plain track.
    practice = {key: arguments[key] for key in PRACTICE_PARAMETERS if key in arguments}

    try:
        midi_bytes = await run_blocking(_midi_for, musicxml, part_ids, tempo_factor, practice)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "MIDI extraction failed", logger=logger), "PROCESSING_FAILED"))

    try:
        duration = await run_blocking(_render_to_new_file, midi_bytes, resolved_output)
        # Read from the MIDI, so the Practice Player places the music exactly (SYN-9: a pickup
        # shortens the count-in).
        lead = count_in_seconds(midi_bytes) if practice.get("count_in_bars") else 0.0
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Synthesis failed", logger=logger), "PROCESSING_FAILED"))

    # Resolve the list of included part IDs for the response
    if part_ids is not None:
        parts_included = part_ids
    else:
        try:
            parts_included = [p["id"] for p in parse_parts(musicxml)]
        except Exception:
            parts_included = []

    content = [
        TextContent(
            type="text",
            text=json.dumps(
                {
                    "audio_path": resolved_output,
                    "format": "wav",
                    "duration_seconds": round(duration, 2),
                    "parts_included": parts_included,
                    "tempo_factor": tempo_factor,
                    **practice,
                },
                indent=2,
            ),
        ),
        # docs/conventions.md, Result Content: link the written file after the JSON.
        *([file_link(resolved_output, "audio/wav")] if os.path.isfile(resolved_output) else []),
    ]

    # The WAV is complete and is not written again, so it can be stored for the app to read.
    try:
        audio_id = artifact_store.put(Path(resolved_output), "audio/wav")
        mix = describe_mix(
            musicxml,
            part_ids,
            part_gains=practice.get("part_gains"),
            preset=practice.get("preset"),
            focus_part=practice.get("focus_part"),
        )
        # The cut score, like the audio: the app draws the bars that are played.
        score_book.remember(audio_id, select_measures(musicxml, practice.get("measures")))
        byte_length = artifact_store.info(audio_id).byte_length
        wav = wav_format(resolved_output)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))

    return _result(
        present_track(
            content,
            audio_id=audio_id,
            duration=duration,
            wav_format=wav,
            byte_length=byte_length,
            parts=mix,
            tempo_factor=tempo_factor,
            count_in_seconds=lead,
        )
    )


async def _read_audio_chunk(arguments: dict, ctx) -> CallToolResult:
    try:
        chunk = chunk_payload(
            artifact_store, arguments.get("audio_id"), arguments.get("offset"), arguments.get("length")
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))
    return _result(present_chunk(chunk))


async def _get_score_xml(arguments: dict, ctx) -> CallToolResult:
    audio_id = arguments.get("audio_id")
    try:
        return _result(present_score({"audio_id": audio_id, "musicxml": score_book.get(audio_id)}))
    except ProcessingError as e:
        return _error(processing_error_content(e))


async def _health_check(arguments: dict, ctx) -> CallToolResult:
    # The text stays what it always was; the same probes also feed the standard report.
    p = probe()
    return CallToolResult(
        content=[TextContent(type="text", text=health_text(p))],
        structured_content=ui_registry.add_pages_check(build_health_report(p)),
    )


async def _starting_pitches(arguments: dict, ctx) -> CallToolResult:
    """Each part's first note as text, plus a WAV clip when FluidSynth and a soundfont work.

    No audio is not an error (decision W3-6): the result then has "audio_path": null and
    "audio_unavailable" with the reason. A clip is also registered in the artifact store, so an app
    or host that passes no paths reads it by "audio_id" with read_audio_chunk.
    """
    try:
        musicxml = await load_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))

    try:
        requested = aliased(arguments, "parts", "part_ids")  # None → all parts
    except ProcessingError as e:
        return _error(processing_error_content(e))
    if requested is not None and not isinstance(requested, list):
        return _error(error_content("parts must be a list of strings", "INVALID_PARAMETER"))

    output_path = arguments.get("output_path")
    if output_path:
        try:
            output_path = confine_output_path(output_path, (".wav",))
        except ValueError as e:
            return _error(error_content(str(e), "INVALID_PARAMETER"))

    try:
        entries = starting_pitches(musicxml, requested)
    except ProcessingError as e:
        return _error(processing_error_content(e))

    payload = {
        "text": pitches_text(entries),
        "parts": [{key: e[key] for key in ("id", "name", "label", "pitch")} for e in entries],
        "audio_path": None,
        "duration_seconds": None,
        "audio_id": None,
        "byte_length": None,
    }
    numbers = [e["midi"] for e in entries if e["midi"] is not None]
    if not numbers:
        payload["audio_unavailable"] = "The selected parts have no notes."
        return _result(present_starting_pitches(_json_content(payload), payload))

    try:
        audio_path, duration = await run_blocking(
            render_clip, clip_midi(numbers), output_path or None, seconds=clip_seconds(len(numbers))
        )
    except ProcessingError as e:
        payload["audio_unavailable"] = str(e)
        return _result(present_starting_pitches(_json_content(payload), payload))

    payload["audio_path"] = audio_path
    payload["duration_seconds"] = round(duration, 2)
    payload["audio_id"], payload["byte_length"] = _store_clip(audio_path)
    audio = audio_block(audio_path)
    content = [
        *_json_content(payload),
        *([audio] if audio is not None else []),
        file_link(audio_path, "audio/wav"),
    ]
    return _result(present_starting_pitches(content, payload))


def _store_clip(audio_path: str) -> tuple[str | None, int | None]:
    """``(audio_id, byte_length)`` of the finished clip, or ``(None, None)`` if it cannot be stored.

    The clip is complete and never written again, so it can be read back by id like a synthesize
    track. A store failure (the store's ``ArtifactError`` or an ``OSError``) leaves the path, the
    inline audio and the link as they were; any other exception is a bug and propagates.
    """
    try:
        audio_id = artifact_store.put(Path(audio_path), "audio/wav")
        return audio_id, artifact_store.info(audio_id).byte_length
    except (ArtifactError, OSError) as e:
        logger.warning("Starting-pitches clip not offered by id: %s", e)
        return None, None


def _json_content(payload: dict) -> list:
    return [TextContent(type="text", text=json.dumps(payload, indent=2))]


_RESULT_TOOLS = {
    "get_parts": _get_parts,
    "synthesize": _synthesize,
    "starting_pitches": _starting_pitches,
    "read_audio_chunk": _read_audio_chunk,
    "get_score_xml": _get_score_xml,
    "health_check": _health_check,
}


async def call_tool(name: str, arguments: dict, ctx=None) -> list:
    """The tool's content blocks: what every client sees, structured content aside."""
    return (await call_tool_result(name, arguments, ctx)).content


async def call_tool_result(name: str, arguments: dict, ctx=None) -> CallToolResult:
    """The full result the server sends, ``structuredContent`` included."""
    if name in _RESULT_TOOLS:
        return await _RESULT_TOOLS[name](arguments, ctx)
    return CallToolResult(content=await _plain_tool(name, arguments, ctx))


async def _plain_tool(name: str, arguments: dict, ctx):
    if name == "list_capabilities":
        soundfont_path = os.environ.get("SYNTH_SOUNDFONT_PATH", "")
        soundfont_loaded = bool(soundfont_path) and os.path.exists(soundfont_path)

        # The version comes from the loaded library, never a subprocess (SYN-12).
        try:
            backend_version = fluidsynth_version(health.load_fluidsynth())
            fluidsynth_available = True
        except (ImportError, OSError):
            backend_version = "unknown"
            fluidsynth_available = False

        result = {
            "server": "synth-mcp",
            "version": __version__,
            "input_formats": ["musicxml", "mxl"],
            "input_parameters": ["musicxml", "musicxml_path", *PRACTICE_PARAMETERS],
            "output_formats": ["wav"],
            "tools": [
                "get_parts", "synthesize", "starting_pitches", "describe_score", "list_capabilities",
                "health_check",
            ],
            "backend": "fluidsynth",
            "backend_version": backend_version,
            "soundfont_loaded": soundfont_loaded,
            "soundfont_path": soundfont_path if soundfont_loaded else None,
            "fluidsynth_available": fluidsynth_available,
        }
        return [TextContent(type="text", text=json.dumps(result, indent=2))]

    elif name == "describe_score":
        try:
            return await describe_score_tool(arguments, ctx)
        except ProcessingError as e:
            return processing_error_content(e)

    raise ValueError(f"Unknown tool: {name}")


# pass_context: load_score asks the client for its MCP roots (the allowed read folders).
class _CurrentUiRegistry:
    """Serves whichever registry ``ui_registry`` holds at request time, so tests can swap it."""

    def list_resources(self):
        return ui_registry.list_resources()

    def read(self, uri: str):
        return ui_registry.read(uri)


_on_list_tools, _on_call_tool = make_handlers(list_tools, call_tool_result, pass_context=True, logger=logger)
_on_list_resources, _on_read_resource = make_resource_handlers(_CurrentUiRegistry(), logger=logger)

app = Server(
    "synth-mcp",
    instructions=INSTRUCTIONS,
    on_list_tools=_on_list_tools,
    on_call_tool=_on_call_tool,
    on_list_resources=_on_list_resources,
    on_read_resource=_on_read_resource,
)


def main():
    """Entry point for synth-mcp."""
    # Pages are built from ui/ and packaged; a source or git install has none (UIP-9).
    ui_registry.log_missing(logger)
    soundfont_path = os.environ.get("SYNTH_SOUNDFONT_PATH", "")
    if not soundfont_path:
        logger.warning(
            "SYNTH_SOUNDFONT_PATH is not set — synthesis will fail.\n"
            "  Fix: download TimGM6mb.sf2 from https://sourceforge.net/projects/timidity/files/\n"
            "  Then add to your LLM client config under mcpServers > synth > env:\n"
            '    "SYNTH_SOUNDFONT_PATH": "/path/to/TimGM6mb.sf2"\n'
            "  Run the health_check tool after restarting to confirm everything is ready."
        )
    elif not os.path.exists(soundfont_path):
        logger.warning(
            "Soundfont not found at %r — synthesis will fail.\n"
            "  Fix: verify the file exists at that path, or update SYNTH_SOUNDFONT_PATH.",
            soundfont_path,
        )
    else:
        logger.info("Soundfont: %s", soundfont_path)

    try:
        import fluidsynth  # noqa: F401
        logger.info("FluidSynth library available")
    except (ImportError, OSError) as e:
        logger.warning("FluidSynth library not available: %s", e)

    logger.info(
        "synth-mcp started — tools: get_parts, synthesize, starting_pitches, describe_score, "
        "list_capabilities, health_check"
    )

    async def _run():
        async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
            await app.run(read_stream, write_stream, app.create_initialization_options())

    asyncio.run(_run())


if __name__ == "__main__":
    main()
