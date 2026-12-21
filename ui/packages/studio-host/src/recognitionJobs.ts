// Recognition jobs in the host (phase 5). omr-mcp keeps long recognition jobs (start_recognition,
// get_recognition_job, cancel_recognition, get_recognized_score, get_source_preview); the page
// starts one, polls it and takes its score.
//
// - A job belongs to the live socket that started it (RecognitionScope). The page sees only the
//   host's own job id (`job-` and 32 hex digits); the server's id never reaches it, and another
//   socket cannot name the job. Recognition tools run on a live socket only.
// - One job runs per socket at a time, and at most MAX_LIVE_RECOGNITIONS across all sockets
//   (RecognitionCap): a job holds its place from the start until omr-mcp reports it finished or
//   confirms its cancel, or the socket closes.
// - A job the page cancels, one that runs longer than RECOGNITION_LIMITS.maxJobMs and every job of
//   a socket that closes is canceled on omr-mcp (cancel_recognition). Once the host ended a job its
//   results are discarded: a status, score or preview that arrives later never reaches the page.

import { randomBytes } from "node:crypto";
import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { leaksLocalPath, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";

/**
 * The most recognitions running at once for this host. oemer runs one page at a time anyway; a
 * second place lets a re-run start while the canceled job is still winding down.
 */
export const MAX_LIVE_RECOGNITIONS = 2;

export const RECOGNITION_LIMITS = Object.freeze({
  /** The longest a job may run before the host cancels it: a long handout on a slow computer. */
  maxJobMs: 60 * 60 * 1000,
  /** The largest source preview the host copies (omr-mcp's previews are at most 1600 px JPEGs). */
  maxPreviewBytes: 4 * 1024 * 1024,
});

/** omr-mcp's tools that name a job, and so need the socket's RecognitionScope. */
const JOB_TOOLS: ReadonlySet<string> = new Set(["get_recognition_job", "cancel_recognition", "get_recognized_score", "get_source_preview"]);
export const STARTING_TOOL = "start_recognition";

/** True for the omr-mcp tools that need a live socket's RecognitionScope. */
export function needsRecognitionScope(tool: string): boolean {
  return tool === STARTING_TOOL || JOB_TOOLS.has(tool);
}

/** True for the tools that name a job by its job_id. */
export function namesJob(tool: string): boolean {
  return JOB_TOOLS.has(tool);
}

export const TERMINAL_STATES: ReadonlySet<string> = new Set(["succeeded", "partial", "failed", "canceled"]);

/** Host-wide places for running recognitions, shared by every socket's RecognitionScope. */
export class RecognitionCap {
  readonly #max: number;
  #inUse = 0;

  constructor(max: number = MAX_LIVE_RECOGNITIONS) {
    this.#max = max;
  }

  get inUse(): number {
    return this.#inUse;
  }

  take(): boolean {
    if (this.#inUse >= this.#max) return false;
    this.#inUse += 1;
    return true;
  }

  give(): void {
    if (this.#inUse > 0) this.#inUse -= 1;
  }
}

export type JobState = "active" | "finished" | "ended";

/** One job as the host knows it. */
export interface RecognitionJob {
  /** The id the page holds. */
  readonly id: string;
  /** omr-mcp's own id; never shown to the page. */
  readonly serverId: string;
  /** The pages it recognizes, in order. */
  readonly sources: readonly StudioReference[];
  /** active: queued or running; finished: omr-mcp reported its end; ended: the host ended it. */
  readonly state: JobState;
  /** Why the host ended it. */
  readonly endedBy?: "canceled" | "timed_out" | "closed";
}

interface Entry {
  id: string;
  serverId: string;
  sources: readonly StudioReference[];
  state: JobState;
  endedBy?: "canceled" | "timed_out" | "closed";
  holdsPlace: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export type StartAdmission = { ok: true; release: () => void } | { ok: false; error: StudioError };

export interface RecognitionScopeOptions {
  cap?: RecognitionCap;
  maxJobMs?: number;
  /** Called when a job runs out of time; the host cancels it on omr-mcp. */
  onTimeout?: (job: RecognitionJob) => void;
  newId?: () => string;
}

const ONE_AT_A_TIME = "A recognition is already running on this page. Cancel it before starting another.";
const TOO_MANY = `The Studio host runs at most ${MAX_LIVE_RECOGNITIONS} recognitions at once.`;
const TOO_MANY_HINT = "Wait for a running recognition to finish, or cancel it, and try again.";

function newJobId(): string {
  return `job-${randomBytes(16).toString("hex")}`;
}

function snapshot(entry: Entry): RecognitionJob {
  return {
    id: entry.id,
    serverId: entry.serverId,
    sources: entry.sources,
    state: entry.state,
    ...(entry.endedBy === undefined ? {} : { endedBy: entry.endedBy }),
  };
}

/** One live socket's recognition jobs. */
export class RecognitionScope {
  readonly #cap: RecognitionCap;
  readonly #maxJobMs: number;
  readonly #onTimeout: (job: RecognitionJob) => void;
  readonly #newId: () => string;
  readonly #jobs = new Map<string, Entry>();
  #starting: { done: boolean } | undefined;
  #closed = false;

  constructor(options: RecognitionScopeOptions = {}) {
    this.#cap = options.cap ?? new RecognitionCap(1);
    this.#maxJobMs = options.maxJobMs ?? RECOGNITION_LIMITS.maxJobMs;
    this.#onTimeout = options.onTimeout ?? (() => {});
    this.#newId = options.newId ?? newJobId;
  }

  /** Whether a job may start now; takes a host-wide place. Release it if the start fails. */
  reserve(): StartAdmission {
    if (this.#closed) return { ok: false, error: studioError("CANCELED", "The page has closed.") };
    if (this.#starting !== undefined || [...this.#jobs.values()].some((entry) => entry.state === "active")) {
      return { ok: false, error: studioError("SERVER_UNAVAILABLE", ONE_AT_A_TIME) };
    }
    if (!this.#cap.take()) return { ok: false, error: studioError("SERVER_UNAVAILABLE", TOO_MANY, TOO_MANY_HINT) };
    const reservation = { done: false };
    this.#starting = reservation;
    return {
      ok: true,
      release: () => {
        if (reservation.done) return;
        reservation.done = true;
        if (this.#starting === reservation) this.#starting = undefined;
        this.#cap.give();
      },
    };
  }

  /**
   * Records a job omr-mcp started, which takes over the reserved place. Undefined when the socket
   * closed meanwhile: the place is given back, and the host must cancel the job at once.
   */
  started(serverId: string, sources: readonly StudioReference[]): RecognitionJob | undefined {
    const reservation = this.#starting;
    this.#starting = undefined;
    if (reservation !== undefined) reservation.done = true;
    if (this.#closed) {
      if (reservation !== undefined) this.#cap.give();
      return undefined;
    }
    const entry: Entry = { id: this.#newId(), serverId, sources: [...sources], state: "active", holdsPlace: reservation !== undefined };
    entry.timer = setTimeout(() => {
      if (entry.state !== "active") return;
      this.#end(entry, "timed_out");
      this.#onTimeout(snapshot(entry));
    }, this.#maxJobMs);
    entry.timer.unref?.();
    this.#jobs.set(entry.id, entry);
    return snapshot(entry);
  }

  /** The job with this page id, when this socket started it. */
  job(id: unknown): RecognitionJob | undefined {
    if (typeof id !== "string") return undefined;
    const entry = this.#jobs.get(id);
    return entry === undefined ? undefined : snapshot(entry);
  }

  /** omr-mcp reported the job's end (succeeded, partial, failed or canceled): its place is free. */
  finished(id: string): void {
    const entry = this.#jobs.get(id);
    if (entry === undefined || entry.state !== "active") return;
    entry.state = "finished";
    this.#free(entry);
  }

  /** The page canceled the job: from now on its results are discarded. Cancel it on omr-mcp. */
  cancel(id: string): RecognitionJob | undefined {
    const entry = this.#jobs.get(id);
    if (entry === undefined) return undefined;
    if (entry.state === "active") this.#end(entry, "canceled");
    return snapshot(entry);
  }

  /** omr-mcp confirmed the cancel of a job the host ended (or reported it gone): its place is free. */
  confirmed(id: string): void {
    const entry = this.#jobs.get(id);
    if (entry !== undefined && entry.state === "ended") this.#free(entry);
  }

  /** True while a job the host ended still waits for omr-mcp to confirm its cancel. */
  owes(id: string): boolean {
    const entry = this.#jobs.get(id);
    return entry !== undefined && entry.state === "ended" && entry.holdsPlace;
  }

  /** Ends the scope; returns every job omr-mcp may still run, which the host must cancel. */
  close(): RecognitionJob[] {
    if (this.#closed) return [];
    this.#closed = true;
    const running: RecognitionJob[] = [];
    for (const entry of this.#jobs.values()) {
      if (entry.state === "active") this.#end(entry, "closed");
      if (entry.state === "ended" && entry.holdsPlace) running.push(snapshot(entry));
      this.#free(entry);
    }
    return running;
  }

  #end(entry: Entry, reason: "canceled" | "timed_out" | "closed"): void {
    entry.state = "ended";
    entry.endedBy = reason;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
  }

  #free(entry: Entry): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (!entry.holdsPlace) return;
    entry.holdsPlace = false;
    this.#cap.give();
  }
}

/** What the page may see of a job's status: these keys only, with no path in any of them. */
const STATUS_KEYS = ["state", "progress", "total", "message", "error", "error_code", "metadata", "pages", "warnings", "page_sources"] as const;

/**
 * The job status the page receives: the host's job id, the known status keys only, and none whose
 * value holds a path (a message is replaced by a plain one).
 */
export function pageStatus(job: RecognitionJob, data: Record<string, unknown>): Record<string, unknown> {
  const shown: Record<string, unknown> = { job_id: job.id };
  for (const key of STATUS_KEYS) {
    if (!Object.hasOwn(data, key)) continue;
    const value = data[key];
    if (!leaksLocalPath(value)) shown[key] = value;
    else if (key === "message") shown.message = "Recognition is running.";
    else if (key === "error") shown.error = "Recognition failed.";
  }
  return shown;
}

/** The status the host answers for a job it ended, without asking omr-mcp. */
export function endedStatus(job: RecognitionJob): Record<string, unknown> {
  if (job.endedBy === "timed_out") {
    const minutes = Math.round(RECOGNITION_LIMITS.maxJobMs / 60_000);
    const error = `Recognition took longer than ${minutes} minutes and was stopped.`;
    return { job_id: job.id, state: "failed", error, error_code: "PROCESSING_FAILED", message: error };
  }
  return { job_id: job.id, state: "canceled", message: "Recognition canceled; its result cannot be published." };
}
