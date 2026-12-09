// One media upload, from the first byte to a stored, ready media item: the send, the 202 job and its poll. The default
// media widget (and any host widget, through ctx.continueInBackground) drives it. No DOM and no zod: time, visibility
// and the network state come in through MediaTaskEnvironment, so every rule below is tested with fake timers.
//
// Policy (spec docs/specs/artefacts/2026-11-media-widget.html, §5.3 and §8.9; §8 wins where they differ)
//
// The send
// - The File itself is the XHR body (client.uploadMedia). No overall timeout: large files take as long as they take.
// - Stall: no upload progress event for STALL_MS (60 s) aborts the send as a network error. The stall timer runs only
//   between the first progress event and the upload's load (every byte sent); a store that answers late is never
//   killed by it. Each progress event restarts it.
// - 503 busy: sent again after its Retry-After (clamped 1-60 s; BUSY_DEFAULT_WAIT_MS when the answer has none), at most
//   MAX_BUSY_RESENDS (3) times per task, then failed with Retry. Retry resets the count. No other automatic resend.
// - Offline (environment.isOnline() false) when a send would start: nothing is sent; it fails as a network error
//   (after `uploading` is emitted, so the first state is always `uploading`).
// - Restored from the back/forward cache while sending: the send fails as a network error (Retry resends).
// - A ready answer whose render the client can't read (a kind other than image or video, a src that is not a string,
//   a width or height that is not a positive integer) is a ContentRequestError `internal`: failed `server`, with Retry.
//   Our handlers never send such a render; they answer 500 instead, which is the same `server` failure.
//
// The poll (after a 202)
// - Waits POLL_BACKOFF_MS: 1, 2, 4, 8 s, then every 15 s. A retryAfterMs from the store, or a Retry-After header (the
//   client lets the header win), sets the next wait instead, clamped 1-60 s; the backoff step advances either way.
// - One request in flight per task, at most one timer pending.
// - A readable processing answer sets the failure count back to 0. It moves neither the deadline nor the backoff.
// - A failed poll (network error, 5xx, 503, unreadable body) adds 1 to the failure count. A 503's Retry-After sets the
//   next wait. A ready poll answer with an unreadable render is an unreadable body (our handlers answer it as a 500):
//   it counts as a failed poll, so a job whose render stays broken gives up after MAX_FAILED_POLLS in a row.
// - Give-up: only after a poll answer, never while the tab is hidden. Either MAX_FAILED_POLLS (6) failures in a row, or
//   the answer is to a poll sent at or after the deadline (202 + jobTimeoutMs, default 600 000): when the deadline
//   passes, the next poll is the last one.
// - Busy wait: the wait a poll's 503 Retry-After sets, kept exactly as the server asked (clamped 1-60 s). Until it
//   has passed (`busyUntil`, a time, not the timer, so a hidden tab's late timer doesn't stretch it), a visible or
//   online event doesn't poll. A 503 without Retry-After waits the backoff step and is not a busy wait.
// - Hidden: polls go on as scheduled; a give-up they would cause waits. Once past the deadline while hidden, every
//   wait except a busy wait is at least HIDDEN_PAST_DEADLINE_MS (60 s), since only the visible tab can end it; a wait
//   the floor set is never a busy wait. Becoming visible polls once at once, unless a request is in flight, a busy
//   wait hasn't passed yet, or the task gave up; it changes nothing else.
// - Offline: a poll that comes due while offline is not sent and counts for nothing. Coming online polls at once
//   (same guard as becoming visible). Backstop, in case navigator.onLine is a false negative or the online event never
//   comes: while offline, isOnline() is re-checked every OFFLINE_RECHECK_MS (15 s) on the one task timer, and the first
//   re-check that finds it online polls. A re-check never sends a request while offline and never gives up: only a
//   poll answer does.
// - Terminal at once: ready, failed (job-failed), job_not_found (job-gone), 403 (forbidden), not_found (document-gone),
//   route_not_found (server: the media routes are off, and the client has warned the developer once).
// - A send's failure: 413/415 and a bad_request without issues are refusals; a bad_request with issues (a request the
//   client built wrong), route_not_found and any other code are `server`.
// - Keep waiting (from gave-up only): new deadline, failure count 0, backoff from the start (next wait 1 s).
//
// Invariants
// - Epoch: every abandoned operation bumps `epoch` (abort, a new send on Retry or a busy resend, a stall, a bfcache
//   restore while sending). Every continuation (XHR progress, sent, load or error; a poll answer; the busy wait; a poll
//   timer) captured the epoch it started under and does nothing when it has moved: no state, no timer, no request.
// - Claims: `inFlight` holds the one request's AbortController; `timer` the one pending timer (poll wait, busy wait or
//   offline re-check); `stallTimer` the stall timer. Each is released (cleared or aborted, then set to null) when its
//   continuation runs, on every epoch bump, and on ready. After abort() nothing is pending and no listener is
//   subscribed. So a task holds at most 2 timers (`timer`, `stallTimer`) and 1 request at any time. `busyUntil` belongs
//   to `timer`: set only when `timer` is a poll's busy wait, and reset to null whenever `timer` fires, is cleared, or
//   is set to any other wait.
// - Counters: `resends` (automatic 503 resends) counts up to MAX_BUSY_RESENDS and resets only on retry(). `failures`
//   (failed polls in a row) resets on a readable processing answer and on keepWaiting(). `pollIndex` (backoff step)
//   resets when polling starts and on keepWaiting().
// - Bounds: a visible job costs about 4 + 40 polls over its 10 minutes (plus one per visible/online event), then gives
//   up. A hidden tab polls on past the deadline, at most once a minute (a poll's 503 Retry-After
//   wait is not floored, so a server answering busy sets the pace), until it becomes visible or is aborted. Offline
//   costs no request, only one re-check timer every 15 s. A send costs at most 1 + 3 requests per retry(). cancelJob is
//   fire-and-forget, sent once, only on abort() while a job is known.
// - done settles once: resolves on ready, rejects with an AbortError on abort(). Failed and gave-up are not terminal:
//   retry() and keepWaiting() leave them. The task itself handles done's rejection, so an abort nobody awaits is not an
//   unhandled rejection; a caller awaiting done still sees it.
// - onState is never called after abort(), and never with a state from a stale epoch.
import { ContentRequestError, type ContentClient, type MediaUploadFile } from "../http/client.ts";
import type { WireMedia, WireMediaField } from "../http/wire-types.ts";

export const POLL_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000];
export const MIN_RETRY_AFTER_MS = 1000;
export const MAX_RETRY_AFTER_MS = 60_000;
export const STALL_MS = 60_000;
export const MAX_BUSY_RESENDS = 3;
export const BUSY_DEFAULT_WAIT_MS = 5000;
export const MAX_FAILED_POLLS = 6;
export const DEFAULT_JOB_TIMEOUT_MS = 600_000;
export const OFFLINE_RECHECK_MS = 15_000;
export const HIDDEN_PAST_DEADLINE_MS = 60_000;

/** Why a task stopped short of ready. */
export type MediaTaskFailure =
  | { kind: "network"; stalled: boolean }
  | { kind: "refused"; code: "too_large" | "unsupported" | "invalid"; message: string; limit?: number }
  | { kind: "busy" }
  | { kind: "server" }
  | { kind: "job-failed"; reason: string; message?: string }
  | { kind: "job-gone" }
  | { kind: "forbidden"; message: string }
  | { kind: "document-gone" };

/**
 * Where an upload is: sending, finishing, waiting on a busy server, processing, ready, failed, given up on or
 * aborted.
 */
export type MediaTaskState =
  | { phase: "uploading"; loaded: number; total: number | null }
  | { phase: "finishing" }
  | { phase: "busy"; retryInMs: number; resend: number }
  | { phase: "processing"; job: string; progress: number | null }
  | { phase: "ready"; media: WireMedia }
  | { phase: "failed"; failure: MediaTaskFailure }
  | { phase: "gave-up"; job: string }
  | { phase: "aborted" };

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
 * Options of `startMediaTask`: the client, the field, the file, and optional timeout, state callback and
 * environment.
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
export function browserMediaTaskEnvironment(): MediaTaskEnvironment {
  const page = typeof document === "undefined" ? undefined : document;
  const view = typeof window === "undefined" ? undefined : window;
  const listen = (target: EventTarget | undefined, type: string, handler: (event: Event) => void) => {
    if (!target) return () => {};
    target.addEventListener(type, handler);
    return () => target.removeEventListener(type, handler);
  };
  return {
    now: () => Date.now(),
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
    isHidden: () => page?.visibilityState === "hidden",
    isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
    onVisible: (listener) =>
      listen(page, "visibilitychange", () => {
        if (page?.visibilityState === "visible") listener();
      }),
    onOnline: (listener) => listen(view, "online", () => listener()),
    onRestore: (listener) =>
      listen(view, "pageshow", (event) => {
        if ((event as Event & { persisted?: boolean }).persisted) listener();
      }),
  };
}

const clampRetryAfter = (ms: number) => Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, ms));

/** What a failed send becomes. */
function sendFailure(error: unknown): MediaTaskFailure {
  if (error instanceof TypeError) return { kind: "network", stalled: false };
  if (!(error instanceof ContentRequestError)) return { kind: "server" };
  switch (error.code) {
    case "too_large":
    case "unsupported":
      return {
        kind: "refused",
        code: error.code,
        message: error.message,
        ...(error.limit !== undefined ? { limit: error.limit } : {}),
      };
    case "bad_request":
      // With issues it is a request the client built wrong (a query that failed its schema), not a refusal of the file.
      if (error.issues !== undefined) return { kind: "server" };
      return { kind: "refused", code: "invalid", message: error.message };
    case "forbidden":
      return { kind: "forbidden", message: error.message };
    case "not_found":
      return { kind: "document-gone" };
    default:
      return { kind: "server" };
  }
}

/** A poll error that ends the job at once, or undefined when it only counts as a failed poll. */
function terminalPollFailure(error: unknown): MediaTaskFailure | undefined {
  if (!(error instanceof ContentRequestError)) return undefined;
  if (error.code === "job_not_found") return { kind: "job-gone" };
  if (error.code === "forbidden") return { kind: "forbidden", message: error.message };
  if (error.code === "not_found") return { kind: "document-gone" };
  // The media routes are off: no later poll can succeed. The client has warned the developer once.
  if (error.code === "route_not_found") return { kind: "server" };
  return undefined;
}

/**
 * Sends `file` for `field` and follows its job until the media is ready, failed or aborted. It sends at once and
 * reports
 * every change through `onState`. The default media widget uses it; a widget of your own can too.
 *
 * @see docs/chrome.md → Upload and poll policy
 */
export function startMediaTask(options: MediaTaskOptions): MediaTask {
  const { client, field, file } = options;
  const environment = options.environment ?? browserMediaTaskEnvironment();
  const jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;

  let state: MediaTaskState = { phase: "uploading", loaded: 0, total: file.size };
  let epoch = 0;
  // Claims: the one request in flight, the one pending timer, the stall timer.
  let inFlight: AbortController | null = null;
  let timer: unknown = null;
  let stallTimer: unknown = null;
  /** When the pending busy wait (a poll's 503 Retry-After) ends; null when the pending wait is not one. */
  let busyUntil: number | null = null;
  // Counters.
  let resends = 0;
  let failures = 0;
  let pollIndex = 0;
  // The job, once the upload answered 202.
  let job: string | null = null;
  let deadline = 0;

  let resolveDone: (media: WireMedia) => void = () => {};
  let rejectDone: (reason: unknown) => void = () => {};
  const done = new Promise<WireMedia>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Handled here so an abort nobody awaits is not an unhandled rejection; callers awaiting done still see it.
  done.catch(() => {});

  const set = (next: MediaTaskState) => {
    state = next;
    options.onState?.(next);
  };

  const clearTimer = () => {
    if (timer !== null) environment.clearTimeout(timer);
    timer = null;
    busyUntil = null;
  };
  const clearStall = () => {
    if (stallTimer !== null) environment.clearTimeout(stallTimer);
    stallTimer = null;
  };
  /** Abandons whatever is pending: every continuation started before this does nothing. */
  const bump = () => {
    epoch++;
    clearTimer();
    clearStall();
    inFlight?.abort();
    inFlight = null;
  };

  /** Runs `callback` after `ms`, unless the epoch moves first. */
  const later = (ms: number, callback: () => void) => {
    const startedIn = epoch;
    timer = environment.setTimeout(() => {
      if (startedIn !== epoch) return;
      timer = null;
      busyUntil = null;
      callback();
    }, ms);
  };

  const unsubscribe: (() => void)[] = [];
  const stopListening = () => {
    for (const stop of unsubscribe.splice(0)) stop();
  };

  const finishReady = (media: WireMedia) => {
    stopListening();
    set({ phase: "ready", media });
    resolveDone(media);
  };

  const fail = (failure: MediaTaskFailure) => set({ phase: "failed", failure });

  const send = () => {
    bump();
    job = null;
    set({ phase: "uploading", loaded: 0, total: file.size });
    if (!environment.isOnline()) return fail({ kind: "network", stalled: false });
    const startedIn = epoch;
    const current = () => startedIn === epoch;
    const controller = new AbortController();
    inFlight = controller;
    const armStall = () => {
      clearStall();
      stallTimer = environment.setTimeout(() => {
        if (!current()) return;
        stallTimer = null;
        bump();
        fail({ kind: "network", stalled: true });
      }, STALL_MS);
    };
    client
      .uploadMedia(field, file, {
        signal: controller.signal,
        onProgress: ({ loaded, total }) => {
          if (!current()) return;
          armStall();
          set({ phase: "uploading", loaded, total });
        },
        onSent: () => {
          if (!current()) return;
          clearStall();
          set({ phase: "finishing" });
        },
      })
      .then(
        (answer) => {
          if (!current()) return;
          inFlight = null;
          clearStall();
          if (answer.status === "ready") finishReady(answer.media);
          else startPolling(answer.job, answer.retryAfterMs);
        },
        (error: unknown) => {
          if (!current()) return;
          inFlight = null;
          clearStall();
          if (error instanceof ContentRequestError && error.code === "busy") return busy(error.retryAfterMs);
          fail(sendFailure(error));
        },
      );
  };

  const busy = (retryAfterMs: number | undefined) => {
    if (resends >= MAX_BUSY_RESENDS) return fail({ kind: "busy" });
    resends++;
    const wait = clampRetryAfter(retryAfterMs ?? BUSY_DEFAULT_WAIT_MS);
    set({ phase: "busy", retryInMs: wait, resend: resends });
    later(wait, send);
  };

  const startPolling = (id: string, retryAfterMs: number | undefined) => {
    job = id;
    deadline = environment.now() + jobTimeoutMs;
    failures = 0;
    pollIndex = 0;
    set({ phase: "processing", job: id, progress: null });
    schedulePoll(retryAfterMs, false);
  };

  /** The next poll: the backoff step, or the server's wait instead. The step advances either way. */
  const schedulePoll = (retryAfterMs: number | undefined, fromBusy: boolean) => {
    const step = POLL_BACKOFF_MS[Math.min(pollIndex, POLL_BACKOFF_MS.length - 1)] ?? MAX_RETRY_AFTER_MS;
    pollIndex++;
    let wait = retryAfterMs !== undefined ? clampRetryAfter(retryAfterMs) : step;
    const isBusyWait = fromBusy && retryAfterMs !== undefined;
    // Hidden past the deadline only the visible tab can end the job: poll at most once a minute meanwhile. Never on a
    // busy wait, which keeps the server's Retry-After.
    if (!isBusyWait && environment.isHidden() && environment.now() >= deadline)
      wait = Math.max(wait, HIDDEN_PAST_DEADLINE_MS);
    later(wait, poll);
    busyUntil = isBusyWait ? environment.now() + wait : null;
  };

  const poll = () => {
    const id = job;
    if (id === null) return;
    // Offline: nothing is sent and nothing counts. Coming online polls at once; the re-check on the one task timer is
    // the backstop when that event never comes.
    if (!environment.isOnline()) return later(OFFLINE_RECHECK_MS, poll);
    const startedIn = epoch;
    const sentAt = environment.now();
    const controller = new AbortController();
    inFlight = controller;
    client.mediaJob(field, id, { signal: controller.signal }).then(
      (answer) => {
        if (startedIn !== epoch) return;
        inFlight = null;
        if (answer.status === "ready") return finishReady(answer.media);
        if (answer.status === "failed")
          return fail({
            kind: "job-failed",
            reason: answer.reason,
            ...(answer.message !== undefined ? { message: answer.message } : {}),
          });
        failures = 0;
        set({ phase: "processing", job: id, progress: answer.progress ?? null });
        afterAnswer(sentAt, answer.retryAfterMs, false);
      },
      (error: unknown) => {
        if (startedIn !== epoch) return;
        inFlight = null;
        const terminal = terminalPollFailure(error);
        if (terminal) return fail(terminal);
        failures++;
        const isBusy = error instanceof ContentRequestError && error.code === "busy";
        afterAnswer(sentAt, isBusy ? (error as ContentRequestError).retryAfterMs : undefined, isBusy);
      },
    );
  };

  /** After every poll answer: give up when the bound is spent and the tab is visible, else poll again. */
  const afterAnswer = (sentAt: number, retryAfterMs: number | undefined, fromBusy: boolean) => {
    const spent = failures >= MAX_FAILED_POLLS || sentAt >= deadline;
    if (spent && !environment.isHidden() && job !== null) return set({ phase: "gave-up", job });
    schedulePoll(retryAfterMs, fromBusy);
  };

  /** A visible or online event: one poll now, unless one is in flight, a busy wait hasn't passed, or polling is over. */
  const pollNow = () => {
    if (state.phase !== "processing" || inFlight !== null) return;
    if (busyUntil !== null && environment.now() < busyUntil) return;
    clearTimer();
    poll();
  };

  unsubscribe.push(
    environment.onVisible(pollNow),
    environment.onOnline(pollNow),
    environment.onRestore(() => {
      if (state.phase !== "uploading" && state.phase !== "finishing") return;
      bump();
      fail({ kind: "network", stalled: false });
    }),
  );

  send();

  return {
    get state() {
      return state;
    },
    get epoch() {
      return epoch;
    },
    done,
    retry: () => {
      if (state.phase !== "failed") return;
      resends = 0;
      send();
    },
    keepWaiting: () => {
      if (state.phase !== "gave-up" || job === null) return;
      deadline = environment.now() + jobTimeoutMs;
      failures = 0;
      pollIndex = 0;
      set({ phase: "processing", job, progress: null });
      schedulePoll(undefined, false);
    },
    abort: () => {
      // Ready is settled: nothing is pending, and done has resolved.
      if (state.phase === "aborted" || state.phase === "ready") return;
      const cancel = job !== null && (state.phase === "processing" || state.phase === "gave-up") ? job : null;
      bump();
      stopListening();
      state = { phase: "aborted" };
      if (cancel !== null) client.cancelMediaJob(field, cancel).catch(() => {});
      rejectDone(new DOMException("The media task was aborted", "AbortError"));
    },
  };
}
