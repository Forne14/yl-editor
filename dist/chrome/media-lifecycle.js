import { initialCore, phaseOf, readsAddresses, step, } from "./media-core.js";
import { DEFAULT_JOB_TIMEOUT_MS, startMediaTask, } from "./media-task.js";
import { sameMediaValue } from "./media-value.js";
export { positionalLists } from "./media-core.js";
/** A task's state, read defensively: a task without one is running until it settles. */
export function taskState(task) {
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
export function shownFieldState(slot, task) {
    if (slot === "failed")
        return "failed";
    if (task === "failed")
        return "failed";
    if (task === "running")
        return "uploading";
    if (task === "ready")
        return "ready";
    return slot;
}
// ---------- The default media widget's marker and options ----------
const DEFAULT_MEDIA = new WeakSet();
/**
 * Marks `widget` as the package's default media widget. The content render, `GET media` and the drop guard run only
 * when the widget registered for `media` carries this mark (ruling 5); a host widget gets `cms:change` with the value.
 */
export function markDefaultMediaWidget(widget) {
    DEFAULT_MEDIA.add(widget);
    return widget;
}
export function isDefaultMediaWidget(widget) {
    return widget !== undefined && DEFAULT_MEDIA.has(widget);
}
/** `mountEditor({ media })`, validated: a `jobTimeoutMs` that isn't a positive finite number is the default, with one warning. */
export function readMediaOptions(raw, warn = console.warn) {
    const value = raw?.jobTimeoutMs;
    if (value === undefined)
        return { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
    if (typeof value === "number" && Number.isFinite(value) && value > 0)
        return { jobTimeoutMs: value };
    warn(`[yl-editor] mountEditor({ media: { jobTimeoutMs } }) must be a positive finite number of milliseconds; got ${String(value)}. Using ${DEFAULT_JOB_TIMEOUT_MS}. See docs/chrome.md → Media fields.`);
    return { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
}
const OPTIONS = Symbol("cms-media-options");
/** Hands the validated media options to widgets mounted for `ctx`. Called by `mountEditor` only. */
export function provideMediaOptions(ctx, options) {
    ctx[OPTIONS] = options;
}
/** The media options `mountEditor` was given, or the defaults for a context built elsewhere. */
export function contextMediaOptions(ctx) {
    return ctx[OPTIONS] ?? { jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS };
}
const DISCARD = Symbol("cms-media-discard");
/** Hands a popover's Discard upload to its context. Called by `mountEditor` only. */
export function provideDiscardBackground(ctx, discard) {
    ctx[DISCARD] = discard;
}
/**
 * Discard upload, from a widget's popover (rule 3): the field's background task goes, a running one aborted and a
 * ready value thrown away unsaved. The widget stays open. Does nothing for a context built elsewhere.
 */
export function discardBackground(ctx) {
    ctx[DISCARD]?.();
}
// ---------- An upload as a background task ----------
const MEDIA = Symbol("cms-media");
const READY = Symbol("cms-media-ready");
/** The upload percentage the field and the Finish sheet show: floored, 0..100, never 100 before every byte is sent. */
function percentOf(state) {
    if (state.phase === "uploading") {
        if (state.total === null || !Number.isFinite(state.total) || state.total <= 0)
            return null;
        return Math.min(99, Math.max(0, Math.floor((state.loaded / state.total) * 100)));
    }
    return state.phase === "finishing" || state.phase === "processing" || state.phase === "ready" ? 100 : null;
}
/** Starts an upload and wraps it as a task `ctx.continueInBackground` takes. */
export function startBackgroundMedia(options) {
    const listeners = new Set();
    let state = { phase: "running", percent: null };
    const read = (next) => {
        if (next.phase === "failed" || next.phase === "gave-up") {
            const { message, action } = options.failure(next);
            // Called later, from the toast or the popover: `task` is set by then.
            const run = next.phase === "failed" ? () => task.retry() : () => task.keepWaiting();
            return { phase: "failed", message, ...(action !== undefined ? { action: { label: action, run } } : {}) };
        }
        return { phase: "running", percent: percentOf(next) };
    };
    /** The value, made once when the media is ready, so the chrome can settle a hand-over at once (`readyValue`). */
    let value;
    const task = startMediaTask({
        ...options,
        onState: (next) => {
            options.onState?.(next);
            if (next.phase === "aborted")
                return;
            if (next.phase === "ready") {
                try {
                    value = { value: options.toValue(next.media) };
                }
                catch {
                    // `done` makes it again and rejects with the error: the chrome fails the task (rule 8).
                }
                state = { phase: "ready" };
            }
            else
                state = read(next);
            for (const listener of [...listeners])
                listener();
        },
    });
    const done = task.done.then((ready) => (value ? value.value : options.toValue(ready)));
    // An abort nobody awaits is not an unhandled rejection; a caller awaiting `done` still sees it.
    done.catch(() => { });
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
export function readyValue(task) {
    return MEDIA in task ? task[READY] : undefined;
}
/** The media a task made from an upload stored, once it is ready; undefined for any other task. */
export function readyMedia(task) {
    if (!(MEDIA in task))
        return undefined;
    const state = task.media.state;
    return state.phase === "ready" ? state.media : undefined;
}
/** Whether `done` rejected because the task was aborted: an `AbortError`, or a media task whose state is aborted. */
function isAbort(error, task) {
    if (typeof error === "object" && error !== null && error.name === "AbortError")
        return true;
    return MEDIA in task && task.media.state.phase === "aborted";
}
/** What a task's state says now, when it says failed. */
function failureOf(task) {
    const state = taskState(task);
    return state.phase === "failed" ? state : undefined;
}
export class TaskRegistry {
    hooks;
    broken;
    view;
    state = initialCore;
    /** The tasks entries claim, by task id (one task may be claimed by several entries), plus the one a dispatch is deciding about. */
    tasks = new Map();
    taskIds = new WeakMap();
    nextTaskId = 1;
    /** Each claimed entry's subscription, by entry id: an entry's release never ends another's. */
    subscriptions = new Map();
    listening = false;
    /** Dispatches in progress: an effect may dispatch again. */
    depth = 0;
    onUnload = (event) => {
        event.preventDefault();
        // Older engines show the prompt only when `returnValue` is set; its text is never shown.
        event.returnValue = "";
    };
    /** `broken` says what a broken task shows (`mediaServerError`) and the action that recovers it (Open). */
    constructor(hooks, broken, view = typeof window ===
        "undefined"
        ? undefined
        : window) {
        this.hooks = hooks;
        this.broken = broken;
        this.view = view;
    }
    get(slotId) {
        return this.state.entries.find((entry) => entry.slotId === slotId);
    }
    all() {
        return [...this.state.entries];
    }
    /** Where an entry is now: its task's state is read fresh, never from a copy the core kept. */
    phase(entry) {
        return phaseOf(entry, this.failure(entry) !== undefined);
    }
    /** Entries whose task runs (uploading or processing). */
    running() {
        return this.all().filter((entry) => this.phase(entry) === "running");
    }
    /** Ready entries: a value waiting for the editor's word. */
    holding() {
        return this.all().filter((entry) => this.phase(entry) === "ready");
    }
    /** The pending set: running and ready entries. */
    pending() {
        return this.all().filter((entry) => this.phase(entry) !== "failed");
    }
    failed() {
        return this.all().filter((entry) => this.phase(entry) === "failed");
    }
    /** The task an entry claims. */
    task(entry) {
        return this.tasks.get(entry.taskId);
    }
    /** What an entry's task's state says now, when it says failed; undefined for a broken entry (failed by itself). */
    failure(entry) {
        if (entry.broken)
            return undefined;
        const task = this.task(entry);
        return task ? failureOf(task) : undefined;
    }
    /** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
    stateOf(entry) {
        if (entry.broken)
            return this.broken(entry);
        const task = this.task(entry);
        return task ? taskState(task) : { phase: "running", percent: null };
    }
    /** The values tasks already know synchronously (`readyValue`): what settles a leaving entry before a sheet builds. */
    known() {
        return this.state.entries.flatMap((entry) => {
            const task = this.task(entry);
            const value = task ? readyValue(task) : undefined;
            return value ? [{ id: entry.id, value: value.value }] : [];
        });
    }
    /** `continueInBackground`: claims the slot for `task` (rule 1), or keeps its entry when it is the same task. */
    handOver(task, fields) {
        const taskId = this.hold(task);
        const known = readyValue(task);
        const failed = failureOf(task);
        return this.dispatch({ type: "handOver", ...fields, taskId, ...(failed ? { failed } : {}), ...(known ? { known } : {}) }, fields);
    }
    /** A task handed over to a popover already closed (or a destroyed mount): aborted unless it is the slot's own. */
    orphan(slotId, task) {
        return this.dispatch({ type: "orphan", slotId, taskId: this.hold(task) });
    }
    /**
     * Steps the core with the world as it is now (the mount's facts, and what every entry's task's state says, read
     * here), then carries out the effects in order.
     */
    dispatch(input, claiming, report) {
        const failed = new Map();
        for (const entry of this.state.entries) {
            const failure = this.failure(entry);
            if (failure)
                failed.set(entry.id, failure);
        }
        const world = {
            ...this.hooks.world(this.state.entries, claiming, readsAddresses(input.type)),
            failed,
        };
        const { state, effects } = step(this.state, { ...input, world });
        this.state = state;
        // Resolved before any is carried out: every task the step names is still held.
        const resolved = effects.map((effect) => this.resolve(effect));
        const commits = [];
        /** The first error of this step's effects: rethrown once all of them are carried out. */
        let thrown;
        // A mount-originated step reports each host task's throw and carries on; any other caller gets the first rethrown.
        const hostThrew = (error) => {
            if (report)
                report(error);
            else
                thrown ??= { error };
        };
        this.depth += 1;
        for (const effect of resolved) {
            if (!effect)
                continue;
            // Each effect on its own: a host callback that throws never stops a later claim, release or guard.
            try {
                const settled = this.carryOut(effect, hostThrew);
                if (effect.kind === "commit")
                    commits.push(settled ?? Promise.resolve());
            }
            catch (error) {
                // The mount's own effects (host task calls went to `hostThrew`): always rethrown.
                thrown ??= { error };
                continue;
            }
            // The Save that closed the popover goes on from the facts after the close, as part of this dispatch. Bound:
            // once per `closePopover` carried out, and `saveAfterClose` never closes a popover again.
            if (effect.kind === "closePopover") {
                try {
                    commits.push(...this.dispatch({ type: "saveAfterClose", id: effect.id }, undefined, report).commits);
                }
                catch (error) {
                    thrown ??= { error };
                }
            }
        }
        this.depth -= 1;
        // Once the outermost step is carried out, a task nothing claims is not held.
        if (this.depth === 0) {
            for (const [taskId] of this.tasks) {
                if (!this.claimed(taskId))
                    this.tasks.delete(taskId);
            }
        }
        if (thrown)
            throw thrown.error;
        return { effects, commits };
    }
    /**
     * A step the task starts itself (its `done` settled, its notification): nobody waits on it, so every throw of it goes
     * to `report`, never into a rejected promise nobody handles or into the host's notify loop.
     */
    fromTask(input) {
        try {
            this.dispatch(input, undefined, this.hooks.report);
        }
        catch (error) {
            // Host task throws went to `report` inside the dispatch: what reaches here is the mount's own code.
            this.hooks.report(error, "mount");
        }
    }
    /** One host task call: its throw goes to `threw`, so it never keeps the next call from running. */
    hostCall(threw, call) {
        try {
            call();
        }
        catch (error) {
            threw(error);
        }
    }
    /** Whether a registered entry claims the task. */
    claimed(taskId) {
        return this.state.entries.some((entry) => entry.taskId === taskId);
    }
    /** What the mount needs from an effect, from the effect itself; undefined when there is nothing to carry out. */
    resolve(effect) {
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
    hold(task) {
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
    carryOut(effect, hostThrew) {
        switch (effect.kind) {
            case "claim": {
                const task = this.tasks.get(effect.taskId);
                // A nested step earlier in this dispatch may have released the entry already: nothing is left to follow.
                if (!task || !this.state.entries.some((entry) => entry.id === effect.id))
                    return;
                const { id } = effect;
                // `done` is followed first: a host `subscribe` that throws can't leave the entry unfollowed, and a `done` that
                // throws can't leave it unsubscribed.
                this.hostCall(hostThrew, () => {
                    void Promise.resolve(task.done).then((value) => this.fromTask({ type: "taskDone", id, value }), (error) => this.fromTask({ type: "taskFailed", id, abort: isAbort(error, task) }));
                });
                this.hostCall(hostThrew, () => {
                    this.subscriptions.set(id, task.subscribe?.(() => this.fromTask({ type: "taskState", id })) ?? (() => { }));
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
                if (!this.claimed(effect.taskId))
                    this.tasks.delete(effect.taskId);
                if (effect.abort && task)
                    this.hostCall(hostThrew, () => task.abort());
                return;
            }
            case "abort": {
                const task = this.tasks.get(effect.taskId);
                if (task)
                    this.hostCall(hostThrew, () => task.abort());
                return;
            }
            case "guard":
                if (effect.on === this.listening || !this.view)
                    return;
                this.listening = effect.on;
                if (effect.on)
                    this.view.addEventListener("beforeunload", this.onUnload);
                else
                    this.view.removeEventListener("beforeunload", this.onUnload);
                return;
            default:
                return this.hooks.effect(effect);
        }
    }
    /** Ends one entry's subscription, forgotten before the host's call runs; another entry's is untouched. */
    unsubscribe(id) {
        const end = this.subscriptions.get(id);
        this.subscriptions.delete(id);
        end?.();
    }
}
/**
 * Each media field element's render state, and the one way to repaint one (rules 1 and 6). Per element, since a field
 * shown twice has two sets of writes; weak, so an element a swap dropped isn't held.
 */
export class MediaRenders {
    renderer;
    states = new WeakMap();
    constructor(renderer) {
        this.renderer = renderer;
    }
    /** A widget opened on `field` from `value`, with nothing of the editor's on the way: the page shows `value`. */
    noteHost(field, value) {
        const state = this.state(field);
        if (state.shown || state.host)
            return;
        state.host = { value };
        state.lastWritten = { value };
    }
    /** Every repaint of a media field. Each path takes a ticket, so a render still on its way never writes after it. */
    show({ field, key, path, value, clearMissing }) {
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
            }
            else
                state.lastWritten = undefined;
            return;
        }
        const previous = state.lastWritten;
        void this.renderer.render({ ...request, ...(previous ? { previous: previous.value } : {}) }).then((result) => {
            if (result.status === "written") {
                if (state.host)
                    state.writes.push(result.write);
                state.lastWritten = { value };
            }
            else if (result.status === "prevented") {
                // The host renders it: what the page shows is no longer known.
                state.lastWritten = undefined;
            }
        });
    }
    state(field) {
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
export function addressExists(payload, path, read) {
    const parts = path.split(".");
    if (parts.length < 2 && !/\[_key=/.test(path))
        return true;
    // A keyed last segment (`items[_key=a]`) needs its item, and so does a positional one (`gallery.2`): an index past
    // the end names nothing. Any other last segment needs only its parent.
    const last = parts.at(-1) ?? "";
    if (/^\d+$/.test(last) && read(payload, path) === undefined)
        return false;
    const parent = /\[_key=/.test(last) ? path : parts.slice(0, -1).join(".");
    const node = read(payload, parent);
    return typeof node === "object" && node !== null;
}
//# sourceMappingURL=media-lifecycle.js.map