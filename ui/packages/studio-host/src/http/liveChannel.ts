// The live socket's protocol: the page sends {type: "invoke", id, call} and {type: "cancel", id};
// the host answers {type: "progress", id, event} while a call runs and {type: "outcome", id,
// outcome} when it settles. A malformed message closes the socket; closing it cancels every call
// still running. Phase 4 adds the Coach's audio pushes here.

import type { LiveHostMessage } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import { studioError, type StudioHost, type ToolCall } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { CLOSE, type WebSocketPeer } from "./webSocket.ts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface LiveChannelLimits {
  /** Calls one socket may have running at once; more settle as busy. */
  maxPending: number;
}

export function serveLiveChannel(peer: WebSocketPeer, host: StudioHost, limits: LiveChannelLimits): void {
  const running = new Map<string, AbortController>();
  const send = (message: LiveHostMessage) => peer.send(JSON.stringify(message));

  peer.onClose(() => {
    for (const controller of running.values()) controller.abort();
    running.clear();
  });

  peer.onMessage((text) => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return peer.close(CLOSE.policy, "Malformed message");
    }
    if (!isRecord(message) || typeof message.id !== "string" || !ID.test(message.id)) {
      return peer.close(CLOSE.policy, "Malformed message");
    }
    const id = message.id;
    if (message.type === "cancel") {
      running.get(id)?.abort();
      return;
    }
    if (message.type !== "invoke" || !isRecord(message.call) || running.has(id)) {
      return peer.close(CLOSE.policy, "Malformed message");
    }
    if (running.size >= limits.maxPending) {
      send({
        type: "outcome",
        id,
        outcome: { ok: false, state: "failed", error: studioError("SERVER_UNAVAILABLE", "The Studio host is busy. Try again in a moment.") },
      });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    host
      .invoke(message.call as unknown as ToolCall, {
        signal: controller.signal,
        onProgress: (event) => {
          if (running.get(id) === controller) send({ type: "progress", id, event });
        },
      })
      .catch(() => ({
        ok: false as const,
        state: "failed" as const,
        error: studioError("UNKNOWN_ERROR", "The Studio host could not complete the request."),
      }))
      .then((outcome) => {
        if (running.get(id) !== controller) return;
        running.delete(id);
        send({ type: "outcome", id, outcome });
      });
  });
}
