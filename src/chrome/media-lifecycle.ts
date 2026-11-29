// Background tasks and the media lifecycle of the chrome: the registry `ctx.continueInBackground` hands tasks to, the
// one function that says what a field shows, the default media widget's marker and options, and the adapter that turns
// an upload (`startMediaTask`) into a background task. DOM-light and zod-free: it ships to the browser. `mount.ts` wires
// it into the save queue, the sheets and the render paths (spec docs/specs/artefacts/2026-11-media-widget.html §6.5,
// §8.3-8.6, §8.9, §8.10, §8.13; §8.13 wins over §8, which wins over §6).
//
// Invariants (the media slot lifecycle policy on PR #58, rules 1-10)
// - One owner (rule 1). This module owns the task registry (`TaskRegistry`) and each media field's render state
//   (`MediaRenders`): the host's value, the chrome's writes since it, and `lastWritten`, the value actually on the page.
//   `lastWritten` moves only when a write lands or the writes are given back, never when a render is asked for; the
//   value wanted is the renderer's newest ticket (media-render.ts) and never stands in for it. Every repaint of a media
//   field goes through `MediaRenders.show`, and every call there takes a ticket (render, announce, restore).
// - Claims: `start` claims a slot's entry; at most one entry per slot id (`key:path`), never per field record, since a
//   scan makes new records and a task follows its address. A different task on the slot aborts the old one first; the
//   same task again keeps its entry.
// - The pending set: an entry is pending while it is registered and its task runs or it holds a ready value not yet
//   committed (held by a freeze, a popover, or a continuation on its way). The Finish sheet, the Publish notes and the
//   unload guard read this set (`running()`).
// - One exit (rule 2). An entry leaves the pending set only through `sync`, which calls `hooks.left(entry, outcome)`
//   once per leave: committed, held (theirs), moved (a positional hold), gone (address or document), failed (failed or
//   given up), aborted (Esc, a new pick, Discard or Restore success, Stop and finish, Done, `destroy()`, access lost, the
//   item removed). Releases: `leave` (the value was settled: committed, held, moved, gone) and `abort` (it calls the
//   task's own `abort()`, fire-and-forget, so a job's cancelJob too). Both unsubscribe and go through `sync`. A task
//   that fails stays registered (Retry and Keep waiting run on it) but leaves the set; Retry puts it back.
// - Every continuation re-checks (rule 3). Each entry has an epoch, bumped by every abort; each key has a freeze epoch,
//   bumped by every freeze. `done`'s continuation captured the entry's epoch; a continuation of a ready value (the
//   moved hold's `session.document()`) captures `token(entry)` (entry epoch, registration, the key's freeze epoch) and
//   the mount adds its own (not destroyed, still editing, the same editing epoch). After the await a changed token drops
//   the work; an entry still registered goes back to holding its ready value, and the next flush decides it again. The
//   task's own continuations check the task's epoch (media-task.ts); `GET media` and renders check tickets.
// - Freezes: `freezes` counts, per document key, the Discards and Restores running on it. While above 0 a ready answer
//   is held (`ready`), never committed; `thaw` gives the count back in a `finally` of its caller, which drops the
//   entries it froze on success and on failure commits each held answer through the theirs rule.
// - Unload guard (rule 4): registered while the pending set is non-empty (running, held-ready, frozen-ready alike),
//   removed with the last pending entry or `destroy()`. At most one listener.
// - Positional addresses (rule 5, §6.4): the entry marks, at hand-over, the session's queued-write count of every path
//   its index is counted in and whether a write there was pending. At ready it is moved when a mark was pending, a write
//   there is pending now, or the count changed: a write counts as soon as it is queued (session.ts). Moved holds the
//   value as a field conflict instead of saving it.
// - Back to the host's value (rule 6) gives the recorded writes back (`renderer.restore`): no lookup, no render.
// - Bounds: one entry per slot, one subscription per entry, one failure toast token per entry, one listener. Writes are
//   recorded only on a field whose host value is known, and emptied by every restore. Nothing here sets a timer or
//   retries; a dropped continuation is decided again only by a flush (a thaw, a popover closing), so each re-run needs
//   a new freeze or popover.
import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import {
  DEFAULT_JOB_TIMEOUT_MS,
  startMediaTask,
  type MediaTaskOptions,
  type MediaTask,
  type MediaTaskState,
} from "./media-task.ts";
import type { MediaRenderer, MediaWrite } from "./media-render.ts";
import { sameMediaValue } from "./media-value.ts";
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
  /** The field's type: a media field's values compare through `sameMediaValue` (rule 9). */
  readonly type: string;
  /** The field's label, for the Finish sheet, notes and toasts. */
  readonly label: string;
  readonly task: BackgroundTask;
  /** The value the widget started from: a ready value equal to it is no change. */
  readonly initial: unknown;
  epoch: number;
  /** Marked by the take step: the newest document taken from another editor while it ran. */
  theirs?: WireDocument;
  /**
   * For a positional address (`artists.2.photo`): per path its index is counted in, the session's queued writes there
   * when the task was handed over, and whether one was pending then (see `listsMoved`).
   */
  lists?: ListMarks;
  /** A ready value not yet committed: a freeze, a popover on the slot, or a continuation on its way holds it. */
  ready?: { value: unknown };
  /** A continuation deciding its ready value is on its way (the moved hold's read): a flush leaves it alone. */
  settling?: boolean;
  /** The failure toast shown for it, while it may be showing. */
  toast?: number;
}

/** Why an entry left the pending set; the one exit, `TaskRegistryHooks.left`, hears it. */
export type TaskOutcome = "committed" | "held" | "moved" | "gone" | "failed" | "aborted";

/** Per path a positional index is counted in: the writes queued there, and whether one was pending. */
export type ListMarks = ReadonlyMap<string, { queued: number; pending: boolean }>;

/** Marks `lists` with `writes` now (`Session.writesTo`). Undefined when there is nothing to mark. */
export function markLists(
  lists: readonly string[],
  writes: (path: string) => { queued: number; pending: boolean },
): ListMarks | undefined {
  return lists.length === 0 ? undefined : new Map(lists.map((list) => [list, writes(list)]));
}

/**
 * Whether a positional address may name another item now: a write to one of its lists was pending at hand-over, is
 * pending now, or was queued since. A write counts as soon as it is queued, so one still on its way counts.
 */
export function listsMoved(
  marks: ListMarks | undefined,
  writes: (path: string) => { queued: number; pending: boolean },
): boolean {
  for (const [list, then] of marks ?? []) {
    const now = writes(list);
    if (then.pending || now.pending || now.queued !== then.queued) return true;
  }
  return false;
}

export interface TaskRegistryHooks {
  /** `done` resolved on the entry's current epoch, while it is still the slot's. */
  ready(entry: TaskEntry, value: unknown): void;
  /** The entry's state changed, or it was added or released. */
  changed(entry: TaskEntry): void;
  /** The one exit: the entry left the pending set. Called once per leave, after `changed` and the unload guard. */
  left(entry: TaskEntry, outcome: TaskOutcome): void;
}

export class TaskRegistry {
  private readonly entries = new Map<string, TaskEntry>();
  private readonly unsubscribe = new Map<TaskEntry, () => void>();
  private readonly freezes = new Map<string, number>();
  /** Bumped per key by every freeze, so a continuation can tell one started (and maybe ended) while it waited. */
  private readonly freezeEpochs = new Map<string, number>();
  /** The entries in the pending set, as `sync` last saw them. */
  private readonly pending = new Set<TaskEntry>();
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

  /** The pending set: entries whose task runs, or that hold a ready value not yet committed. */
  running(): TaskEntry[] {
    return this.all().filter((entry) => this.isPending(entry));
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
    // Handed over as work still to do: a task that has already failed leaves the set at once, through the one exit.
    this.pending.add(entry);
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

  /** The task's value was settled (`outcome`): the entry goes without aborting the task. */
  leave(entry: TaskEntry, outcome: Exclude<TaskOutcome, "failed" | "aborted">): void {
    if (this.entries.get(entry.slotId) !== entry) return;
    this.entries.delete(entry.slotId);
    this.letGo(entry, outcome);
  }

  /** Stops the task and writes nothing. Idempotent. */
  abort(entry: TaskEntry): void {
    entry.epoch += 1;
    if (this.entries.get(entry.slotId) !== entry) return;
    this.entries.delete(entry.slotId);
    entry.task.abort();
    this.letGo(entry, "aborted");
  }

  /**
   * A continuation of `entry`'s ready value captures this before it awaits; the check is false once the entry was
   * aborted or let go, or a freeze started on its key (even one that has ended since).
   */
  token(entry: TaskEntry): () => boolean {
    const epoch = entry.epoch;
    const freeze = this.freezeEpochs.get(entry.key) ?? 0;
    return () =>
      entry.epoch === epoch &&
      this.entries.get(entry.slotId) === entry &&
      (this.freezeEpochs.get(entry.key) ?? 0) === freeze &&
      !this.isFrozen(entry.key);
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
    this.freezeEpochs.set(key, (this.freezeEpochs.get(key) ?? 0) + 1);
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

  /** Re-reads the entry's state (its task's, or a ready value held or let go): the guard, the hook, the exit. */
  notify(entry: TaskEntry): void {
    this.sync(entry, "failed");
  }

  destroy(): void {
    this.destroyed = true;
    for (const entry of this.all()) this.abort(entry);
    this.syncUnload();
  }

  private isPending(entry: TaskEntry): boolean {
    return (
      this.entries.get(entry.slotId) === entry &&
      (entry.ready !== undefined || taskState(entry.task).phase === "running")
    );
  }

  /**
   * The one place an entry enters or leaves the pending set. `outcome` is why, if it leaves now: a registered entry
   * can only leave by failing; `leave` and `abort` pass their own.
   */
  private sync(entry: TaskEntry, outcome: TaskOutcome): void {
    const was = this.pending.has(entry);
    const now = this.isPending(entry);
    if (now) this.pending.add(entry);
    else this.pending.delete(entry);
    this.syncUnload();
    this.hooks.changed(entry);
    if (was && !now) this.hooks.left(entry, outcome);
  }

  private letGo(entry: TaskEntry, outcome: TaskOutcome): void {
    this.unsubscribe.get(entry)?.();
    this.unsubscribe.delete(entry);
    this.sync(entry, outcome);
  }

  private syncUnload(): void {
    const wanted = !this.destroyed && this.pending.size > 0;
    if (wanted === this.listening || !this.view) return;
    this.listening = wanted;
    if (wanted) this.view.addEventListener("beforeunload", this.onUnload);
    else this.view.removeEventListener("beforeunload", this.onUnload);
  }
}

// ---------- What a media field shows on the page ----------

interface RenderState {
  /** The value the page rendered before the chrome wrote, once known: a widget opened with nothing of ours shown. */
  host?: { value: unknown };
  /** The value actually on the page: moved only when a write lands or the writes are given back. */
  lastWritten?: { value: unknown };
  /** The chrome's writes since `host`, oldest first. Recorded only while `host` is known: else nothing gives them back. */
  writes: MediaWrite[];
  /** Something was shown on it: a later open can no longer tell what the host rendered. */
  shown: boolean;
}

export interface MediaShowRequest {
  field: HTMLElement;
  key: string;
  path: string;
  value: unknown;
  /** Content replaced lacks the path: `undefined` then means no value, not nothing to say. */
  clearMissing: boolean;
}

/**
 * Each media field element's render state, and the one way to repaint one (rules 1 and 6). Per element, since a field
 * shown twice has two sets of writes; weak, so an element a swap dropped isn't held.
 */
export class MediaRenders {
  private readonly states = new WeakMap<HTMLElement, RenderState>();

  constructor(private readonly renderer: MediaRenderer) {}

  /** A widget opened on `field` from `value`, with nothing of the editor's on the way: the page shows `value`. */
  noteHost(field: HTMLElement, value: unknown): void {
    const state = this.state(field);
    if (state.shown || state.host) return;
    state.host = { value };
    state.lastWritten = { value };
  }

  /** Every repaint of a media field. Each path takes a ticket, so a render still on its way never writes after it. */
  show({ field, key, path, value, clearMissing }: MediaShowRequest): void {
    const state = this.state(field);
    state.shown = true;
    const request = { record: field, field, key, path, value };
    if (value === undefined && !clearMissing) {
      this.renderer.announce(request);
      return;
    }
    const host = state.host;
    if (host && sameMediaValue(value, host.value)) {
      // Back to the host's value: its own markup, given back as recorded. No lookup, no render.
      if (this.renderer.restore(request, state.writes)) {
        state.writes = [];
        state.lastWritten = { value: host.value };
      } else state.lastWritten = undefined;
      return;
    }
    const previous = state.lastWritten;
    void this.renderer.render({ ...request, ...(previous ? { previous: previous.value } : {}) }).then((result) => {
      if (result.status === "written") {
        if (state.host) state.writes.push(result.write);
        state.lastWritten = { value };
      } else if (result.status === "prevented") {
        // The host renders it: what the page shows is no longer known.
        state.lastWritten = undefined;
      }
    });
  }

  private state(field: HTMLElement): RenderState {
    let state = this.states.get(field);
    if (!state) {
      state = { writes: [], shown: false };
      this.states.set(field, state);
    }
    return state;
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

/** Drops the field's background task from its popover (Discard upload). */
export function discardBackground(_ctx: WidgetContext): void {
  throw new Error("not implemented");
}
