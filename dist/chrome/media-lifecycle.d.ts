import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import { type CoreEffect, type CoreEntry, type CoreEvent, type TaskPhase, type World } from "./media-core.ts";
import { type MediaTaskOptions, type MediaTask, type MediaTaskState } from "./media-task.ts";
import type { MediaRenderer } from "./media-render.ts";
import type { SaveState } from "./session.ts";
import type { BackgroundTask, BackgroundTaskState, Widget, WidgetContext, WireDocument } from "./types.ts";
/**
 * What a field's save slot and task make its `data-cms-state`. `uploading` covers uploading and processing; `ready` waits
 * for the editor. One value isn't here: a marked field at rest (`idle` or `saved`) shows `unready` (#102), which the
 * mount's `showField` decides.
 */
export type ShownState = SaveState | "uploading" | "ready";
export { positionalLists, type TaskPhase } from "./media-core.ts";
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
/** A slot's background task, as the core holds it. */
export type TaskEntry = CoreEntry;
/** A core event, as the shell hands it over: the registry adds the world. */
export type LifecycleInput = CoreEvent extends infer E ? (E extends unknown ? Omit<E, "world"> : never) : never;
/** The registry's own effects: subscriptions, aborts and the unload listener. */
type RegistryEffect = Extract<CoreEffect, {
    kind: "claim" | "release" | "unsubscribe" | "abort" | "guard";
}>;
/**
 * The effects the mount carries out: every effect but the registry's own, with what the mount needs resolved by the
 * registry before the step's effects are carried out (the same step may release their entry).
 */
export type MountEffect = Exclude<CoreEffect, RegistryEffect | {
    kind: "tellFailed" | "remember";
}> | {
    kind: "tellFailed";
    id: number;
    state: Extract<BackgroundTaskState, {
        phase: "failed";
    }>;
} | {
    kind: "remember";
    key: string;
    media: WireMedia;
};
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
    world(entries: readonly TaskEntry[], claiming: {
        slotId: string;
        key: string;
        path: string;
    } | undefined, addresses: boolean): Omit<World, "failed">;
    /** A lifecycle effect for the mount to carry out, in order; a `commit` returns its settling. */
    effect(effect: MountEffect): Promise<void> | void;
    /**
     * Where a host task's throw goes on a step nobody waits on: the steps a task starts itself (its `done` settling, its
     * notification). Called once per throw.
     */
    report(error: unknown, source?: "task" | "mount"): void;
}
export declare class TaskRegistry {
    private readonly hooks;
    private readonly broken;
    private readonly view;
    private state;
    /** The tasks entries claim, by task id (one task may be claimed by several entries), plus the one a dispatch is deciding about. */
    private readonly tasks;
    private readonly taskIds;
    private nextTaskId;
    /** Each claimed entry's subscription, by entry id: an entry's release never ends another's. */
    private readonly subscriptions;
    private listening;
    /** Dispatches in progress: an effect may dispatch again. */
    private depth;
    private readonly onUnload;
    /** `broken` says what a broken task shows (`mediaServerError`) and the action that recovers it (Open). */
    constructor(hooks: TaskRegistryHooks, broken: (entry: TaskEntry) => Extract<BackgroundTaskState, {
        phase: "failed";
    }>, view?: Pick<Window, "addEventListener" | "removeEventListener"> | undefined);
    get(slotId: string): TaskEntry | undefined;
    all(): TaskEntry[];
    /** Where an entry is now: its task's state is read fresh, never from a copy the core kept. */
    phase(entry: TaskEntry): TaskPhase;
    /** Entries whose task runs (uploading or processing). */
    running(): TaskEntry[];
    /** Ready entries: a value waiting for the editor's word. */
    holding(): TaskEntry[];
    /** The pending set: running and ready entries. */
    pending(): TaskEntry[];
    failed(): TaskEntry[];
    /** The task an entry claims. */
    task(entry: TaskEntry): BackgroundTask | undefined;
    /** What an entry's task's state says now, when it says failed; undefined for a broken entry (failed by itself). */
    private failure;
    /** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
    stateOf(entry: TaskEntry): BackgroundTaskState;
    /** The values tasks already know synchronously (`readyValue`): what settles a leaving entry before a sheet builds. */
    known(): {
        id: number;
        value: unknown;
    }[];
    /** `continueInBackground`: claims the slot for `task` (rule 1), or keeps its entry when it is the same task. */
    handOver(task: BackgroundTask, fields: HandOver): Dispatched;
    /** A task handed over to a popover already closed (or a destroyed mount): aborted unless it is the slot's own. */
    orphan(slotId: string, task: BackgroundTask): Dispatched;
    /**
     * Steps the core with the world as it is now (the mount's facts, and what every entry's task's state says, read
     * here), then carries out the effects in order.
     */
    dispatch(input: LifecycleInput, claiming?: {
        slotId: string;
        key: string;
        path: string;
    }, report?: (error: unknown) => void): Dispatched;
    /**
     * A step the task starts itself (its `done` settled, its notification): nobody waits on it, so every throw of it goes
     * to `report`, never into a rejected promise nobody handles or into the host's notify loop.
     */
    private fromTask;
    /** One host task call: its throw goes to `threw`, so it never keeps the next call from running. */
    private hostCall;
    /** Whether a registered entry claims the task. */
    private claimed;
    /** What the mount needs from an effect, from the effect itself; undefined when there is nothing to carry out. */
    private resolve;
    private hold;
    /** Carries out one effect; each host task call in it hands its throw to `hostThrew`, and the next call still runs. */
    private carryOut;
    /** Ends one entry's subscription, forgotten before the host's call runs; another entry's is untouched. */
    private unsubscribe;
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
 * Whether the item a field path sits in is still in `payload`: every segment but the last resolves to an object. A path
 * of one segment always has its place. `read` is `valueAtPath`.
 */
export declare function addressExists(payload: unknown, path: string, read: (root: unknown, path: string) => unknown): boolean;
//# sourceMappingURL=media-lifecycle.d.ts.map