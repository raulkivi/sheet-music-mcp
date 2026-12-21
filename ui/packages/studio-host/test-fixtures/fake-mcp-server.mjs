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

function appToolResult(id, name, args) {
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
  if (clientSupportsApps && appToolResult(id, name, args)) return;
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
            ...(clientSupportsApps
              ? ["render_page_svg", "get_pdf", "read_pdf_chunk"].map((name) => ({ name, inputSchema: { type: "object" } }))
              : []),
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
