// The running servers. Starts each configured server on first use, shares one start between
// concurrent requests, starts it again after its child ended, and stops every child on stop().

import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { LaunchError, type Connector, type ServerConnection } from "./connection.ts";
import type { LaunchSpec } from "./launchConfig.ts";
import { publicMessage } from "./publicMessage.ts";

/** `reason` can reach the page, so it never holds an absolute path (publicMessage). */
export type Acquired =
  | { availability: "reachable"; connection: ServerConnection }
  | { availability: "not_configured" | "unreachable"; reason: string };

export interface ServerPoolOptions {
  /** The launch for a server, or undefined when it is not configured. */
  resolve: (server: ServerId) => LaunchSpec | undefined;
  connect: Connector;
}

const STOPPED: Acquired = { availability: "unreachable", reason: "The Studio host is stopping." };

export class ServerPool {
  readonly #resolve: ServerPoolOptions["resolve"];
  readonly #connect: Connector;
  readonly #live = new Map<ServerId, ServerConnection>();
  readonly #starting = new Map<ServerId, Promise<Acquired>>();
  readonly #abort = new AbortController();
  #stopped = false;
  #stopping: Promise<void> | undefined;

  constructor(options: ServerPoolOptions) {
    this.#resolve = options.resolve;
    this.#connect = options.connect;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  /** The server's connection, starting it when needed. Never rejects. */
  acquire(server: ServerId): Promise<Acquired> {
    if (this.#stopped) return Promise.resolve(STOPPED);
    const live = this.#live.get(server);
    if (live !== undefined) return Promise.resolve({ availability: "reachable", connection: live });
    const pending = this.#starting.get(server);
    if (pending !== undefined) return pending;
    const started = this.#start(server).finally(() => this.#starting.delete(server));
    this.#starting.set(server, started);
    return started;
  }

  async #start(server: ServerId): Promise<Acquired> {
    const spec = this.#resolve(server);
    if (spec === undefined) return { availability: "not_configured", reason: "Not configured." };
    let connection: ServerConnection;
    try {
      connection = await this.#connect(spec, this.#abort.signal);
    } catch (error) {
      if (error instanceof LaunchError && error.reason === "not_found") {
        return { availability: "not_configured", reason: publicMessage(error.message) };
      }
      return {
        availability: "unreachable",
        reason: publicMessage(error instanceof Error ? error.message : "The server did not start."),
      };
    }
    if (this.#stopped) {
      await connection.close().catch(() => {});
      return STOPPED;
    }
    this.#live.set(server, connection);
    void connection.closed.then(() => {
      if (this.#live.get(server) === connection) this.#live.delete(server);
    });
    return { availability: "reachable", connection };
  }

  /** Stops every child, including ones still starting. Safe to call more than once. */
  stop(): Promise<void> {
    if (this.#stopping !== undefined) return this.#stopping;
    this.#stopped = true;
    // Starts in flight stop their children; one that finished meanwhile closes its connection
    // when it sees #stopped.
    this.#abort.abort();
    this.#stopping = (async () => {
      await Promise.allSettled([...this.#starting.values()]);
      const connections = [...this.#live.values()];
      this.#live.clear();
      await Promise.allSettled(connections.map((connection) => connection.close()));
    })();
    return this.#stopping;
  }
}
