import { DEFAULT_JOB_TIMEOUT_MS, startMediaTask, } from "./media-task.js";
import { sameMediaValue } from "./media-value.js";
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
/** What an entry's task shows: a broken entry shows its failure, whatever its task says. */
export function entryState(entry) {
    return entry.broken ?? taskState(entry.task);
}
/** Where an entry is: holding a ready value, else what its task shows. */
export function entryPhase(entry) {
    // A task whose state says ready is still running here until its value is known (`done`, or `readyValue`).
    if (entry.ready)
        return "ready";
    return entryState(entry).phase === "failed" ? "failed" : "running";
}
export class TaskRegistry {
    hooks;
    broken;
    view;
    entries = new Map();
    unsubscribe = new Map();
    /** The entries in the pending set (running or ready), as `sync` last saw them. */
    inSet = new Set();
    listening = false;
    destroyed = false;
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
        return this.entries.get(slotId);
    }
    all() {
        return [...this.entries.values()];
    }
    /** Entries whose task runs (uploading or processing). */
    running() {
        return this.all().filter((entry) => entryPhase(entry) === "running");
    }
    /** Ready entries: a value waiting for the editor's word. */
    holding() {
        return this.all().filter((entry) => entryPhase(entry) === "ready");
    }
    /** The pending set: running and ready entries. */
    pending() {
        return this.all().filter((entry) => this.isPending(entry));
    }
    failed() {
        return this.all().filter((entry) => entryPhase(entry) === "failed");
    }
    /** Claims the slot for `task`. A different task already there is aborted first; the same one keeps its entry. */
    start(fields) {
        const existing = this.entries.get(fields.slotId);
        if (existing?.task === fields.task)
            return existing;
        if (existing)
            this.abort(existing);
        const entry = { ...fields, epoch: 0 };
        if (this.destroyed) {
            fields.task.abort();
            return entry;
        }
        this.entries.set(entry.slotId, entry);
        // Handed over as work still to do: a task that has already failed leaves the set at once, through the one exit.
        this.inSet.add(entry);
        this.unsubscribe.set(entry, entry.task.subscribe?.(() => this.notify(entry)) ?? (() => { }));
        const epoch = entry.epoch;
        const current = () => entry.epoch === epoch && this.entries.get(entry.slotId) === entry;
        void Promise.resolve(entry.task.done).then((value) => {
            // Settled already, at its hand-over (`settleReady`).
            if (!current() || entry.ready)
                return;
            entry.ready = { value };
            this.sync(entry, "failed");
            this.hooks.ready(entry);
        }, (error) => {
            // Our own abort bumped the epoch first, so it never gets here.
            if (!current())
                return;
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
        });
        this.notify(entry);
        return entry;
    }
    /**
     * The entry's value is known before `done`'s continuation has run (`readyValue`, at a hand-over): it is ready now,
     * synchronously, and that continuation does nothing. No hook: the caller decides what the hand-over does with it.
     */
    settleReady(entry, value) {
        if (this.entries.get(entry.slotId) !== entry || entry.ready)
            return;
        entry.ready = { value };
        this.sync(entry, "failed");
    }
    /** The entry goes without aborting its task: its ready value was committed, found gone, or thrown away. */
    leave(entry, outcome) {
        if (this.entries.get(entry.slotId) !== entry)
            return;
        entry.epoch += 1;
        this.entries.delete(entry.slotId);
        this.letGo(entry, outcome);
    }
    /** Stops the task and writes nothing. Idempotent. */
    abort(entry) {
        entry.epoch += 1;
        if (this.entries.get(entry.slotId) !== entry)
            return;
        this.entries.delete(entry.slotId);
        entry.task.abort();
        this.letGo(entry, "aborted");
    }
    /** A page event lets go of the entry: a ready value is thrown away, anything else is aborted. */
    drop(entry) {
        if (entry.ready)
            this.leave(entry, "dropped");
        else
            this.abort(entry);
    }
    /** Drops every entry `which` accepts; returns those that were pending (running or ready), for the note. */
    dropWhere(which) {
        const gone = this.all().filter(which);
        const named = gone.filter((entry) => this.isPending(entry));
        for (const entry of gone)
            this.drop(entry);
        return named;
    }
    /** Re-reads the entry's state: the guard, the hook, the exit. */
    notify(entry) {
        this.sync(entry, "failed");
    }
    destroy() {
        this.destroyed = true;
        for (const entry of this.all())
            this.drop(entry);
        this.syncUnload();
    }
    isPending(entry) {
        return this.entries.get(entry.slotId) === entry && entryPhase(entry) !== "failed";
    }
    /**
     * The one place an entry enters or leaves the pending set. `outcome` is why, if it leaves now: a registered entry
     * can only leave by failing; `leave` and `abort` pass their own.
     */
    sync(entry, outcome) {
        const was = this.inSet.has(entry);
        const now = this.isPending(entry);
        if (now)
            this.inSet.add(entry);
        else
            this.inSet.delete(entry);
        this.syncUnload();
        this.hooks.changed(entry);
        if (was && !now)
            this.hooks.left(entry, outcome);
    }
    letGo(entry, outcome) {
        this.unsubscribe.get(entry)?.();
        this.unsubscribe.delete(entry);
        this.sync(entry, outcome);
    }
    syncUnload() {
        const wanted = !this.destroyed && this.inSet.size > 0;
        if (wanted === this.listening || !this.view)
            return;
        this.listening = wanted;
        if (wanted)
            this.view.addEventListener("beforeunload", this.onUnload);
        else
            this.view.removeEventListener("beforeunload", this.onUnload);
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
 * The paths a positional field address counts its indexes in, and their ancestors: `artists.2.photo` gives `artists`;
 * `page.rows.0.cells.1.img` gives `page`, `page.rows`, `page.rows.0`, `page.rows.0.cells`. Empty for a keyed or plain
 * path. A write to any of them can move what the index names (§6.4).
 */
export function positionalLists(path) {
    const parts = path.split(".");
    const last = parts.findLastIndex((part) => /^\d+$/.test(part));
    if (last <= 0)
        return [];
    return parts.slice(0, last).map((_, index) => parts.slice(0, index + 1).join("."));
}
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