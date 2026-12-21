import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { ProcessTransport, SYSTEM_GROUP_SIGNALS, type GroupSignals } from "./processTransport.ts";
import { FAKE_SERVER, waitForExit } from "./testing.ts";

/** The real group signals, with every call recorded. */
function recorded(): { signals: GroupSignals; sent: Array<[number, string]>; probed: number[] } {
  const sent: Array<[number, string]> = [];
  const probed: number[] = [];
  return {
    sent,
    probed,
    signals: {
      hasMembers(pid) {
        probed.push(pid);
        return SYSTEM_GROUP_SIGNALS.hasMembers(pid);
      },
      send(pid, signal) {
        sent.push([pid, signal]);
        SYSTEM_GROUP_SIGNALS.send(pid, signal);
      },
    },
  };
}

function transport(mode: string, signals: GroupSignals, stderr?: PassThrough): ProcessTransport {
  const created = new ProcessTransport({
    command: process.execPath,
    args: [FAKE_SERVER, mode],
    env: {},
    maxBufferSize: 1024 * 1024,
    stopGraceMs: 200,
    groupSignals: signals,
  });
  if (stderr !== undefined) created.stderr.pipe(stderr);
  return created;
}

async function childPid(stderr: PassThrough): Promise<number> {
  let text = "";
  stderr.on("data", (chunk: Buffer) => (text += chunk.toString()));
  const deadline = Date.now() + 5_000;
  for (;;) {
    const found = /child-pid=(\d+)/.exec(text);
    if (found) return Number(found[1]);
    if (Date.now() > deadline) throw new Error("the fake server printed no child pid");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe.skipIf(process.platform === "win32")("ProcessTransport: the group kill after the leader exits", () => {
  it("sends nothing to a group that has no members left, whose id the system may reuse", async () => {
    const { signals, sent, probed } = recorded();
    const child = transport("ok", signals);
    await child.start();
    const pid = child.pid!;
    await child.close();
    await waitForExit(pid);
    expect(probed).toContain(pid);
    expect(sent).toEqual([]);
  });

  it("kills what is left in the group when the leader exits and a member remains", async () => {
    const { signals, sent } = recorded();
    const stderr = new PassThrough();
    const child = transport("polite-tree", signals, stderr);
    await child.start();
    const pid = child.pid!;
    const member = await childPid(stderr);
    await child.close();
    await waitForExit(member, 2_000);
    expect(sent).toEqual([[pid, "SIGKILL"]]);
  }, 15_000);
});
