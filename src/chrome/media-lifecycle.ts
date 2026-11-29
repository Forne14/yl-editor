// Background tasks and the media lifecycle of the chrome: the registry `ctx.continueInBackground` hands tasks to, the
// one function that says what a field shows, the default media widget's marker and options, and the adapter that turns
// an upload (`startMediaTask`) into a background task. DOM-light and zod-free: it ships to the browser. `mount.ts` wires
// it into the save queue, the sheets and the render paths (spec docs/specs/artefacts/2026-11-media-widget.html §6.5,
// §8.3-8.6, §8.9, §8.10, §8.13; §8.13 wins over §8, which wins over §6).
//
// Policy: a background upload finishes in the background but never saves by itself; it waits for the editor's word
// (option B of docs/specs/artefacts/2026-11-media-background-save.html, ruled 2026-11-29).
// 1. Popover open. A task finishing while its popover is open (or opening) behaves as before: the popover takes the
//    ready state, and Done or leaving commits through the normal widget commit path (`ctx.commit`, or the widget
//    handing the ready task back through `continueInBackground`, which is leaving).
// 2. Popover closed. A task finishing in the background becomes a ready entry on its slot, holding the value. No save.
//    The field shows `data-cms-state="ready"` and the badge `mediaReadyBadge`; a toast `mediaReadyToast` offers
//    `mediaSave` and `mediaOpen`. It never replaces an error toast with actions (it only announces then). Several ready
//    entries: one toast, naming the newest; the others stay visible by their badges.
// 3. Save and Open. Save commits the ready value through the same commit path a widget uses at that moment (the
//    changed check, theirs → a held conflict, the address gone → `mediaItemGone`, else `session.save`). Open opens the
//    field; the popover mounts from the entry (`ctx.background`); Done saves it, Cancel/Esc keeps it ready, Discard
//    upload (`discardBackground(ctx)`) drops it.
// 4. Page events never write a ready value. A successful Discard or Restore drops the document's running and ready
//    entries (those it found when it started) and names them in its toast; a failed one leaves them. A write to a list
//    a positional address counts its index in drops that address's entries with a note once it has landed (a no-op,
//    refused, failed or conflicted write drops nothing); while such a write is on its way, Save writes nothing over
//    it. A keyed address follows its key. A catch-up marks entries theirs. A refresh that finds a document gone or no
//    longer editable aborts its running tasks and drops its ready entries, with a note.
// 5. Done. The Finish sheet lists running and ready entries. Any running: Keep uploading / Stop and finish, which stops
//    the running and failed ones only: ready ones left switch it to the ready actions (ruling, 2026-11-29). Only
//    ready: Save and finish (saves each, then Done once they settle) / Discard upload (drops them, then Done). It
//    follows the registry while open: the last running becoming ready switches it to the ready actions; a failure
//    keeps it open with the failures, one Retry for all of them and Stop and finish. It never finishes by itself.
// 6. Publish: nothing saves behind the sheet. Running entries are noted (`mediaPublishPending`), ready ones too
//    (`mediaReadyNotPublished`), and no ready toast is offered or announced while it is open.
// 7. Unload. The guard covers running and ready entries. `destroy()` aborts running entries and drops ready ones.
// 8. Silent failures. A task whose `done` rejects for any reason other than an abort (ours, or one someone else
//    issued: an `AbortError` or a media task's aborted state) becomes failed with `mediaServerError` (`broken`), and
//    the editor is told. An abort someone else issued leaves as aborted, told nothing.
//
// Invariants that keep it
// - One owner. This module owns the task registry (`TaskRegistry`) and each media field's render state
//   (`MediaRenders`): the host's value, the chrome's writes since it, and `lastWritten`, the value actually on the page.
//   `lastWritten` moves only when a write lands or the writes are given back, never when a render is asked for. Every
//   repaint of a media field goes through `MediaRenders.show`, and every call there takes a ticket.
// - Claims: `start` claims a slot's entry; at most one entry per slot id (`key:path`), never per field record, since a
//   scan makes new records and a task follows its address. A different task on the slot aborts the old one first; the
//   same task again keeps its entry.
// - An entry's phase (`entryPhase`) is running, ready (it holds `ready`, set once by `done` on the entry's epoch) or
//   failed (its task's state says so, or it is `broken`). The pending set is running ∪ ready: the Finish sheet, the
//   Publish notes and the unload guard read it.
// - Only the editor writes a ready value: nothing in this module or in a page event commits one. The commit paths are
//   the toast's Save, the popover (`ctx.commit`, the ready task handed back, or one that finishes as it is handed
//   back: `leaving`), and the Finish sheet's Save and finish, each through the mount's one commit rule (`settleValue`).
// - Settled before a sheet builds. A media task ready at hand-over (`readyValue`) settles synchronously there
//   (`settleReady`, so `done`'s continuation then does nothing). Any entry still `leaving` is settled by `openSheet`
//   and `requestDone` before they read the pending set, and a `leaving` ready that comes once a sheet is open is a
//   ready entry, never a save behind it.
// - One exit. An entry leaves the pending set only through `sync`, which calls `hooks.left(entry, outcome)` once per
//   leave: committed (the editor's word), gone (the address at Save), dropped (a ready value thrown away: Discard upload,
//   a page event, Done, `destroy()`), failed (failed or broken), aborted (a running task stopped, by us or not).
//   Releases: `leave` (without aborting) and `abort` (it calls the task's `abort()`); `drop` picks between them; an
//   abort we didn't issue lets go as aborted without calling it. All unsubscribe and go through `sync`. A failed entry
//   stays registered (Retry and Keep waiting run on it) but leaves the set; Retry puts it back.
// - Told once. `told` is the phase an entry's toast was told for; a popover on the slot, an opening or a Publish sheet
//   keeps it untold, and the mount's `offerPending` tells it once they have gone (failures each, one ready toast for
//   the newest by `readySeq`, the others marked told). Running again resets it. A ready value a list write on its way
//   kept from saving is untold until that write settles; every save outcome and list write queues `offerPending`.
// - Continuation tokens. Each entry has an epoch, bumped by every abort and leave; `done`'s continuation captured it
//   and does nothing once it moved or the entry is no longer the slot's. The mount's continuations (Save and finish)
//   check their own token: not destroyed, still editing, the same Done.
// - Back to the host's value gives the recorded writes back (`renderer.restore`): no lookup, no render.
// - Counters and resets: `readySeq` only goes up (an order, never compared to a bound). The mount's
//   `listWritesOnWay` counts list writes per path, incremented when queued and decremented in their `finally`, deleted
//   at 0. `leaving` is cleared at the first ready, by one microtask, or by a sheet opening. `badgeShown` is the
//   field the badge was last shown for, re-drawn on a task change while the badge shows.
// - Bounds: one entry per slot, one subscription per entry, one failure toast token per entry, one ready toast, one
//   listener, one deferred `offerPending` microtask per close or save outcome. Writes are recorded only on a field whose host value is
//   known, and emptied by every restore. Nothing here sets a timer or retries, and nothing waits on a page event: a
//   ready value waits only for the editor.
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

/** What a field's `data-cms-state` says. `uploading` covers uploading and processing; `ready` waits for the editor. */
export type ShownState = SaveState | "uploading" | "ready";

/** Where a slot's task is: running, holding a ready value, or failed. */
export type TaskPhase = "running" | "ready" | "failed";

/** A task's state, read defensively: a task without one is running until it settles. */
export function taskState(task: BackgroundTask): BackgroundTaskState {
  const state = task.state;
  return state && (state.phase === "running" || state.phase === "failed" || state.phase === "ready")
    ? state
    : { phase: "running", percent: null };
}

/**
 * The one function that says what a field shows, from the state its save slot would show and the phase of the slot's
 * task (§8.3): save failed or conflict, then upload failed, then uploading or processing, then ready, then saving,
 * saved, idle.
 */
export function shownFieldState(slot: SaveState, task: TaskPhase | undefined): ShownState {
  if (slot === "failed") return "failed";
  if (task === "failed") return "failed";
  if (task === "running") return "uploading";
  if (task === "ready") return "ready";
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

const DISCARD = Symbol("cms-media-discard");
type DiscardContext = WidgetContext & { [DISCARD]?: () => void };

/** Hands a popover's Discard upload to its context. Called by `mountEditor` only. */
export function provideDiscardBackground(ctx: WidgetContext, discard: () => void): void {
  (ctx as DiscardContext)[DISCARD] = discard;
}

/**
 * Discard upload, from a widget's popover (rule 3): the field's background task goes, a running one aborted and a
 * ready value thrown away unsaved. The widget stays open. Does nothing for a context built elsewhere.
 */
export function discardBackground(ctx: WidgetContext): void {
  (ctx as DiscardContext)[DISCARD]?.();
}

// ---------- An upload as a background task ----------

const MEDIA = Symbol("cms-media");
const READY = Symbol("cms-media-ready");

/** A background task the default media widget made from an upload: the chrome caches its render on ready. */
export type MediaBackgroundTask = BackgroundTask & {
  readonly media: MediaTask;
  readonly [MEDIA]: true;
  /** The value to store, once the media is ready and it could be made. */
  readonly [READY]: { value: unknown } | undefined;
};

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
  /** The value, made once when the media is ready, so the chrome can settle a hand-over at once (`readyValue`). */
  let value: { value: unknown } | undefined;
  const task: MediaTask = startMediaTask({
    ...options,
    onState: (next) => {
      options.onState?.(next);
      if (next.phase === "aborted") return;
      if (next.phase === "ready") {
        try {
          value = { value: options.toValue(next.media) };
        } catch {
          // `done` makes it again and rejects with the error: the chrome fails the task (rule 8).
        }
        state = { phase: "ready" };
      } else state = read(next);
      for (const listener of [...listeners]) listener();
    },
  });
  const done = task.done.then((ready) => (value ? value.value : options.toValue(ready)));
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
    get [READY]() {
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The value a task made from an upload will resolve `done` with, known synchronously once it is ready; undefined
 * before, and for any other task. Lets a hand-over of a ready task settle at once (rule 1).
 */
export function readyValue(task: BackgroundTask): { value: unknown } | undefined {
  return MEDIA in task ? (task as MediaBackgroundTask)[READY] : undefined;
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
  /** The field's type: a media field's values compare through `sameMediaValue`. */
  readonly type: string;
  /** The field's label, for the Finish sheet, notes and toasts. */
  readonly label: string;
  readonly task: BackgroundTask;
  /** The value the widget started from: a ready value equal to it is no change. */
  readonly initial: unknown;
  epoch: number;
  /** Marked by the take step: the newest document taken from another editor while it ran or waited. */
  theirs?: WireDocument;
  /** The value `done` resolved with: the entry waits for the editor's word (rule 2). Set once. */
  ready?: { value: unknown };
  /** `done` rejected on its own (rule 8): failed for good, with this state. */
  broken?: Extract<BackgroundTaskState, { phase: "failed" }>;
  /** The failure toast shown for it, while it may be showing. */
  toast?: number;
  /** The phase its toast was told for (ready or failed): told once per phase, reset when it runs again. */
  told?: "ready" | "failed";
  /** Its place in the order entries became ready: a deferred ready toast names the newest. */
  readySeq?: number;
  /**
   * Handed over by its popover as it finished (rule 1): its first ready saves it as leaving. Set at hand-over; cleared
   * at that ready, or by the next microtask when the task wasn't ready at hand-over.
   */
  leaving?: boolean;
}

/** Why an entry left the pending set; the one exit, `TaskRegistryHooks.left`, hears it. */
export type TaskOutcome = "committed" | "gone" | "dropped" | "failed" | "aborted";

/** Whether `done` rejected because the task was aborted: an `AbortError`, or a media task whose state is aborted. */
function isAbort(error: unknown, task: BackgroundTask): boolean {
  if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") return true;
  return MEDIA in task && (task as MediaBackgroundTask).media.state.phase === "aborted";
}

/** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
export function entryState(entry: TaskEntry): BackgroundTaskState {
  return entry.broken ?? taskState(entry.task);
}

/** Where an entry is: holding a ready value, else what its task shows. */
export function entryPhase(entry: TaskEntry): TaskPhase {
  // A task whose state says ready is still running here until its value is known (`done`, or `readyValue`).
  if (entry.ready) return "ready";
  return entryState(entry).phase === "failed" ? "failed" : "running";
}

export interface TaskRegistryHooks {
  /** `done` resolved on the entry's current epoch, while it is still the slot's: it holds `entry.ready` now. */
  ready(entry: TaskEntry): void;
  /** The entry's state changed, or it was added or released. */
  changed(entry: TaskEntry): void;
  /** The one exit: the entry left the pending set. Called once per leave, after `changed` and the unload guard. */
  left(entry: TaskEntry, outcome: TaskOutcome): void;
}

export class TaskRegistry {
  private readonly entries = new Map<string, TaskEntry>();
  private readonly unsubscribe = new Map<TaskEntry, () => void>();
  /** The entries in the pending set (running or ready), as `sync` last saw them. */
  private readonly inSet = new Set<TaskEntry>();
  private listening = false;
  private destroyed = false;
  private readonly onUnload = (event: Event) => {
    event.preventDefault();
    // Older engines show the prompt only when `returnValue` is set; its text is never shown.
    (event as BeforeUnloadEvent).returnValue = "";
  };

  /** `broken` says what a broken task shows (`mediaServerError`) and the action that recovers it (Open). */
  constructor(
    private readonly hooks: TaskRegistryHooks,
    private readonly broken: (entry: TaskEntry) => Extract<BackgroundTaskState, { phase: "failed" }>,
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

  /** Entries whose task runs (uploading or processing). */
  running(): TaskEntry[] {
    return this.all().filter((entry) => entryPhase(entry) === "running");
  }

  /** Ready entries: a value waiting for the editor's word. */
  holding(): TaskEntry[] {
    return this.all().filter((entry) => entryPhase(entry) === "ready");
  }

  /** The pending set: running and ready entries. */
  pending(): TaskEntry[] {
    return this.all().filter((entry) => this.isPending(entry));
  }

  failed(): TaskEntry[] {
    return this.all().filter((entry) => entryPhase(entry) === "failed");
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
    this.inSet.add(entry);
    this.unsubscribe.set(entry, entry.task.subscribe?.(() => this.notify(entry)) ?? (() => {}));
    const epoch = entry.epoch;
    const current = () => entry.epoch === epoch && this.entries.get(entry.slotId) === entry;
    void Promise.resolve(entry.task.done).then(
      (value) => {
        // Settled already, at its hand-over (`settleReady`).
        if (!current() || entry.ready) return;
        entry.ready = { value };
        this.sync(entry, "failed");
        this.hooks.ready(entry);
      },
      (error: unknown) => {
        // Our own abort bumped the epoch first, so it never gets here.
        if (!current()) return;
        // An abort someone else issued (a reopened widget's Cancel upload on `ctx.background`) is still an abort: the
        // entry goes as aborted, told nothing (finding 3).
        if (isAbort(error, entry.task)) {
          entry.epoch += 1;
          this.entries.delete(entry.slotId);
          this.letGo(entry, "aborted");
          return;
        }
        // Anything else broke the task (rule 8).
        entry.broken = this.broken(entry);
        this.unsubscribe.get(entry)?.();
        this.unsubscribe.delete(entry);
        this.sync(entry, "failed");
      },
    );
    this.notify(entry);
    return entry;
  }

  /**
   * The entry's value is known before `done`'s continuation has run (`readyValue`, at a hand-over): it is ready now,
   * synchronously, and that continuation does nothing. No hook: the caller decides what the hand-over does with it.
   */
  settleReady(entry: TaskEntry, value: unknown): void {
    if (this.entries.get(entry.slotId) !== entry || entry.ready) return;
    entry.ready = { value };
    this.sync(entry, "failed");
  }

  /** The entry goes without aborting its task: its ready value was committed, found gone, or thrown away. */
  leave(entry: TaskEntry, outcome: Extract<TaskOutcome, "committed" | "gone" | "dropped">): void {
    if (this.entries.get(entry.slotId) !== entry) return;
    entry.epoch += 1;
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

  /** A page event lets go of the entry: a ready value is thrown away, anything else is aborted. */
  drop(entry: TaskEntry): void {
    if (entry.ready) this.leave(entry, "dropped");
    else this.abort(entry);
  }

  /** Drops every entry `which` accepts; returns those that were pending (running or ready), for the note. */
  dropWhere(which: (entry: TaskEntry) => boolean): TaskEntry[] {
    const gone = this.all().filter(which);
    const named = gone.filter((entry) => this.isPending(entry));
    for (const entry of gone) this.drop(entry);
    return named;
  }

  /** Re-reads the entry's state: the guard, the hook, the exit. */
  notify(entry: TaskEntry): void {
    this.sync(entry, "failed");
  }

  destroy(): void {
    this.destroyed = true;
    for (const entry of this.all()) this.drop(entry);
    this.syncUnload();
  }

  private isPending(entry: TaskEntry): boolean {
    return this.entries.get(entry.slotId) === entry && entryPhase(entry) !== "failed";
  }

  /**
   * The one place an entry enters or leaves the pending set. `outcome` is why, if it leaves now: a registered entry
   * can only leave by failing; `leave` and `abort` pass their own.
   */
  private sync(entry: TaskEntry, outcome: TaskOutcome): void {
    const was = this.inSet.has(entry);
    const now = this.isPending(entry);
    if (now) this.inSet.add(entry);
    else this.inSet.delete(entry);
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
    const wanted = !this.destroyed && this.inSet.size > 0;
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
  // A keyed last segment (`items[_key=a]`) needs its item, and so does a positional one (`gallery.2`): an index past
  // the end names nothing. Any other last segment needs only its parent.
  const last = parts.at(-1) ?? "";
  if (/^\d+$/.test(last) && read(payload, path) === undefined) return false;
  const parent = /\[_key=/.test(last) ? path : parts.slice(0, -1).join(".");
  const node = read(payload, parent);
  return typeof node === "object" && node !== null;
}
