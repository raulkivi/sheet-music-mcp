import asyncio
import json
import logging
import os

import mcp.server.stdio
from mcp.server import Server
from mcp.types import CallToolResult, TextContent, Tool, ToolAnnotations
from sheet_music_mcp_core.annotations import READ_ONLY, SESSION_STATE
from sheet_music_mcp_core.blocking import run_blocking
from sheet_music_mcp_core.content import error_content, processing_error_content
from sheet_music_mcp_core.errors import public_message
from sheet_music_mcp_core.health import HEALTH_OUTPUT_SCHEMA, setup_doctor_resource
from sheet_music_mcp_core.measures import MEASURES_PROPERTY
from sheet_music_mcp_core.params import aliased
from sheet_music_mcp_core.paths import PathPolicyError, open_confined_input, read_roots
from sheet_music_mcp_core.references import (
    DESCRIBE_SCORE_TOOL,
    client_roots,
    describe_score_tool,
    exactly_one,
    score_input_properties,
)
from sheet_music_mcp_core.references import load_score as read_score
from sheet_music_mcp_core.ui import (
    PackageAssetSource,
    UiRegistry,
    UiResource,
)
from sheet_music_mcp_core.wiring import make_handlers, make_resource_handlers

from . import __version__
from .health import build_health_report
from .engine import (
    AUDIO_SOURCES,
    MAX_PUSH_SAMPLE_RATE,
    MAX_TEMPO_BPM,
    MIN_PUSH_SAMPLE_RATE,
    MIN_TEMPO_BPM,
    OCTAVE_SHIFT_CHOICES,
    ProcessingError,
    analyze_recording,
    describe_session,
    get_position,
    get_session_score,
    health_check,
    list_sessions,
    load_score,
    parse_octave_shift,
    push_audio_chunk,
    start_monitoring,
    start_practice,
    stop_monitoring,
)
from .presenter import (
    ANALYSIS_OUTPUT_SCHEMA,
    POSITION_OUTPUT_SCHEMA,
    SCORE_OUTPUT_SCHEMA,
    STOP_OUTPUT_SCHEMA,
    SESSION_OUTPUT_SCHEMA,
    present_analysis,
    present_position,
    present_pushed_position,
    present_score,
    present_session,
    present_stop,
)
from .utils import (
    AUDIO_NOT_FOUND,
    AUDIO_UNREADABLE,
    check_audio_limits,
    validate_audio_path,
    validate_audio_source,
    validate_musicxml,
    validate_session_id,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# Sent to the client at initialize (docs/conventions.md, Server Instructions).
INSTRUCTIONS = (
    "Follows a singer through a score from the microphone. Flow: start_practice (score and part "
    "as an ID, name or voice such as 'Alto'; it loads the score and opens the microphone, like "
    "load_score then start_monitoring), get_current_position repeatedly, then stop_monitoring "
    "for the summary and its highlights (where the singer went flat or sharp). "
    "measures: [start, end] (printed bar numbers) practices or analyzes only those bars; "
    "octave_shift (default 'auto') grades a part sung an octave away, such as a man singing the soprano line. "
    "Always call stop_monitoring when done: it closes the microphone. Idle sessions close after "
    "PITCH_SESSION_IDLE_MINUTES (default 10); stop_monitoring still returns their summary, and "
    "list_sessions shows the open ones. analyze_recording scores a recorded 16-bit WAV instead. "
    "start_practice needs PortAudio on the server (see health_check); without it the Practice "
    "Coach page uses the browser microphone: load_score, then start_monitoring with source 'pushed'. "
    "Prefer musicxml_path over inline musicxml and pass on the score paths other tools return; "
    "describe_score lists the part IDs cheaply."
)


PRACTICE_COACH = UiResource(
    "ui://pitch/practice-coach",
    "practice-coach.html",
    "Practice Coach",
    "Follows the singer through the score with live pitch feedback, and shows a recording's accuracy.",
    # The coach captures the singer's browser microphone and pushes it (push_audio_chunk).
    permissions={"microphone": {}},
)

SETUP_DOCTOR = setup_doctor_resource("pitch")

# Reads the HTML packaged under pitch_mcp/ui/assets/; tests replace ui_registry with in-memory
# assets. Without a UI build the coach is hidden and the tools carry no _meta.ui.
DEFAULT_UI_REGISTRY = UiRegistry(
    [PRACTICE_COACH, SETUP_DOCTOR],
    PackageAssetSource("pitch_mcp"),
)
ui_registry = DEFAULT_UI_REGISTRY

OCTAVE_SHIFT_PROPERTY = {
    "octave_shift": {
        "enum": list(OCTAVE_SHIFT_CHOICES),
        "default": "auto",
        "description": (
            "Whole octaves the singer sings away from the part: 'auto' (default) detects a "
            "consistent offset (a tenor singing a soprano line an octave down) and grades relative "
            "to it; -1, 0 or 1 fixes it. The result reports the shift used as octave_shift."
        ),
    }
}


async def list_tools():
    return [
        Tool(
            name="analyze_recording",
            title="Analyze a recording",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Analyze a pre-recorded WAV file against a reference score. "
                "Returns per-note pitch accuracy, a summary histogram and highlights: the worst "
                "runs of flat or sharp notes in plain words. With measures, the recording is "
                "compared against those bars only."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "audio_path": {
                        "type": "string",
                        "description": (
                            "Path to a 16-bit PCM WAV file. It must be inside the output root "
                            "(SHEET_MUSIC_OUTPUT_ROOT), one of the client's MCP roots or a folder "
                            "in SHEET_MUSIC_INPUT_ROOTS; a relative path is read from the output root"
                        ),
                    },
                    **score_input_properties(what="the reference score"),
                    "part": {
                        "type": "string",
                        "description": "Part to compare against: a part ID, name or voice (e.g. 'P1', 'Soprano', 'S')",
                    },
                    "part_id": {
                        "type": "string",
                        "description": "(Deprecated: use `part`) Part to compare against.",
                    },
                    **MEASURES_PROPERTY,
                    **OCTAVE_SHIFT_PROPERTY,
                },
                "required": ["audio_path"],
                "anyOf": [{"required": ["part"]}, {"required": ["part_id"]}],
                **exactly_one(),
            },
            output_schema=ANALYSIS_OUTPUT_SCHEMA,
            # Not linked to the Practice Coach: the result has no session to show (APP-5).
        ),
        Tool(
            name="load_score",
            title="Load score for practice",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "Load a reference MusicXML score into a named session. "
                "Returns a session_id to use with start_monitoring. "
                "start_practice does this and start_monitoring in one call."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    **score_input_properties(what="the score to practise"),
                    "part": {
                        "type": "string",
                        "description": "Part to monitor: a part ID, name or voice (e.g. 'P1', 'Soprano', 'S')",
                    },
                    "part_id": {
                        "type": "string",
                        "description": "(Deprecated: use `part`) Part to monitor.",
                    },
                    **MEASURES_PROPERTY,
                    **OCTAVE_SHIFT_PROPERTY,
                },
                "required": [],
                "anyOf": [{"required": ["part"]}, {"required": ["part_id"]}],
                **exactly_one(),
            },
            output_schema=SESSION_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_COACH),
        ),
        Tool(
            name="start_practice",
            title="Start practice",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "Load a score and open the microphone in one call (load_score + "
                "start_monitoring). Returns the session_id with the part, measure count and "
                "duration. Poll get_current_position, then call stop_monitoring for the summary."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    **score_input_properties(what="the score to practise"),
                    "part": {
                        "type": "string",
                        "description": "Part to sing: a part ID, name or voice (e.g. 'P1', 'Soprano', 'S')",
                    },
                    "tempo_bpm": {
                        "type": "integer",
                        "minimum": MIN_TEMPO_BPM,
                        "maximum": MAX_TEMPO_BPM,
                        "description": "Override tempo in quarter notes per minute (default: score tempo)",
                    },
                    **MEASURES_PROPERTY,
                    **OCTAVE_SHIFT_PROPERTY,
                },
                "required": ["part"],
                **exactly_one(),
            },
            output_schema=SESSION_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_COACH),
        ),
        DESCRIBE_SCORE_TOOL,
        Tool(
            name="start_monitoring",
            title="Start listening (microphone)",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "Open the microphone and begin pitch detection against the loaded score. "
                "Requires a session_id from load_score. source 'pushed' is for the Practice "
                "Coach app, which sends the browser's microphone audio itself."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "session_id": {
                        "type": "string",
                        "description": "Session ID from load_score",
                    },
                    "tempo_bpm": {
                        "type": "integer",
                        "minimum": MIN_TEMPO_BPM,
                        "maximum": MAX_TEMPO_BPM,
                        "description": "Override tempo in quarter notes per minute (default: score tempo)",
                    },
                    "source": {
                        "type": "string",
                        "enum": list(AUDIO_SOURCES),
                        "default": "server_mic",
                        "description": (
                            "'server_mic' (default): this machine's microphone. 'pushed': the "
                            "Practice Coach pushes browser audio with push_audio_chunk."
                        ),
                    },
                },
                "required": ["session_id"],
            },
        ),
        Tool(
            name="push_audio_chunk",
            title="Push microphone audio",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "For the Practice Coach app only: one chunk (about 100 ms) of the browser's "
                "microphone audio for a session started with source 'pushed', as base64 16-bit "
                "little-endian mono PCM. Returns the position it leads to, like get_current_position."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "Session ID from load_score"},
                    "pcm_b64": {
                        "type": "string",
                        "contentEncoding": "base64",
                        "description": "16-bit little-endian mono PCM, base64; at most about 1 s of audio",
                    },
                    "sample_rate": {
                        "type": "integer",
                        "minimum": MIN_PUSH_SAMPLE_RATE,
                        "maximum": MAX_PUSH_SAMPLE_RATE,
                        "description": "Samples per second of pcm_b64 (16000 is usual)",
                    },
                },
                "required": ["session_id", "pcm_b64", "sample_rate"],
                "additionalProperties": False,
            },
            output_schema=POSITION_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_COACH, app_only=True),
        ),
        Tool(
            name="get_current_position",
            title="Current singing position",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Poll the current score position and pitch accuracy. "
                "Call repeatedly while monitoring. Returns measure, beat, and accuracy. "
                "Each call keeps the session from timing out."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "session_id": {
                        "type": "string",
                        "description": "Session ID from load_score",
                    },
                },
                "required": ["session_id"],
            },
            output_schema=POSITION_OUTPUT_SCHEMA,
        ),
        Tool(
            name="stop_monitoring",
            title="Stop listening",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "Stop the microphone and return a session summary. "
                "The session is cleaned up after this call. If the session already closed "
                "after being idle, returns the summary kept then, with timed_out: true."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "session_id": {
                        "type": "string",
                        "description": "Session ID from load_score",
                    },
                },
                "required": ["session_id"],
            },
            output_schema=STOP_OUTPUT_SCHEMA,
        ),
        Tool(
            name="list_sessions",
            title="Practice sessions",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "List the open practice sessions: session_id, part, state ('loaded', "
                "'monitoring' when the microphone is on, or 'failed' when the live analysis broke) "
                "and idle_seconds. Sessions close after "
                "PITCH_SESSION_IDLE_MINUTES idle (default 10, shown as idle_timeout_minutes; 0 = never)."
            ),
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
        ),
        Tool(
            name="get_score_for_session",
            title="Score of a practice session",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Practice Coach app only: the MusicXML an open session practices, so the "
                "app can draw it. Takes a session_id, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "Session ID from load_score"},
                },
                "required": ["session_id"],
                "additionalProperties": False,
            },
            output_schema=SCORE_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(PRACTICE_COACH, app_only=True),
        ),
        Tool(
            name="list_capabilities",
            title="Pitch capabilities",
            annotations=ToolAnnotations(**READ_ONLY),
            description="List supported formats, tools, and backend information for this server",
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
        ),
        Tool(
            name="health_check",
            title="Pitch health check",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Check that all runtime dependencies are available and report their status. "
                "Use this to verify the server is set up correctly. "
                "Returns status for offline analysis (librosa/pYIN) and real-time monitoring "
                "(sounddevice/portaudio). Missing portaudio is a warning, not an error — "
                "offline analysis still works without it."
            ),
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
            output_schema=HEALTH_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SETUP_DOCTOR),
        ),
    ]


async def _reference_score(arguments: dict, ctx) -> str:
    """The score from `musicxml` or `musicxml_path`, checked like inline MusicXML always was.

    Raises ProcessingError: the core's path errors, or INVALID_INPUT for text that is not MusicXML.
    """
    musicxml = await read_score(arguments, ctx)
    ok, err = validate_musicxml(musicxml)
    if not ok:
        raise ProcessingError(err, "INVALID_INPUT")
    return musicxml


async def _plain_tool(name: str, arguments: dict, ctx=None) -> list:
    if name == "describe_score":
        try:
            return await describe_score_tool(arguments, ctx)
        except ProcessingError as e:
            return processing_error_content(e)

    elif name == "list_capabilities":
        # Check aubio availability
        pitch_backend = _active_backend()
        pitch_backend_version = _backend_version(pitch_backend)

        # Check microphone availability
        mic_available = _check_microphone()

        result = {
            "server": "pitch-mcp",
            "version": __version__,
            "input_formats": ["musicxml", "mxl", "wav"],
            "input_parameters": ["musicxml", "musicxml_path", "measures", "octave_shift"],
            "output_formats": ["json"],
            "tools": [
                "analyze_recording",
                "load_score",
                "start_practice",
                "describe_score",
                "start_monitoring",
                "get_current_position",
                "stop_monitoring",
                "list_sessions",
                "get_score_for_session",
                "push_audio_chunk",
                "list_capabilities",
                "health_check",
            ],
            "pitch_backend": pitch_backend,
            "pitch_backend_version": pitch_backend_version,
            "microphone_available": mic_available,
        }
        return [TextContent(type="text", text=json.dumps(result, indent=2))]

    raise ValueError(f"Unknown tool: {name}")


def _error(content: list) -> CallToolResult:
    # isError, so clients skip output_schema validation of the absent structured content.
    return CallToolResult(content=content, is_error=True)


def _result(presented: tuple[list, dict]) -> CallToolResult:
    content, structured = presented
    return CallToolResult(content=content, structured_content=structured)


def _open_audio(audio_path: str, roots):
    """The caller's recording, opened once inside the read roots (owner decision W2-3).

    The core ``open_confined_input``: the root check and the open as one step, so a symlink
    swapped in after the check is not followed. Outside every root (or a swap) is PathPolicyError
    INVALID_PARAMETER, the same whether or not the file exists; a missing or unreadable file is
    FILE_NOT_FOUND "audio_path: file not found", the detail only in the log. The caller closes the
    file; every later check and the analysis read it, never the name.
    """
    try:
        return open_confined_input(
            audio_path, roots=read_roots(roots), param="audio_path", missing_message=AUDIO_NOT_FOUND
        )
    except PathPolicyError as e:
        if e.error_code == "FILE_NOT_FOUND":
            logger.warning("Audio file not found or not readable: %s", audio_path)
        raise


def _check_audio(audio) -> None:
    """The header check, then the size and duration limits, on the open recording.

    Raises ProcessingError with the documented code (UNSUPPORTED_FORMAT, FILE_TOO_LARGE).
    """
    ok, err = validate_audio_source(audio)
    if not ok:
        raise ProcessingError(err, "UNSUPPORTED_FORMAT")
    try:
        check_audio_limits(audio)
    except (OSError, EOFError) as e:
        logger.warning("Audio file %s could not be read: %s", audio.name, e)
        raise ProcessingError(AUDIO_UNREADABLE, "UNSUPPORTED_FORMAT") from None


async def _analyze_recording(arguments: dict, ctx) -> CallToolResult:
    audio_path = arguments.get("audio_path", "")
    if not isinstance(audio_path, str) or not audio_path.strip():
        ok, err = validate_audio_path(audio_path if isinstance(audio_path, str) else "")
        return _error(error_content(err, "UNSUPPORTED_FORMAT"))
    try:
        audio = await run_blocking(_open_audio, audio_path, await client_roots(ctx))
    except PathPolicyError as e:
        return _error(processing_error_content(e))
    try:
        return await _analyze_open_recording(audio, arguments, ctx)
    finally:
        audio.close()


async def _analyze_open_recording(audio, arguments: dict, ctx) -> CallToolResult:
    try:
        await run_blocking(_check_audio, audio)
        musicxml = await _reference_score(arguments, ctx)
        part_id = aliased(arguments, "part", "part_id")
    except ProcessingError as e:
        return _error(processing_error_content(e))
    if not part_id:
        return _error(error_content("part is required.", "INVALID_INPUT"))

    try:
        options = {**_measures(arguments), **_octave_shift(arguments)}
        result = await run_blocking(analyze_recording, audio, musicxml, part_id, **options)
        return _result(present_analysis(result))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _load_score(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await _reference_score(arguments, ctx)
        part_id = aliased(arguments, "part", "part_id")
    except ProcessingError as e:
        return _error(processing_error_content(e))
    if not part_id:
        return _error(error_content("part is required.", "INVALID_INPUT"))

    try:
        options = {**_measures(arguments), **_octave_shift(arguments)}
        result = await run_blocking(load_score, musicxml, part_id, **options)
        return _result(present_session(result, describe_session(result["session_id"])))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _start_practice(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await _reference_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    part_id = arguments.get("part")
    if not part_id:
        return _error(error_content("part is required.", "INVALID_INPUT"))

    try:
        options = {**_measures(arguments), **_octave_shift(arguments)}
        result = await run_blocking(
            start_practice, musicxml, part_id, tempo_bpm=arguments.get("tempo_bpm"), **options
        )
        return _result(present_session(result, describe_session(result["session_id"])))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _get_current_position(arguments: dict, ctx) -> CallToolResult:
    session_id = arguments.get("session_id", "")

    ok, err = validate_session_id(session_id)
    if not ok:
        return _error(error_content(err, "INVALID_INPUT"))

    try:
        return _result(present_position(get_position(session_id)))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _get_score_for_session(arguments: dict, ctx) -> CallToolResult:
    session_id = arguments.get("session_id", "")

    ok, err = validate_session_id(session_id)
    if not ok:
        return _error(error_content(err, "INVALID_INPUT"))

    try:
        return _result(present_score(get_session_score(session_id)))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


def _text_result(name: str, call) -> CallToolResult:
    """A text-only session tool: its JSON as before, or the error envelope with isError set."""
    try:
        return CallToolResult(content=[TextContent(type="text", text=json.dumps(call(), indent=2))])
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _start_monitoring(arguments: dict, ctx) -> CallToolResult:
    session_id = arguments.get("session_id", "")

    ok, err = validate_session_id(session_id)
    if not ok:
        return _error(error_content(err, "INVALID_INPUT"))

    source = arguments.get("source", "server_mic")
    # The default call is exactly the one earlier releases made.
    extra = {} if source == "server_mic" else {"source": source}
    return _text_result(
        "start_monitoring", lambda: start_monitoring(session_id, arguments.get("tempo_bpm"), **extra)
    )


async def _stop_monitoring(arguments: dict, ctx) -> CallToolResult:
    session_id = arguments.get("session_id", "")

    ok, err = validate_session_id(session_id)
    if not ok:
        return _error(error_content(err, "INVALID_INPUT"))

    try:
        return _result(present_stop(await run_blocking(stop_monitoring, session_id)))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


async def _list_sessions(arguments: dict, ctx) -> CallToolResult:
    return _text_result("list_sessions", list_sessions)


async def _health_check(arguments: dict, ctx) -> CallToolResult:
    try:
        raw = health_check()
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))

    # The text stays the raw engine dict, byte for byte; the report is added as structured.
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(raw, indent=2))],
        structured_content=ui_registry.add_pages_check(build_health_report(raw)),
    )


async def _push_audio_chunk(arguments: dict, ctx) -> CallToolResult:
    session_id = arguments.get("session_id", "")

    ok, err = validate_session_id(session_id)
    if not ok:
        return _error(error_content(err, "INVALID_INPUT"))

    try:
        position = await run_blocking(
            push_audio_chunk, session_id, arguments.get("pcm_b64", ""), arguments.get("sample_rate")
        )
        return _result(present_pushed_position(position))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))


_RESULT_TOOLS = {
    "analyze_recording": _analyze_recording,
    "load_score": _load_score,
    "start_practice": _start_practice,
    "get_current_position": _get_current_position,
    "get_score_for_session": _get_score_for_session,
    "push_audio_chunk": _push_audio_chunk,
    "start_monitoring": _start_monitoring,
    "stop_monitoring": _stop_monitoring,
    "list_sessions": _list_sessions,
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


def _measures(arguments: dict) -> dict:
    """``{"measures": ...}`` when the call names a range, else nothing: the engine call without
    one is exactly the one earlier releases made."""
    return {"measures": arguments["measures"]} if arguments.get("measures") is not None else {}


def _octave_shift(arguments: dict) -> dict:
    """``{"octave_shift": ...}`` when the call names one, else nothing (the engine default is
    auto). Raises ProcessingError (INVALID_PARAMETER) for a value outside the choices."""
    if "octave_shift" not in arguments:
        return {}
    return {"octave_shift": parse_octave_shift(arguments["octave_shift"])}


def _active_backend() -> str:
    import os
    return os.environ.get("PITCH_BACKEND", "librosa").lower()


def _backend_version(backend: str) -> str:
    try:
        if backend == "librosa":
            import librosa
            return getattr(librosa, "__version__", "unknown")
        elif backend == "crepe":
            import crepe
            return getattr(crepe, "__version__", "unknown")
    except Exception:
        pass
    return "unavailable"


def _check_microphone() -> bool:
    try:
        import sounddevice as sd
        devices = sd.query_devices()
        return any(d["max_input_channels"] > 0 for d in devices)
    except Exception:
        return False


class _CurrentUiRegistry:
    """Serves whichever registry ``ui_registry`` holds at request time, so tests can swap it."""

    def list_resources(self):
        return ui_registry.list_resources()

    def read(self, uri: str):
        return ui_registry.read(uri)


_on_list_tools, _on_call_tool = make_handlers(list_tools, call_tool_result, pass_context=True, logger=logger)
_on_list_resources, _on_read_resource = make_resource_handlers(_CurrentUiRegistry(), logger=logger)

app = Server(
    "pitch-mcp",
    instructions=INSTRUCTIONS,
    on_list_tools=_on_list_tools,
    on_call_tool=_on_call_tool,
    on_list_resources=_on_list_resources,
    on_read_resource=_on_read_resource,
)


def main():
    """Entry point for pitch-mcp."""
    # Pages are built from ui/ and packaged; a source or git install has none (UIP-9).
    ui_registry.log_missing(logger)
    logger.info("pitch-mcp starting up…")

    # Run health check at startup and log results
    status = health_check()
    if status["status"] == "ok":
        librosa_ver = status["offline_analysis"]["librosa_version"]
        logger.info(
            "pitch-mcp ready — librosa %s (offline analysis) + sounddevice (real-time monitoring)",
            librosa_ver,
        )
    elif status["status"] == "degraded":
        librosa_ver = status["offline_analysis"]["librosa_version"]
        logger.info("pitch-mcp ready — librosa %s (offline analysis only)", librosa_ver)
        logger.warning(
            "Real-time monitoring unavailable: sounddevice/portaudio not found. "
            "Install libportaudio2 to enable microphone features."
        )
    else:
        logger.error(
            "pitch-mcp startup problem: %s",
            status["summary"],
        )

    async def _run():
        async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
            await app.run(read_stream, write_stream, app.create_initialization_options())

    asyncio.run(_run())


if __name__ == "__main__":
    main()
