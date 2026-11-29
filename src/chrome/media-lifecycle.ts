// Background tasks and the media lifecycle of the chrome: the registry `ctx.continueInBackground` hands tasks to, the
// one function that says what a field shows, the default media widget's marker and options, and the adapter that turns
// an upload (`startMediaTask`) into a background task. DOM-light and zod-free: it ships to the browser. `mount.ts` wires
// it into the save queue, the sheets and the render paths (spec docs/specs/artefacts/2026-11-media-widget.html §6.5,
// §8.3-8.6, §8.9, §8.10, §8.13; §8.13 wins over §8, which wins over §6).
//
// Invariants
// - Registry: at most one entry per slot id (`key:path`), never per field record, because a scan makes new records
//   and the task follows the address (a move, a swap, a refresh). Starting a different task on a slot aborts the old
//   one first (a new pick aborts the old); starting the same task again keeps its entry.
// - Claims and releases: `start` claims an entry. Exactly one of these releases it, and each release unsubscribes from
//   the task's state, drops the failure toast's token and re-syncs the unload listener:
//   - `release`: the task's value was committed (at ready, or by a popover that took the ready state);
//   - `abort`: everything else (Esc or Cancel in a popover, a new pick, Discard or Restore success, Stop and finish,
//     Done dropping a failed task, `destroy()`, access lost or the document gone on refresh, the item removed, the
//     address gone at ready). It calls the task's own `abort()` (fire-and-forget, so a job's cancelJob is too).
// - Epoch: each entry has an epoch, bumped by every abort cause above. The continuation of `done` captured the epoch it
//   started under and does nothing (no state, no DOM, no save) when it has moved or the entry is no longer the slot's.
//   The task's own continuations (XHR, poll answers, Retry-After waits) check the task's epoch (media-task.ts), and
//   `GET media` checks the renderer's tickets (media-render.ts).
// - Freezes: `freezes` counts, per document key, the Discards and Restores running on it. While it is above 0, a ready
//   answer is held on its entry (`ready`), never committed; `thaw` gives the count back in a `finally` of its caller.
//   The caller drops the entries it froze on success, and on failure commits each held answer through the theirs
//   rule once nothing freezes its key.
// - Ready while a popover is open or opening on the slot: held on the entry too; the popover took the ready state and
//   commits it, or the chrome commits it once the popover is gone without settling.
// - Positional addresses (`artists.2.photo`, §6.4): the entry snapshots the session's write count of every path its
//   index is counted in when it is handed over; at ready a moved count holds the value as a field conflict instead of
//   saving it. The counts only go up (one per path the session wrote).
// - Bounds: one entry per slot, one subscription per entry, one failure toast token per entry, one `beforeunload`
//   listener on the window at most, registered only while an entry is running and removed with the last one or
//   `destroy()`. Nothing here sets a timer.
import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import {
  DEFAULT_JOB_TIMEOUT_MS,
  startMediaTask,
  type MediaTaskOptions,
  type MediaTask,
  type MediaTaskState,
} from "./media-task.ts";
import type { SaveState } from "./session.ts";
import type { BackgroundTask, BackgroundTaskState, Widget, WidgetContext, WireDocument } from "./types.ts";

// ---------- What a field shows ----------

/** What a field's `data-cms-state` says. `uploading` covers uploading and processing. */
export type ShownState = SaveState | "uploading";

/** A task's state, read defensively: a task without one is running until it settles. */
export function taskState(task: BackgroundTask): BackgroundTaskState {
  const state = task.state;
  return state && (state.phase === "running" || state.phase === "failed") ? state : { phase: "running", percent: null };
}

/**
 * The one function that says what a field shows, from the state its save slot would show and the slot's task (§8.3):
 * save failed or conflict, then upload failed or given up, then uploading or processing, then saving, saved, idle.
 */
export function shownFieldState(slot: SaveState, task: BackgroundTask | undefined): ShownState {
  if (slot === "failed") return "failed";
  if (task) return taskState(task).phase === "failed" ? "failed" : "uploading";
  return slot;
}

// ---------- The default media widget's marker and options ----------

const DEFAULT_MEDIA = new WeakSet<Widget>();

/**
 * Marks `widget` as the package's default media widget. The content render, `GET media` and the drop guard run only
 * when the widget registered for `media` carries this mark (ruling 5); a host widget gets `cms:change` with the value.
 */
export function markDefaultMediaWidget<W extends Widget>(widget: W): W {
  DEFAULT_MEDIA.add(widget);
  return widget;
}

export function isDefaultMediaWidget(widget: Widget | undefined): boolean {
  return widget !== undefined && DEFAULT_MEDIA.has(widget);
}

export interface MediaOptions {
  jobTimeoutMs: number;
}

/** `mountEditor({ media })`, validated: a `jobTimeoutMs` that isn't a positive finite number is the default, with one warning. */
export function readMediaOptions(raw: { jobTimeoutMs?: unknown } | undefined, warn = console.warn): MediaOptions {
  const value = raw?.jobTimeoutMs;
  if (value === undefined) return { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return { jobTimeoutMs: value };
  warn(
    `[yl-editor] mountEditor({ media: { jobTimeoutMs } }) must be a positive finite number of milliseconds; got ${String(value)}. Using ${DEFAULT_JOB_TIMEOUT_MS}. See docs/chrome.md → Media fields.`,
  );
  return { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
}

const OPTIONS = Symbol("cms-media-options");
type OptionsContext = WidgetContext & { [OPTIONS]?: MediaOptions };

/** Hands the validated media options to widgets mounted for `ctx`. Called by `mountEditor` only. */
export function provideMediaOptions(ctx: WidgetContext, options: MediaOptions): void {
  (ctx as OptionsContext)[OPTIONS] = options;
}

/** The media options `mountEditor` was given, or the defaults for a context built elsewhere. */
export function contextMediaOptions(ctx: WidgetContext): MediaOptions {
  return (ctx as OptionsContext)[OPTIONS] ?? { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
}

// ---------- An upload as a background task ----------

const MEDIA = Symbol("cms-media");

/** A background task the default media widget made from an upload: the chrome caches its render on ready. */
export type MediaBackgroundTask = BackgroundTask & { readonly media: MediaTask; readonly [MEDIA]: true };

export interface BackgroundMediaOptions extends Omit<MediaTaskOptions, "client"> {
  client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
  /** The value to store once the media is ready. */
  toValue(media: WireMedia): unknown;
  /** What a failed or given-up task says, and the action that recovers it (Retry, Keep waiting). */
  failure(state: Extract<MediaTaskState, { phase: "failed" | "gave-up" }>): { message: string; action?: string };
}

/** The upload percentage the field and the Finish sheet show: floored, 0..100, never 100 before every byte is sent. */
function percentOf(state: MediaTaskState): number | null {
  if (state.phase === "uploading") {
    if (state.total === null || !Number.isFinite(state.total) || state.total <= 0) return null;
    return Math.min(99, Math.max(0, Math.floor((state.loaded / state.total) * 100)));
  }
  return state.phase === "finishing" || state.phase === "processing" || state.phase === "ready" ? 100 : null;
}

/** Starts an upload and wraps it as a task `ctx.continueInBackground` takes. */
export function startBackgroundMedia(options: BackgroundMediaOptions): MediaBackgroundTask {
  const listeners = new Set<() => void>();
  let state: BackgroundTaskState = { phase: "running", percent: null };
  const read = (next: MediaTaskState): BackgroundTaskState => {
    if (next.phase === "failed" || next.phase === "gave-up") {
      const { message, action } = options.failure(next);
      // Called later, from the toast or the popover: `task` is set by then.
      const run = next.phase === "failed" ? () => task.retry() : () => task.keepWaiting();
      return { phase: "failed", message, ...(action !== undefined ? { action: { label: action, run } } : {}) };
    }
    return { phase: "running", percent: percentOf(next) };
  };
  const task: MediaTask = startMediaTask({
    ...options,
    onState: (next) => {
      options.onState?.(next);
      if (next.phase === "aborted" || next.phase === "ready") return;
      state = read(next);
      for (const listener of [...listeners]) listener();
    },
  });
  const done = task.done.then((ready) => options.toValue(ready));
  // An abort nobody awaits is not an unhandled rejection; a caller awaiting `done` still sees it.
  done.catch(() => {});
  return {
    [MEDIA]: true,
    media: task,
    done,
    abort: () => task.abort(),
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The media a task made from an upload stored, once it is ready; undefined for any other task. */
export function readyMedia(task: BackgroundTask): WireMedia | undefined {
  if (!(MEDIA in task)) return undefined;
  const state = (task as MediaBackgroundTask).media.state;
  return state.phase === "ready" ? state.media : undefined;
}

// ---------- The registry ----------

export interface TaskEntry {
  readonly slotId: string;
  readonly key: string;
  readonly path: string;
  /** The field's label, for the Finish sheet, notes and toasts. */
  readonly label: string;
  readonly task: BackgroundTask;
  /** The value the widget started from: a ready value equal to it is no change. */
  readonly initial: unknown;
  epoch: number;
  /** Marked by the take step: the newest document taken from another editor while it ran. */
  theirs?: WireDocument;
  /**
   * For a positional address (`artists.2.photo`): the write count of each path its index is counted in, when the task
   * was handed over. A write there since means the index may name another item now.
   */
  lists?: ReadonlyMap<string, number>;
  /** A ready value not yet committed: a freeze or a popover on the slot holds it. */
  ready?: { value: unknown };
  /** The failure toast shown for it, while it may be showing. */
  toast?: number;
}

export interface TaskRegistryHooks {
  /** `done` resolved on the entry's current epoch, while it is still the slot's. */
  ready(entry: TaskEntry, value: unknown): void;
  /** The entry's state changed, or it was added or released. */
  changed(entry: TaskEntry): void;
}

export class TaskRegistry {
  private readonly entries = new Map<string, TaskEntry>();
  private readonly unsubscribe = new Map<TaskEntry, () => void>();
  private readonly freezes = new Map<string, number>();
  private listening = false;
  private destroyed = false;
  private readonly onUnload = (event: Event) => {
    event.preventDefault();
    // Older engines show the prompt only when `returnValue` is set; its text is never shown.
    (event as BeforeUnloadEvent).returnValue = "";
  };

  constructor(
    private readonly hooks: TaskRegistryHooks,
    private readonly view: Pick<Window, "addEventListener" | "removeEventListener"> | undefined = typeof window ===
    "undefined"
      ? undefined
      : window,
  ) {}

  get(slotId: string): TaskEntry | undefined {
    return this.entries.get(slotId);
  }

  all(): TaskEntry[] {
    return [...this.entries.values()];
  }

  running(): TaskEntry[] {
    return this.all().filter((entry) => entry.ready === undefined && taskState(entry.task).phase === "running");
  }

  failed(): TaskEntry[] {
    return this.all().filter((entry) => entry.ready === undefined && taskState(entry.task).phase === "failed");
  }

  /** Claims the slot for `task`. A different task already there is aborted first; the same one keeps its entry. */
  start(fields: Omit<TaskEntry, "epoch">): TaskEntry {
    const existing = this.entries.get(fields.slotId);
    if (existing?.task === fields.task) return existing;
    if (existing) this.abort(existing);
    const entry: TaskEntry = { ...fields, epoch: 0 };
    if (this.destroyed) {
      fields.task.abort();
      return entry;
    }
    this.entries.set(entry.slotId, entry);
    this.unsubscribe.set(entry, entry.task.subscribe?.(() => this.notify(entry)) ?? (() => {}));
    const epoch = entry.epoch;
    void Promise.resolve(entry.task.done).then(
      (value) => {
        if (entry.epoch !== epoch || this.entries.get(entry.slotId) !== entry) return;
        this.hooks.ready(entry, value);
      },
      () => {
        // An aborted or broken task: its abort released it; one that broke on its own is released here.
        if (entry.epoch !== epoch || this.entries.get(entry.slotId) !== entry) return;
        this.abort(entry);
      },
    );
    this.notify(entry);
    return entry;
  }

  /** The task's value was committed: the entry goes without aborting the task. */
  release(entry: TaskEntry): void {
    if (this.entries.get(entry.slotId) !== entry) return;
    this.entries.delete(entry.slotId);
    this.letGo(entry);
  }

  /** Stops the task and writes nothing. Idempotent. */
  abort(entry: TaskEntry): void {
    entry.epoch += 1;
    if (this.entries.get(entry.slotId) !== entry) return;
    this.entries.delete(entry.slotId);
    entry.task.abort();
    this.letGo(entry);
  }

  /** Aborts every entry `which` accepts; returns them. */
  abortWhere(which: (entry: TaskEntry) => boolean): TaskEntry[] {
    const gone = this.all().filter(which);
    for (const entry of gone) this.abort(entry);
    return gone;
  }

  /** A Discard or Restore starts on `key`: its ready answers are held until `thaw`. Returns the entries it froze. */
  freeze(key: string): TaskEntry[] {
    this.freezes.set(key, (this.freezes.get(key) ?? 0) + 1);
    return this.all().filter((entry) => entry.key === key);
  }

  thaw(key: string): void {
    const left = (this.freezes.get(key) ?? 1) - 1;
    if (left <= 0) this.freezes.delete(key);
    else this.freezes.set(key, left);
  }

  isFrozen(key: string): boolean {
    return this.freezes.has(key);
  }

  /** Re-reads every entry's state: the unload listener, and the hook for each. */
  notify(entry: TaskEntry): void {
    this.syncUnload();
    this.hooks.changed(entry);
  }

  destroy(): void {
    this.destroyed = true;
    for (const entry of this.all()) this.abort(entry);
    this.syncUnload();
  }

  private letGo(entry: TaskEntry): void {
    this.unsubscribe.get(entry)?.();
    this.unsubscribe.delete(entry);
    this.notify(entry);
  }

  private syncUnload(): void {
    const wanted = !this.destroyed && this.running().length > 0;
    if (wanted === this.listening || !this.view) return;
    this.listening = wanted;
    if (wanted) this.view.addEventListener("beforeunload", this.onUnload);
    else this.view.removeEventListener("beforeunload", this.onUnload);
  }
}

// ---------- Addresses ----------

/**
 * The paths a positional field address counts its indexes in, and their ancestors: `artists.2.photo` gives `artists`;
 * `page.rows.0.cells.1.img` gives `page`, `page.rows`, `page.rows.0`, `page.rows.0.cells`. Empty for a keyed or plain
 * path. A write to any of them can move what the index names (§6.4).
 */
export function positionalLists(path: string): string[] {
  const parts = path.split(".");
  const last = parts.findLastIndex((part) => /^\d+$/.test(part));
  if (last <= 0) return [];
  return parts.slice(0, last).map((_, index) => parts.slice(0, index + 1).join("."));
}

/**
 * Whether the item a field path sits in is still in `payload`: every segment but the last resolves to an object. A path
 * of one segment always has its place. `read` is `valueAtPath`.
 */
export function addressExists(payload: unknown, path: string, read: (root: unknown, path: string) => unknown): boolean {
  const parts = path.split(".");
  if (parts.length < 2 && !/\[_key=/.test(path)) return true;
  // A keyed last segment (`items[_key=a]`) needs its item; any other last segment needs only its parent.
  const last = parts.at(-1) ?? "";
  const parent = /\[_key=/.test(last) ? path : parts.slice(0, -1).join(".");
  const node = read(payload, parent);
  return typeof node === "object" && node !== null;
}
