#!/usr/bin/env node
// A stand-in MCP server for studio-host tests: newline-delimited JSON-RPC over stdio, no Python.
// Usage: node fake-mcp-server.mjs <mode>
//   ok          lists health_check, and render_page_svg, get_pdf and read_pdf_chunk; health_check
//               reports "ready", render_page_svg answers a one-page SVG and get_pdf a small PDF
//               read through read_pdf_chunk. Like the real servers, it lists the app-only tools
//               only to a client that declares MCP Apps support in its initialize capabilities.
//   crash       exits with status 3 before answering anything
//   silent      never answers, stays alive until killed
//   stubborn    like ok, but ignores SIGTERM and the end of stdin (only SIGKILL stops it)
//   tool-error  health_check answers a tool error whose message holds an absolute path
//   die-on-call like ok, but exits as soon as a tool is called
//   tree        like stubborn, and starts a child process that also ignores SIGTERM, as `uv run`
//               starts the Python server; prints "child-pid=<pid>" on stderr
//   polite-tree like ok (stops at the end of stdin), but leaves a child that ignores SIGTERM
//   synth       stands in for synth-mcp: synthesize answers a short WAV read through
//               read_audio_chunk, and get_score_xml the score it was made from
//   pitch       stands in for pitch-mcp: load_score opens a session, start_monitoring takes
//               pushed audio only, push_audio_chunk answers a position at once, list_sessions and
//               stop_monitoring; prints "stopped=<session>" on stderr for each stopped session.
//               Pushed audio is never written anywhere.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "ok";
const keepAlive = setInterval(() => {}, 60_000);

if (mode === "crash") {
  process.exit(3);
}
if (mode === "stubborn" || mode === "tree") {
  process.on("SIGTERM", () => {});
}
if (mode === "tree" || mode === "polite-tree") {
  // The child shares the parent's stdio, as the Python server shares uv's.
  const child = spawn(
    process.execPath,
    ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 60_000);'],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  process.stderr.write(`child-pid=${child.pid}\n`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function structured(id, body) {
  send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body } });
}

// A tiny stand-in for a rendered PDF: the page and the e2e specs check only its first bytes.
const PDF = Buffer.from("%PDF-1.4\n% fake-mcp-server\n%%EOF\n", "latin1");
const PDF_ID = "fake-pdf-1";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200" viewBox="0 0 800 200"><text x="10" y="20">fake</text></svg>';

/** A WAV of `seconds` of a quiet 440 Hz tone, 8 kHz 16-bit mono, which a browser can decode. */
function wav(seconds) {
  const rate = 8000;
  const samples = Math.round(rate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * index) / rate)), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const WAV = wav(2);
const scores = new Map();
let audioCount = 0;

function chunk(id, artifactId, bytes, args) {
  const offset = Number(args.offset ?? 0);
  const slice = bytes.subarray(offset, offset + Number(args.length ?? bytes.length));
  structured(id, {
    artifact_id: artifactId,
    offset,
    length: slice.length,
    byte_length: bytes.length,
    eof: offset + slice.length >= bytes.length,
    data_b64: slice.toString("base64"),
  });
}

function partsOf(musicxml) {
  const parts = [];
  for (const match of String(musicxml ?? "").matchAll(/<score-part id="([^"]+)">\s*<part-name>([^<]*)<\/part-name>/g)) {
    parts.push({ id: match[1], name: match[2], included: true, gain: 1 });
  }
  return parts;
}

function synthToolResult(id, name, args) {
  if (name === "synthesize") {
    audioCount += 1;
    const audioId = `fake-audio-${audioCount}`;
    scores.set(audioId, String(args?.musicxml ?? ""));
    structured(id, {
      audio_id: audioId,
      byte_length: WAV.length,
      channels: 1,
      count_in_seconds: 0,
      duration_seconds: 2,
      parts: partsOf(args?.musicxml),
      sample_rate: 8000,
      tempo_factor: Number(args?.tempo_factor ?? 1),
    });
    return true;
  }
  if (name === "read_audio_chunk" && scores.has(args?.audio_id)) {
    chunk(id, args.audio_id, WAV, args);
    return true;
  }
  if (name === "get_score_xml" && scores.has(args?.audio_id)) {
    structured(id, { audio_id: args.audio_id, musicxml: scores.get(args.audio_id) });
    return true;
  }
  return false;
}

const sessions = new Map();
let sessionCount = 0;

function textResult(id, body) {
  send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
}

function toolError(id, error, code) {
  const body = { error, error_code: code };
  send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(body) }], isError: true } });
}

function pitchToolResult(id, name, args) {
  const session = sessions.get(args?.session_id);
  if (name === "load_score") {
    sessionCount += 1;
    const sessionId = `fake-session-${sessionCount}`;
    const part = partsOf(args?.musicxml).find((candidate) => candidate.id === args?.part) ?? { id: "P1", name: "Soprano" };
    sessions.set(sessionId, { state: "loaded", part, score: String(args?.musicxml ?? ""), pushes: 0 });
    structured(id, { session_id: sessionId, part_id: part.id, part_name: part.name, measure_count: 4, tempo_bpm: 120, duration_seconds: 8 });
    return true;
  }
  if (name === "list_sessions") {
    textResult(id, {
      idle_timeout_minutes: 10,
      sessions: [...sessions].map(([sessionId, value]) => ({ session_id: sessionId, part_id: value.part.id, part_name: value.part.name, state: value.state, idle_seconds: 0 })),
    });
    return true;
  }
  if (["start_monitoring", "push_audio_chunk", "stop_monitoring", "get_score_for_session"].includes(name) && session === undefined) {
    toolError(id, `Session '${args?.session_id}' not found. Call load_score first.`, "SESSION_NOT_FOUND");
    return true;
  }
  if (name === "get_score_for_session") {
    structured(id, { session_id: args.session_id, musicxml: session.score });
    return true;
  }
  if (name === "start_monitoring") {
    if (args.source !== "pushed") {
      toolError(id, "The fake pitch server has no microphone.", "PROCESSING_FAILED");
      return true;
    }
    session.state = "monitoring";
    textResult(id, { session_id: args.session_id, state: "monitoring", source: "pushed" });
    return true;
  }
  if (name === "push_audio_chunk") {
    session.pushes += 1;
    const beat = 1 + (session.pushes % 4);
    structured(id, {
      session_id: args.session_id,
      measure: 1 + Math.floor(session.pushes / 4) % 4,
      beat,
      expected_note: "E5",
      sung_pitch_hz: 659.3,
      accuracy_cents: 3,
      status: "on_pitch",
    });
    return true;
  }
  if (name === "stop_monitoring") {
    sessions.delete(args.session_id);
    process.stderr.write(`stopped=${args.session_id}\n`);
    textResult(id, {
      session_id: args.session_id,
      timed_out: false,
      summary: { part_name: session.part.name, notes_sung: 4, avg_accuracy_cents: 3, accuracy_histogram: { on_pitch: 4, sharp: 0, flat: 0, no_signal: 0 }, highlights: [], notes: [] },
    });
    return true;
  }
  return false;
}

function appToolResult(id, name, args) {
  if (mode === "synth") return synthToolResult(id, name, args);
  if (mode === "pitch") return pitchToolResult(id, name, args);
  if (name === "render_page_svg") {
    structured(id, { page: 1, page_count: 1, svg: SVG });
    return true;
  }
  if (name === "get_pdf") {
    structured(id, { pdf_id: PDF_ID, byte_length: PDF.length, page_count: 1, backend: "fake" });
    return true;
  }
  if (name === "read_pdf_chunk" && args?.pdf_id === PDF_ID) {
    const offset = Number(args.offset ?? 0);
    const slice = PDF.subarray(offset, offset + Number(args.length ?? PDF.length));
    structured(id, {
      artifact_id: PDF_ID,
      offset,
      length: slice.length,
      byte_length: PDF.length,
      eof: offset + slice.length >= PDF.length,
      data_b64: slice.toString("base64"),
    });
    return true;
  }
  return false;
}

function toolResult(id, name, args) {
  if (mode === "die-on-call") process.exit(4);
  if ((clientSupportsApps || mode === "pitch") && appToolResult(id, name, args)) return;
  if (name !== "health_check") {
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "unknown tool" }], isError: true } });
    return;
  }
  if (mode === "tool-error") {
    const body = { error: "Cannot read /home/someone/secret/score.musicxml", error_code: "FILE_NOT_FOUND" };
    send({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body, isError: true },
    });
    return;
  }
  const report = { status: "ready", checks: [{ name: "fake engine", status: "ok" }] };
  send({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: JSON.stringify(report) }], structuredContent: report },
  });
}

const TOOLS = {
  ok: ["render_page_svg", "get_pdf", "read_pdf_chunk"],
  synth: ["synthesize", "read_audio_chunk", "get_score_xml"],
  pitch: ["load_score", "start_monitoring", "push_audio_chunk", "list_sessions", "stop_monitoring", "get_score_for_session"],
};

const APPS_EXTENSION = "io.modelcontextprotocol/ui";
const APP_MIME_TYPE = "text/html;profile=mcp-app";
let clientSupportsApps = false;

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (mode === "silent" || line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  switch (message.method) {
    case "initialize":
      clientSupportsApps =
        message.params.capabilities?.extensions?.[APPS_EXTENSION]?.mimeTypes?.includes(APP_MIME_TYPE) === true;
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fake-mcp-server", version: "0.0.0" },
        },
      });
      return;
    case "tools/list":
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: [
            ...(clientSupportsApps ? TOOLS[mode] ?? TOOLS.ok : []).map((name) => ({ name, inputSchema: { type: "object" } })),
            { name: "health_check", inputSchema: { type: "object" } },
          ],
        },
      });
      return;
    case "tools/call":
      toolResult(message.id, message.params.name, message.params.arguments);
      return;
    case "ping":
      send({ jsonrpc: "2.0", id: message.id, result: {} });
      return;
    default:
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
lines.on("close", () => {
  if (mode === "stubborn" || mode === "tree") return;
  clearInterval(keepAlive);
  process.exit(0);
});
