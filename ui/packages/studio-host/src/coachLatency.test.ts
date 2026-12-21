// Phase 4's first failing test (ui/docs/rehearsal-studio-host-design.md, section 5): the Coach's
// pushes go page -> loopback WebSocket -> host -> stdio -> a fake pitch server and back. 100 pushes
// of 100 ms keep the round trip under 50 ms at the 95th percentile, nothing of the audio is
// written under the run folder, and closing the socket stops the session in the server.

import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { STUDIO_WIRE, type LiveHostMessage } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { InvokeOutcome, ToolCall } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { stdioConnector } from "./connection.ts";
import { LocalStudioHost } from "./host.ts";
import { startStudioServer, type StudioServer } from "./http/server.ts";
import { ServerPool } from "./pool.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { fakeSpec } from "./testing.ts";

/** The budget the design sets for the host hop: below 50 ms at the 95th percentile on loopback. */
const BUDGET_MS = 50;
const PUSHES = 100;
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body></body></html>';
const SCORE =
  '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list><part id="P1"><measure number="1"/></part></score-partwise>';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Every file under `folder`, with its size. */
function files(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found.push(`${path.slice(folder.length)} ${statSync(path).size}`);
  }
  return found.sort();
}

/** 100 ms of 16 kHz mono PCM: a 440 Hz tone, so it is not all zero bytes. */
function tenthOfASecond(): string {
  const samples = Buffer.alloc(3_200);
  for (let index = 0; index < 1_600; index += 1) samples.writeInt16LE(Math.round(8_000 * Math.sin((2 * Math.PI * 440 * index) / 16_000)), index * 2);
  return samples.toString("base64");
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;
}

/** A live socket that sends one call at a time and waits for its outcome. */
async function liveClient(server: StudioServer) {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}${STUDIO_WIRE.paths.live}`, [
    STUDIO_WIRE.protocol,
    `${STUDIO_WIRE.tokenProtocolPrefix}${server.token}`,
  ]);
  const waiting = new Map<string, (outcome: InvokeOutcome) => void>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as LiveHostMessage;
    if (message.type !== "outcome") return;
    const settle = waiting.get(message.id);
    if (typeof settle === "function") settle(message.outcome);
  };
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("the live socket did not open"));
  });
  let sequence = 0;
  return {
    socket,
    invoke(call: ToolCall): Promise<InvokeOutcome> {
      sequence += 1;
      const id = `c${sequence}`;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ type: "invoke", id, call }));
      });
    },
  };
}

describe("the Coach through the host, with a fake pitch server (phase 4)", () => {
  it(`keeps ${PUSHES} pushes of 100 ms under ${BUDGET_MS} ms at the 95th percentile, writes no audio and stops the session at the close`, async () => {
    const run = mkdtempSync(join(tmpdir(), "studio-host-coach-"));
    cleanups.push(() => rmSync(run, { recursive: true, force: true }));
    const logs = new PassThrough();
    let serverLog = "";
    logs.on("data", (chunk: Buffer) => (serverLog += chunk.toString("utf8")));
    const pool = new ServerPool({
      resolve: (server) => (server === "pitch-mcp" ? fakeSpec("pitch") : undefined),
      connect: stdioConnector({ startTimeoutMs: 10_000, serverLogs: logs }),
    });
    const host = new LocalStudioHost({ pool, store: ReferenceStore.create(run) });
    cleanups.push(() => host.stop());
    const server = await startStudioServer({ host, page: PAGE });
    cleanups.push(() => server.close());

    const imported = await host.importUpload({ kind: "score", name: "Ave verum.musicxml", bytes: Buffer.from(SCORE) });
    if (!imported.ok) throw new Error(imported.error.error);
    const live = await liveClient(server);
    const opened = await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: imported.references[0]! } });
    expect(opened).toMatchObject({ ok: true, data: { session_id: "fake-session-1" } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "start_monitoring", args: { session_id: "fake-session-1", source: "pushed" } })).toMatchObject({ ok: true });

    const before = files(run);
    const pcm = tenthOfASecond();
    const roundTrips: number[] = [];
    for (let index = 0; index < PUSHES; index += 1) {
      const started = performance.now();
      const outcome = await live.invoke({ server: "pitch-mcp", tool: "push_audio_chunk", args: { session_id: "fake-session-1", pcm_b64: pcm, sample_rate: 16_000 } });
      roundTrips.push(performance.now() - started);
      expect(outcome, `push ${index}`).toMatchObject({ ok: true, data: { status: "on_pitch" } });
      // The page pushes about every 100 ms; a short pause keeps the rate under 25 a second.
      await new Promise((resolve) => setTimeout(resolve, 41));
    }
    expect(percentile(roundTrips, 0.95)).toBeLessThan(BUDGET_MS);
    expect(files(run)).toEqual(before);

    live.socket.close();
    await expect.poll(() => serverLog, { timeout: 5_000 }).toContain("stopped=fake-session-1");
  });
});
