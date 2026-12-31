export const initialCore = {
    entries: [],
    nextId: 1,
    readySeq: 0,
    publishing: false,
    closed: false,
    guard: false,
};
/**
 * Where an entry is: holding a ready value, else what its task shows (a broken one is failed). `taskFailed` is what its
 * task's state says now, read fresh by whoever asks: a task whose state says ready is running until its value is known.
 */
export function phaseOf(entry, taskFailed) {
    if (entry.ready)
        return "ready";
    return entry.broken || taskFailed ? "failed" : "running";
}
/** Whether an event of this type reads `World.busy` or `World.gone`: the shell computes them only for these. */
export function readsAddresses(type) {
    return ADDRESS_READERS.has(type);
}
/**
 * The events that can reach `saveReady` (or `toastSave` and `saveAll`'s own list check): the only readers of
 * `World.busy` and `World.gone`. A new reader goes here too; the property test in media-core.test.ts fails otherwise.
 */
const ADDRESS_READERS = new Set([
    "handOver",
    "taskDone",
    "toastSave",
    "saveAfterClose",
    "settleLeaving",
    "doneRequested",
    "saveAll",
]);
/** The pending set: running and ready entries. The Finish sheet, the Publish notes and the unload guard read it. */
export function isPending(entry, taskFailed) {
    return phaseOf(entry, taskFailed) !== "failed";
}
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
 * The Finish sheet's view (rule 5): running while anything runs, then the failures among the entries it has listed,
 * then ready; nothing left closes it. `listed` holds the ids of the entries the sheet has listed while open.
 */
export function finishView(entries, listed, phase) {
    if (entries.some((entry) => phase(entry) === "running"))
        return "running";
    if (entries.some((entry) => phase(entry) === "failed" && listed.has(entry.id)))
        return "failed";
    if (entries.some((entry) => phase(entry) === "ready"))
        return "ready";
    return undefined;
}
/** One step's working copy: the state is copied once, changed in place, and handed back. */
class Run {
    s;
    world;
    popoverClosed;
    effects = [];
    /**
     * What each entry's task's state says now: the world's, plus a hand-over's own task. Never carried to the next step.
     */
    failures;
    /**
     * An error toast is showing from this step on: a background error (a failure, mediaItemGone, a note) either showed
     * one or was announced over one.
     */
    errorShown = false;
    constructor(s, world, 
    /**
     * A popover a Save closed (`closePopover`) no longer counts as open: set when this step closes one, and from the
     * start of a `saveAfterClose`, so a Save closes a popover at most once.
     */
    popoverClosed = false) {
        this.s = s;
        this.world = world;
        this.popoverClosed = popoverClosed;
        this.failures = new Map(world.failed);
    }
    /** What the entry's task's state says at this event, when it says failed. */
    failure(entry) {
        return this.failures.get(entry.id);
    }
    /** A hand-over's own task: its state is read with the event, before the entry has an id. */
    failedAtHandOver(entry, state) {
        this.failures.set(entry.id, state);
    }
    phase(entry) {
        return phaseOf(entry, this.failure(entry) !== undefined);
    }
    pending(entry) {
        return this.phase(entry) !== "failed";
    }
    byId(id) {
        return this.s.entries.find((entry) => entry.id === id);
    }
    bySlot(slotId) {
        return this.s.entries.find((entry) => entry.slotId === slotId);
    }
    registered(entry) {
        return this.s.entries.includes(entry);
    }
    popoverOn(slotId) {
        return !this.popoverClosed && this.world.popovers.includes(slotId);
    }
    emit(effect) {
        this.effects.push(effect);
    }
    /**
     * The one place an entry enters or leaves the pending set; `outcome` is why, if it leaves now. Then the unload guard,
     * then what the field shows, then the one exit.
     */
    sync(entry, outcome) {
        const registered = this.registered(entry);
        const was = entry.inSet;
        const now = registered && this.pending(entry);
        entry.inSet = now;
        this.syncGuard();
        if (!this.world.destroyed) {
            this.emit({ kind: "changed", id: entry.id, slotId: entry.slotId });
            // The failure toast goes once the task runs again (Retry, Keep waiting) or is no longer the slot's, whatever
            // `told` says since: a host task told failed may resolve, and its ready value be told over it.
            if (!registered || this.phase(entry) === "running") {
                if (entry.failureTold)
                    this.emit({ kind: "hideFailure", id: entry.id });
                entry.failureTold = undefined;
                entry.told = undefined;
            }
            // The ready toast goes with its entry.
            if (this.s.readyToast === entry.id && (!registered || !entry.ready)) {
                this.emit({ kind: "hideReady", clear: true });
                this.s.readyToast = undefined;
            }
        }
        if (was && !now)
            this.left(entry, outcome);
    }
    /** The one exit: once per leave. */
    left(entry, outcome) {
        if (this.world.destroyed)
            return;
        if (outcome === "gone") {
            this.emit({ kind: "itemGone", label: entry.label });
            this.errorShown = true;
        }
        // A popover on the slot shows the failure instead; `offer` tells it once the popover has gone.
        if (outcome === "failed" && !this.popoverOn(entry.slotId))
            this.tellFailed(entry);
    }
    syncGuard() {
        const wanted = !this.s.closed && this.s.entries.some((entry) => entry.inSet);
        if (wanted === this.s.guard)
            return;
        this.s.guard = wanted;
        this.emit({ kind: "guard", on: wanted });
    }
    tellFailed(entry) {
        if (this.phase(entry) !== "failed" || entry.told === "failed")
            return;
        entry.told = "failed";
        entry.failureTold = true;
        // Decided from the facts at this event: the effect carries them, and the shell never re-reads the task to drop it.
        const state = entry.broken ? undefined : this.failure(entry);
        this.emit({ kind: "tellFailed", id: entry.id, entry: { ...entry }, ...(state ? { state } : {}) });
        this.errorShown = true;
    }
    /** The ready toast (rule 2): never over an error toast, which only announces it. */
    tellReady(entry) {
        entry.told = "ready";
        const show = !this.world.errorShowing && !this.errorShown;
        this.emit({ kind: "tellReady", id: entry.id, label: entry.label, show });
        if (show)
            this.s.readyToast = entry.id;
    }
    /** Releases: the entry leaves the registry, its task unsubscribed (and stopped when `abort`). */
    letGo(entry, outcome, abort) {
        this.s.entries = this.s.entries.filter((candidate) => candidate !== entry);
        this.emit({ kind: "release", id: entry.id, taskId: entry.taskId, abort });
        this.sync(entry, outcome);
    }
    /** The entry goes without aborting its task: its ready value was committed, found gone, or thrown away. */
    leave(entry, outcome) {
        if (this.registered(entry))
            this.letGo(entry, outcome, false);
    }
    /** An abort someone else issued: the entry goes as aborted, without calling `abort()`. */
    leaveAborted(entry) {
        if (this.registered(entry))
            this.letGo(entry, "aborted", false);
    }
    /** Stops the task and writes nothing. */
    abort(entry) {
        if (this.registered(entry))
            this.letGo(entry, "aborted", true);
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
        const gone = this.s.entries.filter(which);
        const named = gone.filter((entry) => this.pending(entry)).map((entry) => ({ ...entry }));
        for (const entry of gone)
            this.drop(entry);
        return named;
    }
    /** What every ready entry gets, however it became ready: its render cached, its place in the ready order. */
    noteReady(entry) {
        this.emit({ kind: "remember", id: entry.id, taskId: entry.taskId, key: entry.key });
        this.s.readySeq += 1;
        entry.readySeq = this.s.readySeq;
    }
    /** The value is known: ready now, synchronously. */
    settleReady(entry, value) {
        if (!this.registered(entry) || entry.ready)
            return;
        entry.ready = { value };
        this.sync(entry, "failed");
    }
    /**
     * The editor's word on a ready value (rule 3). Over a list write on its way nothing is written (rule 4): it stays
     * ready and untold. A popover on the slot goes first, while the entry is still registered: this step only closes it,
     * and `saveAfterClose` saves from the facts after the close. The address gone gives mediaItemGone; else the commit
     * rule.
     */
    saveReady(entry) {
        if (!entry || this.world.destroyed || !entry.ready || !this.registered(entry))
            return;
        if (this.world.busy.includes(entry.slotId))
            return;
        if (this.popoverOn(entry.slotId)) {
            // Bound: `saveAfterClose` starts with every popover closed, so it never closes one again.
            this.emit({ kind: "closePopover", id: entry.id });
            this.popoverClosed = true;
            return;
        }
        if (this.world.gone.includes(entry.slotId)) {
            this.leave(entry, "gone");
            return;
        }
        this.emit({
            kind: "commit",
            id: entry.id,
            key: entry.key,
            path: entry.path,
            fieldType: entry.type,
            initial: entry.initial,
            ...(entry.theirs ? { theirs: entry.theirs } : {}),
            value: entry.ready.value,
        });
        this.leave(entry, "committed");
    }
    /**
     * Any entry still `leaving` is settled before a sheet builds from the pending set: one whose value is already known
     * is saved now; any other stops leaving, so its ready later is a ready entry the sheet lists.
     */
    settleLeaving(known) {
        for (const entry of [...this.s.entries]) {
            if (!entry.leaving)
                continue;
            entry.leaving = false;
            const value = known.find((candidate) => candidate.id === entry.id);
            if (!value || entry.ready)
                continue;
            this.noteReady(entry);
            this.settleReady(entry, value.value);
            this.saveReady(entry);
        }
    }
    next(next) {
        this.emit({ kind: "next", next });
    }
    note(reason, entries) {
        this.emit({ kind: "note", reason, entries });
        // The list and refresh notes are background errors; Discard, Restore and Remove fold theirs into their own toast.
        if (reason === "list" || reason === "refresh")
            this.errorShown = true;
    }
}
export function step(state, event) {
    const draft = { ...state, entries: state.entries.map((entry) => ({ ...entry })) };
    const run = new Run(draft, event.world, event.type === "saveAfterClose");
    apply(run, event);
    return { state: draft, effects: run.effects };
}
function apply(run, event) {
    const s = run.s;
    switch (event.type) {
        case "handOver": {
            const existing = run.bySlot(event.slotId);
            let entry;
            if (existing?.taskId === event.taskId)
                entry = existing;
            else {
                // A different task on the slot: the old one is aborted first.
                if (existing)
                    run.abort(existing);
                if (s.closed) {
                    run.emit({ kind: "abort", taskId: event.taskId });
                    return;
                }
                entry = {
                    id: s.nextId,
                    taskId: event.taskId,
                    slotId: event.slotId,
                    key: event.key,
                    path: event.path,
                    type: event.fieldType,
                    label: event.label,
                    initial: event.initial,
                    broken: false,
                    leaving: false,
                    // Handed over as work still to do: one already failed leaves the set at once, through the one exit.
                    inSet: true,
                };
                s.nextId += 1;
                s.entries = [...s.entries, entry];
                if (event.failed)
                    run.failedAtHandOver(entry, event.failed);
                run.emit({ kind: "claim", id: entry.id, taskId: entry.taskId });
                run.sync(entry, "failed");
            }
            if (event.theirs)
                entry.theirs = event.theirs;
            // Rule 1: a ready task handed back from its popover is the editor leaving with it, which commits it.
            if (entry.ready)
                run.saveReady(entry);
            else if (event.known) {
                run.noteReady(entry);
                run.settleReady(entry, event.known.value);
                run.saveReady(entry);
            }
            else {
                // Bound: cleared at its first ready, by the shell's next microtask, or by a sheet opening.
                entry.leaving = true;
                run.emit({ kind: "expireLeaving", id: entry.id });
            }
            return;
        }
        case "orphan":
            // No orphans (rule 7): nothing would own it. The slot's own task already has an owner, the registry.
            if (run.bySlot(event.slotId)?.taskId !== event.taskId)
                run.emit({ kind: "abort", taskId: event.taskId });
            return;
        case "taskState": {
            const entry = run.byId(event.id);
            if (!entry || entry.broken)
                return;
            run.sync(entry, "failed");
            return;
        }
        case "taskDone": {
            const entry = run.byId(event.id);
            // Settled already: at its hand-over, or its done rejected.
            if (!entry || entry.ready || entry.broken)
                return;
            entry.ready = { value: event.value };
            run.sync(entry, "failed");
            run.noteReady(entry);
            const leaving = entry.leaving;
            entry.leaving = false;
            // A task ready while its popover is open (or opening) is the popover's (rule 1).
            if (run.world.destroyed || run.popoverOn(entry.slotId))
                return;
            // It finished as its popover handed it over: the editor leaving with it. Never behind a sheet (rules 5, 6).
            if (leaving && !run.world.sheetOpen) {
                run.saveReady(entry);
                return;
            }
            // Behind a Publish sheet nothing is offered or announced: it is told once the sheet closes.
            if (s.publishing)
                return;
            run.tellReady(entry);
            return;
        }
        case "taskFailed": {
            const entry = run.byId(event.id);
            if (!entry || entry.ready || entry.broken)
                return;
            // An abort someone else issued is still an abort: it goes as aborted, told nothing.
            if (event.abort) {
                run.leaveAborted(entry);
                return;
            }
            // Anything else broke the task (rule 8).
            entry.broken = true;
            run.emit({ kind: "unsubscribe", id: entry.id, taskId: entry.taskId });
            run.sync(entry, "failed");
            return;
        }
        case "leavingExpired": {
            const entry = run.byId(event.id);
            if (entry)
                entry.leaving = false;
            return;
        }
        case "popoverOpened": {
            // A broken task has nothing left to give: the widget starts afresh, and its failure goes with it.
            const entry = run.bySlot(event.slotId);
            if (entry?.broken)
                run.abort(entry);
            // The popover takes a ready entry over: the toast offering it goes.
            const shown = s.readyToast === undefined ? undefined : run.byId(s.readyToast);
            if (shown?.slotId === event.slotId)
                run.emit({ kind: "hideReady", clear: false });
            return;
        }
        case "popoverCommit": {
            // A commit replaces whatever the slot's task would have written: its ready value is this one, or it is stopped.
            const entry = run.bySlot(event.slotId);
            if (!entry)
                return;
            if (!entry.ready)
                run.abort(entry);
            else
                run.leave(entry, "committed");
            return;
        }
        case "popoverCancel": {
            // Esc stops an upload or a job and writes nothing; a ready value stays ready.
            const entry = run.bySlot(event.slotId);
            if (entry && !entry.ready)
                run.abort(entry);
            return;
        }
        case "discardUpload": {
            const entry = run.bySlot(event.slotId);
            if (entry)
                run.drop(entry);
            return;
        }
        case "toastSave": {
            const entry = run.byId(event.id);
            // Over a list write on its way it only says the list is updating.
            if (entry?.ready && run.world.busy.includes(entry.slotId)) {
                run.emit({ kind: "announce", what: "listBusy" });
                return;
            }
            run.saveReady(entry);
            return;
        }
        case "saveAfterClose":
            run.saveReady(run.byId(event.id));
            return;
        case "toastOpen": {
            if (s.readyToast === event.id)
                run.emit({ kind: "hideReady", clear: false });
            const entry = run.byId(event.id);
            if (entry)
                run.emit({ kind: "open", slotId: entry.slotId });
            return;
        }
        case "offer": {
            if (run.world.destroyed || !run.world.editing)
                return;
            for (const entry of s.entries) {
                if (run.phase(entry) === "failed" && !run.popoverOn(entry.slotId))
                    run.tellFailed(entry);
            }
            if (s.publishing)
                return;
            const untold = s.entries.filter((entry) => run.phase(entry) === "ready" && entry.told !== "ready" && !run.popoverOn(entry.slotId));
            const newest = untold.reduce((best, entry) => (best === undefined || (entry.readySeq ?? 0) > (best.readySeq ?? 0) ? entry : best), undefined);
            for (const entry of untold)
                entry.told = "ready";
            if (newest)
                run.tellReady(newest);
            return;
        }
        case "settleLeaving":
            run.settleLeaving(event.known);
            return;
        case "doneRequested":
            run.settleLeaving(event.known);
            run.next(s.entries.some((entry) => run.pending(entry)) ? "sheet" : "done");
            return;
        case "saveAll": {
            const holding = s.entries.filter((entry) => run.phase(entry) === "ready");
            // A list write on its way: nothing is written over it, and the editor is told why (as the toast's Save).
            if (holding.some((entry) => run.world.busy.includes(entry.slotId))) {
                run.emit({ kind: "announce", what: "listBusy" });
                return;
            }
            for (const entry of holding)
                run.saveReady(entry);
            return;
        }
        case "finishStop":
            // Ruling (2026-11-29): Stop and finish stops the running and failed uploads only; ready ones left switch the
            // sheet to the ready actions, and with none Done goes ahead.
            run.dropWhere((entry) => entry.ready === undefined);
            run.next(s.entries.some((entry) => run.phase(entry) === "ready") ? "sync" : "done");
            return;
        case "finishDiscard":
        case "done":
            // Nothing uploads or waits while not editing: Done drops what is left.
            run.dropWhere(() => true);
            return;
        case "finishSettled":
            // A save that didn't land is the editor's to decide: Done waits for it.
            run.next(event.failed ? "close" : s.entries.some((entry) => run.pending(entry)) ? "sync" : "done");
            return;
        case "destroy":
            s.closed = true;
            run.dropWhere(() => true);
            run.syncGuard();
            return;
        case "pageDrop":
            // A successful Discard or Restore drops the entries it found when it started, and names them.
            run.note(event.reason, run.dropWhere((entry) => event.found.includes(entry.id)));
            return;
        case "itemRemoved": {
            const inItem = (path) => path === event.itemPath || path.startsWith(`${event.itemPath}.`);
            run.note("remove", run.dropWhere((entry) => entry.key === event.key && inItem(entry.path)));
            return;
        }
        case "listLanded": {
            if (run.world.destroyed)
                return;
            const moved = run.dropWhere((entry) => entry.key === event.key && positionalLists(entry.path).includes(event.path));
            if (moved.length > 0)
                run.note("list", moved);
            return;
        }
        case "catchUp":
            // Marked the same way, running or ready: Save holds its value against this document.
            for (const entry of s.entries) {
                if (entry.key === event.key && !event.skip.includes(entry.slotId))
                    entry.theirs = event.theirs;
            }
            return;
        case "refreshed": {
            const lost = run.dropWhere((entry) => !event.editable.includes(entry.key));
            if (lost.length > 0)
                run.note("refresh", lost);
            return;
        }
        case "publishOpened": {
            s.publishing = true;
            // No ready toast behind a Publish sheet (rule 6): one showing goes, and is told again after.
            const shown = s.readyToast === undefined ? undefined : run.byId(s.readyToast);
            if (shown && event.readyToastShowing) {
                shown.told = undefined;
                run.emit({ kind: "hideReady", clear: true });
                s.readyToast = undefined;
            }
            return;
        }
        case "publishClosed":
            s.publishing = false;
            return;
    }
}
//# sourceMappingURL=media-core.js.map