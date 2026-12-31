// Background tasks and the media lifecycle of the chrome: the registry `ctx.continueInBackground` hands tasks to, the
// one function that says what a field shows, the default media widget's marker and options, and the adapter that turns
// an upload (`startMediaTask`) into a background task. DOM-light and zod-free: it ships to the browser. `mount.ts` wires
// it into the save queue, the sheets and the render paths (spec docs/specs/artefacts/2026-11-media-widget.html §6.5,
// §8.3-8.6, §8.9, §8.10, §8.13; §8.13 wins over §8, which wins over §6).
//
// The rules (policy 1–8), the lifecycle table and their invariants live in the pure core, media-core.ts. This module
// is its shell's half: `TaskRegistry` turns task callbacks into core events and carries out the registry's effects
// (subscribe, unsubscribe, abort, the unload listener), handing every other effect to the mount.
//
// The one rule between core and shell (media-core.ts says it too): the core decides only from facts the shell hands it
// with the event, and those facts are read fresh at dispatch time; the shell never re-decides an effect from its own
// read. `dispatch` reads the world at every call, what each entry's task's state says included (`World.failed`: a host
// task may have no `subscribe`); everything else that asks where an entry is (`phase`, `running`, `pending`, ...) reads
// the task's state fresh too, never a copy.
//
// Invariants of the shell
// - One step at a time owns the state: `dispatch` stores the step's state before it carries out any effect, so an
//   effect that dispatches again (a commit closing a popover, an open committing the one before) steps from the
//   newest state.
// - Effects never read the state after their step: the same step may have released their entry. `dispatch` resolves
//   what the mount needs from each effect itself before it carries out any of them (`remember`: the media its task
//   stored), while every task the step names is still held. `tellFailed` carries the failure the core decided from (a
//   broken entry's is `broken(entry)`): it is never re-read or dropped.
// - Host code runs before the registry changes under it: a `closePopover` is carried out while its entry is still
//   registered (the widget's `destroy()` may read `ctx.background` or hand the same task back, an orphan check that
//   finds it the slot's), and only then does `dispatch` step `saveAfterClose` for it. Bound: one per `closePopover`;
//   `saveAfterClose` never emits another.
// - Commits belong to their dispatch: `dispatch` returns the settling of the `commit` effects it carried out itself,
//   plus those of the `saveAfterClose` a `closePopover` of its own continued, never those of a dispatch any other
//   effect started (Save and finish waits for its own saves only). Nothing of them is kept once it returns.
// - Claims and releases are per entry, never per task: one task may be handed over on two slots, and each entry claims
//   it on its own. A task object keeps one id for life (`taskIds`, weak). `tasks` holds a task while any registered
//   entry claims it, plus the one task a hand-over or orphan check is deciding about; a `release` lets it go only when
//   no other registered entry claims it, and the outermost dispatch lets go of any nothing claims. `subscriptions` is
//   keyed by entry id: one subscription per claim, ended at that entry's `unsubscribe` or `release`, whichever comes
//   first, and never by another entry's. A `done` continuation is one per claim and dispatches with the entry id it
//   was claimed with: the core ignores an id no longer registered (the continuation token). Nothing else here is keyed
//   by task id (`remember` and `abort` only read `tasks`).
// - A release unsubscribes before it aborts: an aborted task is told nothing, even when its `abort()` notifies its
//   listeners synchronously. Deliberate divergence from main, whose `abort` called `task.abort()` first and so heard
//   a synchronous notification (ruled on #64, 2026-12-02).
// - Each effect is carried out on its own: a host callback that throws (`abort()`, `subscribe`, a mount effect) never
//   keeps a later effect of the same step from being carried out (a hand-over whose old task's `abort()` throws still
//   claims the new entry). The first error is rethrown once every effect is carried out and the step's held tasks are
//   swept, so the caller still sees it, as on main. A `closePopover` that throws is not followed by its
//   `saveAfterClose`: nothing is saved behind a popover whose close failed; the entry stays ready for the editor.
// - Each host task call on its own: an effect that calls a host task twice (`claim`: follow `done`, then `subscribe`;
//   `release`: unsubscribe, then `abort()`) makes each call in its own guard (`hostCall`), so a throw of the first
//   never skips the second, and the `tasks` cleanup between them always runs. A release whose unsubscribe throws
//   still aborts: a stopped task never keeps running unowned (PR #67 review round 5, finding 1). The unsubscribe
//   helper forgets the subscription before the host's call runs, so a throwing one is never called twice.
// - A host task's throw never breaks the mount's own flow: a dispatch given `report` (the mount's `lifecycleStep`:
//   Stop and finish, Done, destroy(), refresh(), Discard, Restore, the toasts) hands each throw of a host task's
//   `done`, `subscribe`, unsubscribe or `abort()` to it, once per throw, and returns its effects and commits as
//   usual; only a throw of the mount's own effects is rethrown. The host-facing paths (`handOver`, `orphan`:
//   `continueInBackground`) pass no `report` and keep the rethrow of the first error once every effect is carried
//   out, as ruled. On main such a throw broke the mount paths (PR #67 review round 4).
// - Steps a task starts itself (`done` settling: taskDone, taskFailed; its notification: taskState) have nobody to
//   rethrow to: they dispatch with the registry's `report` hook and hand it whatever their dispatch still throws (a
//   mount effect, the world read) too (`fromTask`), so nothing becomes an unhandled rejection or throws into the
//   host's notify loop (round 5, finding 2). Bound: one report per throw; nothing is retried.
// - Facts are read only by the events that read them: `busy` and `gone` are computed only when `readsAddresses`
//   says the event reads them, still at dispatch time (a task's progress reads no save slot).
// - The unload listener is on exactly while the core's `guard` is: added and removed only by `guard` effects, never
//   after destroy().
// - Bounds: one subscription and one `done` continuation per claim, one listener. Nothing here sets a timer or retries.
// - What a media field shows on the page (`MediaRenders`): see its own invariants below.
//
// MediaRenders invariants
// - `lastWritten` moves only when a write lands or the writes are given back, never when a render is asked for. Every
//   repaint of a media field goes through `MediaRenders.show`, and every call there takes a ticket.
// - Back to the host's value gives the recorded writes back (`renderer.restore`): no lookup, no render.
// - Writes are recorded only on a field whose host value is known, and emptied by every restore.
import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import {
  initialCore,
  phaseOf,
  readsAddresses,
  step,
  type CoreEffect,
  type CoreEntry,
  type CoreEvent,
  type CoreState,
  type FailedState,
  type TaskPhase,
  type World,
} from "./media-core.ts";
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

/**
 * What a field's save slot and task make its `data-cms-state`. `uploading` covers uploading and processing; `ready` waits
 * for the editor. One value isn't here: a marked field at rest (`idle` or `saved`) shows `unready` (#102), which the
 * mount's `showField` decides.
 */
export type ShownState = SaveState | "uploading" | "ready";

export { positionalLists, type TaskPhase } from "./media-core.ts";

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

// ---------- The registry: the core's shell ----------

/** A slot's background task, as the core holds it. */
export type TaskEntry = CoreEntry;

/** A core event, as the shell hands it over: the registry adds the world. */
export type LifecycleInput = CoreEvent extends infer E ? (E extends unknown ? Omit<E, "world"> : never) : never;

/** The registry's own effects: subscriptions, aborts and the unload listener. */
type RegistryEffect = Extract<CoreEffect, { kind: "claim" | "release" | "unsubscribe" | "abort" | "guard" }>;

/**
 * The effects the mount carries out: every effect but the registry's own, with what the mount needs resolved by the
 * registry before the step's effects are carried out (the same step may release their entry).
 */
export type MountEffect =
  | Exclude<CoreEffect, RegistryEffect | { kind: "tellFailed" | "remember" }>
  | { kind: "tellFailed"; id: number; state: Extract<BackgroundTaskState, { phase: "failed" }> }
  | { kind: "remember"; key: string; media: WireMedia };

/** One dispatch: the core's effects, and the settling of the commits it carried out itself. */
export interface Dispatched {
  effects: CoreEffect[];
  commits: Promise<void>[];
}

/** The fields of a hand-over the mount knows; the registry adds the task's id, state and ready value. */
export interface HandOver {
  slotId: string;
  key: string;
  path: string;
  fieldType: string;
  label: string;
  initial: unknown;
  theirs?: WireDocument;
}

export interface TaskRegistryHooks {
  /**
   * The mount's facts outside the lifecycle at this moment (the registry adds what each task's state says).
   * `claiming` is a slot a hand-over is about to claim. `addresses` says whether the event reads `busy` and `gone`
   * (`readsAddresses`): when it doesn't, they are left empty, unread.
   */
  world(
    entries: readonly TaskEntry[],
    claiming: { slotId: string; key: string; path: string } | undefined,
    addresses: boolean,
  ): Omit<World, "failed">;
  /** A lifecycle effect for the mount to carry out, in order; a `commit` returns its settling. */
  effect(effect: MountEffect): Promise<void> | void;
  /**
   * Where a host task's throw goes on a step nobody waits on: the steps a task starts itself (its `done` settling, its
   * notification). Called once per throw.
   */
  report(error: unknown, source?: "task" | "mount"): void;
}

/** Whether `done` rejected because the task was aborted: an `AbortError`, or a media task whose state is aborted. */
function isAbort(error: unknown, task: BackgroundTask): boolean {
  if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") return true;
  return MEDIA in task && (task as MediaBackgroundTask).media.state.phase === "aborted";
}

/** What a task's state says now, when it says failed. */
function failureOf(task: BackgroundTask): FailedState | undefined {
  const state = taskState(task);
  return state.phase === "failed" ? state : undefined;
}

export class TaskRegistry {
  private state: CoreState = initialCore;
  /** The tasks entries claim, by task id (one task may be claimed by several entries), plus the one a dispatch is deciding about. */
  private readonly tasks = new Map<number, BackgroundTask>();
  private readonly taskIds = new WeakMap<BackgroundTask, number>();
  private nextTaskId = 1;
  /** Each claimed entry's subscription, by entry id: an entry's release never ends another's. */
  private readonly subscriptions = new Map<number, () => void>();
  private listening = false;
  /** Dispatches in progress: an effect may dispatch again. */
  private depth = 0;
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
    return this.state.entries.find((entry) => entry.slotId === slotId);
  }

  all(): TaskEntry[] {
    return [...this.state.entries];
  }

  /** Where an entry is now: its task's state is read fresh, never from a copy the core kept. */
  phase(entry: TaskEntry): TaskPhase {
    return phaseOf(entry, this.failure(entry) !== undefined);
  }

  /** Entries whose task runs (uploading or processing). */
  running(): TaskEntry[] {
    return this.all().filter((entry) => this.phase(entry) === "running");
  }

  /** Ready entries: a value waiting for the editor's word. */
  holding(): TaskEntry[] {
    return this.all().filter((entry) => this.phase(entry) === "ready");
  }

  /** The pending set: running and ready entries. */
  pending(): TaskEntry[] {
    return this.all().filter((entry) => this.phase(entry) !== "failed");
  }

  failed(): TaskEntry[] {
    return this.all().filter((entry) => this.phase(entry) === "failed");
  }

  /** The task an entry claims. */
  task(entry: TaskEntry): BackgroundTask | undefined {
    return this.tasks.get(entry.taskId);
  }

  /** What an entry's task's state says now, when it says failed; undefined for a broken entry (failed by itself). */
  private failure(entry: TaskEntry): FailedState | undefined {
    if (entry.broken) return undefined;
    const task = this.task(entry);
    return task ? failureOf(task) : undefined;
  }

  /** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
  stateOf(entry: TaskEntry): BackgroundTaskState {
    if (entry.broken) return this.broken(entry);
    const task = this.task(entry);
    return task ? taskState(task) : { phase: "running", percent: null };
  }

  /** The values tasks already know synchronously (`readyValue`): what settles a leaving entry before a sheet builds. */
  known(): { id: number; value: unknown }[] {
    return this.state.entries.flatMap((entry) => {
      const task = this.task(entry);
      const value = task ? readyValue(task) : undefined;
      return value ? [{ id: entry.id, value: value.value }] : [];
    });
  }

  /** `continueInBackground`: claims the slot for `task` (rule 1), or keeps its entry when it is the same task. */
  handOver(task: BackgroundTask, fields: HandOver): Dispatched {
    const taskId = this.hold(task);
    const known = readyValue(task);
    const failed = failureOf(task);
    return this.dispatch(
      { type: "handOver", ...fields, taskId, ...(failed ? { failed } : {}), ...(known ? { known } : {}) },
      fields,
    );
  }

  /** A task handed over to a popover already closed (or a destroyed mount): aborted unless it is the slot's own. */
  orphan(slotId: string, task: BackgroundTask): Dispatched {
    return this.dispatch({ type: "orphan", slotId, taskId: this.hold(task) });
  }

  /**
   * Steps the core with the world as it is now (the mount's facts, and what every entry's task's state says, read
   * here), then carries out the effects in order.
   */
  dispatch(
    input: LifecycleInput,
    claiming?: { slotId: string; key: string; path: string },
    report?: (error: unknown) => void,
  ): Dispatched {
    const failed = new Map<number, FailedState>();
    for (const entry of this.state.entries) {
      const failure = this.failure(entry);
      if (failure) failed.set(entry.id, failure);
    }
    const world: World = {
      ...this.hooks.world(this.state.entries, claiming, readsAddresses(input.type)),
      failed,
    };
    const { state, effects } = step(this.state, { ...input, world } as CoreEvent);
    this.state = state;
    // Resolved before any is carried out: every task the step names is still held.
    const resolved = effects.map((effect) => this.resolve(effect));
    const commits: Promise<void>[] = [];
    /** The first error of this step's effects: rethrown once all of them are carried out. */
    let thrown: { error: unknown } | undefined;
    // A mount-originated step reports each host task's throw and carries on; any other caller gets the first rethrown.
    const hostThrew = (error: unknown) => {
      if (report) report(error);
      else thrown ??= { error };
    };
    this.depth += 1;
    for (const effect of resolved) {
      if (!effect) continue;
      // Each effect on its own: a host callback that throws never stops a later claim, release or guard.
      try {
        const settled = this.carryOut(effect, hostThrew);
        if (effect.kind === "commit") commits.push(settled ?? Promise.resolve());
      } catch (error) {
        // The mount's own effects (host task calls went to `hostThrew`): always rethrown.
        thrown ??= { error };
        continue;
      }
      // The Save that closed the popover goes on from the facts after the close, as part of this dispatch. Bound:
      // once per `closePopover` carried out, and `saveAfterClose` never closes a popover again.
      if (effect.kind === "closePopover") {
        try {
          commits.push(...this.dispatch({ type: "saveAfterClose", id: effect.id }, undefined, report).commits);
        } catch (error) {
          thrown ??= { error };
        }
      }
    }
    this.depth -= 1;
    // Once the outermost step is carried out, a task nothing claims is not held.
    if (this.depth === 0) {
      for (const [taskId] of this.tasks) {
        if (!this.claimed(taskId)) this.tasks.delete(taskId);
      }
    }
    if (thrown) throw thrown.error;
    return { effects, commits };
  }

  /**
   * A step the task starts itself (its `done` settled, its notification): nobody waits on it, so every throw of it goes
   * to `report`, never into a rejected promise nobody handles or into the host's notify loop.
   */
  private fromTask(input: LifecycleInput): void {
    try {
      this.dispatch(input, undefined, this.hooks.report);
    } catch (error) {
      // Host task throws went to `report` inside the dispatch: what reaches here is the mount's own code.
      this.hooks.report(error, "mount");
    }
  }

  /** One host task call: its throw goes to `threw`, so it never keeps the next call from running. */
  private hostCall(threw: (error: unknown) => void, call: () => void): void {
    try {
      call();
    } catch (error) {
      threw(error);
    }
  }

  /** Whether a registered entry claims the task. */
  private claimed(taskId: number): boolean {
    return this.state.entries.some((entry) => entry.taskId === taskId);
  }

  /** What the mount needs from an effect, from the effect itself; undefined when there is nothing to carry out. */
  private resolve(effect: CoreEffect): RegistryEffect | MountEffect | undefined {
    switch (effect.kind) {
      case "tellFailed":
        // The failure the core decided from; a broken entry's is what a broken task shows. Never re-read or dropped.
        return { kind: "tellFailed", id: effect.id, state: effect.state ?? this.broken(effect.entry) };
      case "remember": {
        const task = this.tasks.get(effect.taskId);
        const media = task ? readyMedia(task) : undefined;
        return media ? { kind: "remember", key: effect.key, media } : undefined;
      }
      default:
        return effect;
    }
  }

  private hold(task: BackgroundTask): number {
    let taskId = this.taskIds.get(task);
    if (taskId === undefined) {
      taskId = this.nextTaskId;
      this.nextTaskId += 1;
      this.taskIds.set(task, taskId);
    }
    this.tasks.set(taskId, task);
    return taskId;
  }

  /** Carries out one effect; each host task call in it hands its throw to `hostThrew`, and the next call still runs. */
  private carryOut(effect: RegistryEffect | MountEffect, hostThrew: (error: unknown) => void): Promise<void> | void {
    switch (effect.kind) {
      case "claim": {
        const task = this.tasks.get(effect.taskId);
        // A nested step earlier in this dispatch may have released the entry already: nothing is left to follow.
        if (!task || !this.state.entries.some((entry) => entry.id === effect.id)) return;
        const { id } = effect;
        // `done` is followed first: a host `subscribe` that throws can't leave the entry unfollowed, and a `done` that
        // throws can't leave it unsubscribed.
        this.hostCall(hostThrew, () => {
          void Promise.resolve(task.done).then(
            (value) => this.fromTask({ type: "taskDone", id, value }),
            (error: unknown) => this.fromTask({ type: "taskFailed", id, abort: isAbort(error, task) }),
          );
        });
        this.hostCall(hostThrew, () => {
          this.subscriptions.set(id, task.subscribe?.(() => this.fromTask({ type: "taskState", id })) ?? (() => {}));
        });
        return;
      }
      case "unsubscribe":
        this.hostCall(hostThrew, () => this.unsubscribe(effect.id));
        return;
      case "release": {
        const task = this.tasks.get(effect.taskId);
        // Unsubscribed before it is aborted: an aborted task is told nothing (ruling 3, a divergence from main). An
        // unsubscribe that throws never skips the abort: a stopped task never keeps running unowned.
        this.hostCall(hostThrew, () => this.unsubscribe(effect.id));
        // Another entry may still claim the same task: it keeps it.
        if (!this.claimed(effect.taskId)) this.tasks.delete(effect.taskId);
        if (effect.abort && task) this.hostCall(hostThrew, () => task.abort());
        return;
      }
      case "abort": {
        const task = this.tasks.get(effect.taskId);
        if (task) this.hostCall(hostThrew, () => task.abort());
        return;
      }
      case "guard":
        if (effect.on === this.listening || !this.view) return;
        this.listening = effect.on;
        if (effect.on) this.view.addEventListener("beforeunload", this.onUnload);
        else this.view.removeEventListener("beforeunload", this.onUnload);
        return;
      default:
        return this.hooks.effect(effect);
    }
  }

  /** Ends one entry's subscription, forgotten before the host's call runs; another entry's is untouched. */
  private unsubscribe(id: number): void {
    const end = this.subscriptions.get(id);
    this.subscriptions.delete(id);
    end?.();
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
