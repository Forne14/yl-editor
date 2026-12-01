import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import { type MediaTaskOptions, type MediaTask, type MediaTaskState } from "./media-task.ts";
import type { MediaRenderer } from "./media-render.ts";
import type { SaveState } from "./session.ts";
import type { BackgroundTask, BackgroundTaskState, Widget, WidgetContext, WireDocument } from "./types.ts";
/** What a field's `data-cms-state` says. `uploading` covers uploading and processing; `ready` waits for the editor. */
export type ShownState = SaveState | "uploading" | "ready";
/** Where a slot's task is: running, holding a ready value, or failed. */
export type TaskPhase = "running" | "ready" | "failed";
/** A task's state, read defensively: a task without one is running until it settles. */
export declare function taskState(task: BackgroundTask): BackgroundTaskState;
/**
 * The one function that says what a field shows, from the state its save slot would show and the phase of the slot's
 * task (§8.3): save failed or conflict, then upload failed, then uploading or processing, then ready, then saving,
 * saved, idle.
 */
export declare function shownFieldState(slot: SaveState, task: TaskPhase | undefined): ShownState;
/**
 * Marks `widget` as the package's default media widget. The content render, `GET media` and the drop guard run only
 * when the widget registered for `media` carries this mark (ruling 5); a host widget gets `cms:change` with the value.
 */
export declare function markDefaultMediaWidget<W extends Widget>(widget: W): W;
export declare function isDefaultMediaWidget(widget: Widget | undefined): boolean;
export interface MediaOptions {
    jobTimeoutMs: number;
}
/** `mountEditor({ media })`, validated: a `jobTimeoutMs` that isn't a positive finite number is the default, with one warning. */
export declare function readMediaOptions(raw: {
    jobTimeoutMs?: unknown;
} | undefined, warn?: {
    (...data: any[]): void;
    (message?: any, ...optionalParams: any[]): void;
}): MediaOptions;
/** Hands the validated media options to widgets mounted for `ctx`. Called by `mountEditor` only. */
export declare function provideMediaOptions(ctx: WidgetContext, options: MediaOptions): void;
/** The media options `mountEditor` was given, or the defaults for a context built elsewhere. */
export declare function contextMediaOptions(ctx: WidgetContext): MediaOptions;
/** Hands a popover's Discard upload to its context. Called by `mountEditor` only. */
export declare function provideDiscardBackground(ctx: WidgetContext, discard: () => void): void;
/**
 * Discard upload, from a widget's popover (rule 3): the field's background task goes, a running one aborted and a
 * ready value thrown away unsaved. The widget stays open. Does nothing for a context built elsewhere.
 */
export declare function discardBackground(ctx: WidgetContext): void;
declare const MEDIA: unique symbol;
declare const READY: unique symbol;
/** A background task the default media widget made from an upload: the chrome caches its render on ready. */
export type MediaBackgroundTask = BackgroundTask & {
    readonly media: MediaTask;
    readonly [MEDIA]: true;
    /** The value to store, once the media is ready and it could be made. */
    readonly [READY]: {
        value: unknown;
    } | undefined;
};
export interface BackgroundMediaOptions extends Omit<MediaTaskOptions, "client"> {
    client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
    /** The value to store once the media is ready. */
    toValue(media: WireMedia): unknown;
    /** What a failed or given-up task says, and the action that recovers it (Retry, Keep waiting). */
    failure(state: Extract<MediaTaskState, {
        phase: "failed" | "gave-up";
    }>): {
        message: string;
        action?: string;
    };
}
/** Starts an upload and wraps it as a task `ctx.continueInBackground` takes. */
export declare function startBackgroundMedia(options: BackgroundMediaOptions): MediaBackgroundTask;
/**
 * The value a task made from an upload will resolve `done` with, known synchronously once it is ready; undefined
 * before, and for any other task. Lets a hand-over of a ready task settle at once (rule 1).
 */
export declare function readyValue(task: BackgroundTask): {
    value: unknown;
} | undefined;
/** The media a task made from an upload stored, once it is ready; undefined for any other task. */
export declare function readyMedia(task: BackgroundTask): WireMedia | undefined;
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
    ready?: {
        value: unknown;
    };
    /** `done` rejected on its own (rule 8): failed for good, with this state. */
    broken?: Extract<BackgroundTaskState, {
        phase: "failed";
    }>;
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
/** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
export declare function entryState(entry: TaskEntry): BackgroundTaskState;
/** Where an entry is: holding a ready value, else what its task shows. */
export declare function entryPhase(entry: TaskEntry): TaskPhase;
export interface TaskRegistryHooks {
    /** `done` resolved on the entry's current epoch, while it is still the slot's: it holds `entry.ready` now. */
    ready(entry: TaskEntry): void;
    /** The entry's state changed, or it was added or released. */
    changed(entry: TaskEntry): void;
    /** The one exit: the entry left the pending set. Called once per leave, after `changed` and the unload guard. */
    left(entry: TaskEntry, outcome: TaskOutcome): void;
}
export declare class TaskRegistry {
    private readonly hooks;
    private readonly broken;
    private readonly view;
    private readonly entries;
    private readonly unsubscribe;
    /** The entries in the pending set (running or ready), as `sync` last saw them. */
    private readonly inSet;
    private listening;
    private destroyed;
    private readonly onUnload;
    /** `broken` says what a broken task shows (`mediaServerError`) and the action that recovers it (Open). */
    constructor(hooks: TaskRegistryHooks, broken: (entry: TaskEntry) => Extract<BackgroundTaskState, {
        phase: "failed";
    }>, view?: Pick<Window, "addEventListener" | "removeEventListener"> | undefined);
    get(slotId: string): TaskEntry | undefined;
    all(): TaskEntry[];
    /** Entries whose task runs (uploading or processing). */
    running(): TaskEntry[];
    /** Ready entries: a value waiting for the editor's word. */
    holding(): TaskEntry[];
    /** The pending set: running and ready entries. */
    pending(): TaskEntry[];
    failed(): TaskEntry[];
    /** Claims the slot for `task`. A different task already there is aborted first; the same one keeps its entry. */
    start(fields: Omit<TaskEntry, "epoch">): TaskEntry;
    /**
     * The entry's value is known before `done`'s continuation has run (`readyValue`, at a hand-over): it is ready now,
     * synchronously, and that continuation does nothing. No hook: the caller decides what the hand-over does with it.
     */
    settleReady(entry: TaskEntry, value: unknown): void;
    /** The entry goes without aborting its task: its ready value was committed, found gone, or thrown away. */
    leave(entry: TaskEntry, outcome: Extract<TaskOutcome, "committed" | "gone" | "dropped">): void;
    /** Stops the task and writes nothing. Idempotent. */
    abort(entry: TaskEntry): void;
    /** A page event lets go of the entry: a ready value is thrown away, anything else is aborted. */
    drop(entry: TaskEntry): void;
    /** Drops every entry `which` accepts; returns those that were pending (running or ready), for the note. */
    dropWhere(which: (entry: TaskEntry) => boolean): TaskEntry[];
    /** Re-reads the entry's state: the guard, the hook, the exit. */
    notify(entry: TaskEntry): void;
    destroy(): void;
    private isPending;
    /**
     * The one place an entry enters or leaves the pending set. `outcome` is why, if it leaves now: a registered entry
     * can only leave by failing; `leave` and `abort` pass their own.
     */
    private sync;
    private letGo;
    private syncUnload;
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
export declare class MediaRenders {
    private readonly renderer;
    private readonly states;
    constructor(renderer: MediaRenderer);
    /** A widget opened on `field` from `value`, with nothing of the editor's on the way: the page shows `value`. */
    noteHost(field: HTMLElement, value: unknown): void;
    /** Every repaint of a media field. Each path takes a ticket, so a render still on its way never writes after it. */
    show({ field, key, path, value, clearMissing }: MediaShowRequest): void;
    private state;
}
/**
 * The paths a positional field address counts its indexes in, and their ancestors: `artists.2.photo` gives `artists`;
 * `page.rows.0.cells.1.img` gives `page`, `page.rows`, `page.rows.0`, `page.rows.0.cells`. Empty for a keyed or plain
 * path. A write to any of them can move what the index names (§6.4).
 */
export declare function positionalLists(path: string): string[];
/**
 * Whether the item a field path sits in is still in `payload`: every segment but the last resolves to an object. A path
 * of one segment always has its place. `read` is `valueAtPath`.
 */
export declare function addressExists(payload: unknown, path: string, read: (root: unknown, path: string) => unknown): boolean;
export {};
//# sourceMappingURL=media-lifecycle.d.ts.map