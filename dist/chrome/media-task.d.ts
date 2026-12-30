import { type ContentClient, type MediaUploadFile } from "../http/client.ts";
import type { WireMedia, WireMediaField } from "../http/wire-types.ts";
export declare const POLL_BACKOFF_MS: readonly number[];
export declare const MIN_RETRY_AFTER_MS = 1000;
export declare const MAX_RETRY_AFTER_MS = 60000;
export declare const STALL_MS = 60000;
export declare const MAX_BUSY_RESENDS = 3;
export declare const BUSY_DEFAULT_WAIT_MS = 5000;
export declare const MAX_FAILED_POLLS = 6;
export declare const DEFAULT_JOB_TIMEOUT_MS = 600000;
export declare const OFFLINE_RECHECK_MS = 15000;
export declare const HIDDEN_PAST_DEADLINE_MS = 60000;
/** Why a task stopped short of ready. */
export type MediaTaskFailure = {
    kind: "network";
    stalled: boolean;
} | {
    kind: "refused";
    code: "too_large" | "unsupported" | "invalid";
    message: string;
    limit?: number;
} | {
    kind: "busy";
} | {
    kind: "server";
} | {
    kind: "job-failed";
    reason: string;
    message?: string;
} | {
    kind: "job-gone";
} | {
    kind: "forbidden";
    message: string;
} | {
    kind: "document-gone";
};
/**
 * Where an upload is: sending, finishing, waiting on a busy server, processing, ready, failed, given up on or aborted.
 */
export type MediaTaskState = {
    phase: "uploading";
    loaded: number;
    total: number | null;
} | {
    phase: "finishing";
} | {
    phase: "busy";
    retryInMs: number;
    resend: number;
} | {
    phase: "processing";
    job: string;
    progress: number | null;
} | {
    phase: "ready";
    media: WireMedia;
} | {
    phase: "failed";
    failure: MediaTaskFailure;
} | {
    phase: "gave-up";
    job: string;
} | {
    phase: "aborted";
};
/** Time, visibility and the network, injected so the policy is testable. */
export interface MediaTaskEnvironment {
    now(): number;
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
    isHidden(): boolean;
    isOnline(): boolean;
    /** Calls `listener` when the page becomes visible. Returns a function that stops listening. */
    onVisible(listener: () => void): () => void;
    /** Calls `listener` when the browser comes back online. */
    onOnline(listener: () => void): () => void;
    /** Calls `listener` when the page is restored from the back/forward cache. */
    onRestore(listener: () => void): () => void;
}
/**
 * Options of `startMediaTask`: the client, the field, the file, and optional timeout, state callback and environment.
 */
export interface MediaTaskOptions {
    client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
    field: WireMediaField;
    file: MediaUploadFile;
    /** Give up on a job this long after its 202 (and after Keep waiting). Default 600 000 (10 minutes). */
    jobTimeoutMs?: number;
    /** Every state change, in order. The first call, `uploading`, happens inside `startMediaTask`. */
    onState?: (state: MediaTaskState) => void;
    /** Default: `browserMediaTaskEnvironment()`. */
    environment?: MediaTaskEnvironment;
}
/** A running upload. `done` resolves with the media when it is ready; `retry`, `keepWaiting` and `abort` steer it. */
export interface MediaTask {
    readonly state: MediaTaskState;
    /** Bumped by every abandoned operation; a continuation from an older epoch does nothing. */
    readonly epoch: number;
    /** Resolves with the media on ready; rejects with an AbortError on abort(). */
    readonly done: Promise<WireMedia>;
    /** From failed: send the file again from the start. Resets the automatic 503 resends. */
    retry(): void;
    /** From gave-up: poll again with a fresh bound. */
    keepWaiting(): void;
    /** Stops the send or the poll (and cancels a known job, fire-and-forget). Writes nothing. Idempotent. */
    abort(): void;
}
/** The browser's clock, timers, `document.visibilityState`, `navigator.onLine` and `pageshow`, each guarded. */
export declare function browserMediaTaskEnvironment(): MediaTaskEnvironment;
/**
 * Sends `file` for `field` and follows its job until the media is ready, failed or aborted. It sends at once and
 * reports every change through `onState`. The default media widget uses it; a widget of your own can too.
 *
 * @see docs/chrome.md → Upload and poll policy
 */
export declare function startMediaTask(options: MediaTaskOptions): MediaTask;
//# sourceMappingURL=media-task.d.ts.map