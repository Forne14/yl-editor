import type { WireDocument } from "../http/wire-types.ts";
/** Where a slot's task is: running, holding a ready value, or failed. */
export type TaskPhase = "running" | "ready" | "failed";
/** Why an entry left the pending set. */
export type TaskOutcome = "committed" | "gone" | "dropped" | "failed" | "aborted";
/** One slot's background task, as the core sees it: plain data. */
export interface CoreEntry {
    /** Unique per claim: a continuation for an id no longer registered does nothing (the continuation token). */
    readonly id: number;
    /** The shell's id for the task object: the same task handed over again keeps its entry. */
    readonly taskId: number;
    readonly slotId: string;
    readonly key: string;
    readonly path: string;
    /** The field's type: it picks the equality the commit rule uses. */
    readonly type: string;
    readonly label: string;
    /** The value the widget started from. */
    readonly initial: unknown;
    /** Marked by a catch-up: the newest document taken from another editor while it ran or waited. */
    readonly theirs?: WireDocument;
    /** `done` rejected on its own (rule 8): failed for good. */
    readonly broken: boolean;
    /** The value `done` resolved with. Set once. */
    readonly ready?: {
        value: unknown;
    };
    /** The phase its toast was told for: told once per phase, reset when it runs again. */
    readonly told?: "ready" | "failed";
    /**
     * A failure toast was told for it and not hidden since. Kept apart from `told`, which a ready value told later
     * overwrites (a host task told failed whose `done` then resolves): hidden once the entry is released or runs again.
     */
    readonly failureTold?: boolean;
    /** Its place in the order entries became ready. */
    readonly readySeq?: number;
    /** Handed over by its popover as it finished (rule 1): its first ready saves it. */
    readonly leaving: boolean;
    /** In the pending set as last synced. */
    readonly inSet: boolean;
}
export interface CoreState {
    /** Registered entries, at most one per slot, in claim order. */
    readonly entries: readonly CoreEntry[];
    readonly nextId: number;
    /** Only goes up. */
    readonly readySeq: number;
    /** A Publish sheet is open (rule 6). */
    readonly publishing: boolean;
    /** `destroy()` ran: nothing is claimed again. */
    readonly closed: boolean;
    /** The unload guard is on. */
    readonly guard: boolean;
    /** The entry whose ready toast was last shown, while it may be showing. */
    readonly readyToast?: number;
}
/** What a task's state says once it failed: its message, and the action that recovers it (Retry, Keep waiting). */
export interface FailedState {
    readonly phase: "failed";
    readonly message: string;
    readonly action?: {
        label: string;
        run(): void;
    };
}
/** What the shell knows at the moment of an event, outside the lifecycle: read fresh at each dispatch, never kept. */
export interface World {
    /** The mount was destroyed: nothing is shown, told or saved. */
    readonly destroyed: boolean;
    readonly editing: boolean;
    /** Slots with a popover open or opening on them. */
    readonly popovers: readonly string[];
    /** Any sheet is open. */
    readonly sheetOpen: boolean;
    /** An error toast is showing: a ready toast only announces then. */
    readonly errorShowing: boolean;
    /** Slots whose positional address counts its index in a list with a write on its way. */
    readonly busy: readonly string[];
    /** Slots whose address no longer exists in their document (or whose document is gone). */
    readonly gone: readonly string[];
    /**
     * The registered entries whose task's state says failed right now, by entry id, with that state. A task needs no
     * `subscribe` for this: the core never keeps a copy of what a task's state says (a broken entry is failed by itself).
     */
    readonly failed: ReadonlyMap<number, FailedState>;
}
export type CoreEvent = {
    readonly world: World;
} & ({
    /** `continueInBackground`: the popover hands its task over. */
    type: "handOver";
    slotId: string;
    taskId: number;
    key: string;
    path: string;
    fieldType: string;
    label: string;
    initial: unknown;
    theirs?: WireDocument;
    /** The task's state, read as it is handed over, when it says failed: it has no entry id in the world yet. */
    failed?: FailedState;
    /** The task's value, known synchronously (`readyValue`). */
    known?: {
        value: unknown;
    };
} | {
    type: "orphan";
    slotId: string;
    taskId: number;
}
/** A task's state changed (`subscribe`): the world says what it says now. */
 | {
    type: "taskState";
    id: number;
} | {
    type: "taskDone";
    id: number;
    value: unknown;
} | {
    type: "taskFailed";
    id: number;
    abort: boolean;
} | {
    type: "leavingExpired";
    id: number;
} | {
    type: "popoverOpened";
    slotId: string;
} | {
    type: "popoverCommit";
    slotId: string;
} | {
    type: "popoverCancel";
    slotId: string;
} | {
    type: "discardUpload";
    slotId: string;
} | {
    type: "toastSave";
    id: number;
}
/** The popover a Save closed (a `closePopover` effect) has closed: the Save goes on, from the facts after it. */
 | {
    type: "saveAfterClose";
    id: number;
} | {
    type: "toastOpen";
    id: number;
} | {
    type: "offer";
} | {
    type: "settleLeaving";
    known: readonly {
        id: number;
        value: unknown;
    }[];
} | {
    type: "doneRequested";
    known: readonly {
        id: number;
        value: unknown;
    }[];
} | {
    type: "saveAll";
} | {
    type: "finishStop";
} | {
    type: "finishDiscard";
} | {
    type: "finishSettled";
    failed: boolean;
} | {
    type: "done";
} | {
    type: "destroy";
} | {
    type: "pageDrop";
    reason: "discard" | "restore";
    found: readonly number[];
} | {
    type: "itemRemoved";
    key: string;
    itemPath: string;
} | {
    type: "listLanded";
    key: string;
    path: string;
} | {
    type: "catchUp";
    key: string;
    theirs: WireDocument;
    skip: readonly string[];
} | {
    type: "refreshed";
    editable: readonly string[];
} | {
    type: "publishOpened";
    readyToastShowing: boolean;
} | {
    type: "publishClosed";
});
export type CoreEffect = {
    kind: "claim";
    id: number;
    taskId: number;
} | {
    kind: "release";
    id: number;
    taskId: number;
    abort: boolean;
} | {
    kind: "unsubscribe";
    id: number;
    taskId: number;
} | {
    kind: "abort";
    taskId: number;
} | {
    kind: "guard";
    on: boolean;
} | {
    kind: "changed";
    id: number;
    slotId: string;
} | {
    kind: "hideFailure";
    id: number;
} | {
    kind: "hideReady";
    clear: boolean;
}
/**
 * `entry` as it was told: the same step may release it, so the shell never looks it up by id. `state` is the failure
 * it was decided from (the world's, or the hand-over's); a broken entry has none: the shell says what one shows.
 */
 | {
    kind: "tellFailed";
    id: number;
    entry: CoreEntry;
    state?: FailedState;
} | {
    kind: "tellReady";
    id: number;
    label: string;
    show: boolean;
} | {
    kind: "remember";
    id: number;
    taskId: number;
    key: string;
} | {
    kind: "commit";
    id: number;
    key: string;
    path: string;
    fieldType: string;
    initial: unknown;
    theirs?: WireDocument;
    value: unknown;
}
/**
 * Close the popover on the entry's slot, settling nothing, then step `saveAfterClose` for it: the entry stays
 * registered while the popover closes (its widget may read `ctx.background` or hand the same task back).
 */
 | {
    kind: "closePopover";
    id: number;
} | {
    kind: "itemGone";
    label: string;
} | {
    kind: "open";
    slotId: string;
} | {
    kind: "note";
    reason: "discard" | "restore" | "remove" | "list" | "refresh";
    entries: readonly CoreEntry[];
} | {
    kind: "announce";
    what: "listBusy";
} | {
    kind: "expireLeaving";
    id: number;
} | {
    kind: "next";
    next: "done" | "sheet" | "sync" | "close";
};
export interface Step {
    state: CoreState;
    effects: CoreEffect[];
}
export declare const initialCore: CoreState;
/**
 * Where an entry is: holding a ready value, else what its task shows (a broken one is failed). `taskFailed` is what its
 * task's state says now, read fresh by whoever asks: a task whose state says ready is running until its value is known.
 */
export declare function phaseOf(entry: CoreEntry, taskFailed: boolean): TaskPhase;
/** Whether an event of this type reads `World.busy` or `World.gone`: the shell computes them only for these. */
export declare function readsAddresses(type: CoreEvent["type"]): boolean;
/** The pending set: running and ready entries. The Finish sheet, the Publish notes and the unload guard read it. */
export declare function isPending(entry: CoreEntry, taskFailed: boolean): boolean;
/**
 * The paths a positional field address counts its indexes in, and their ancestors: `artists.2.photo` gives `artists`;
 * `page.rows.0.cells.1.img` gives `page`, `page.rows`, `page.rows.0`, `page.rows.0.cells`. Empty for a keyed or plain
 * path. A write to any of them can move what the index names (§6.4).
 */
export declare function positionalLists(path: string): string[];
/**
 * The Finish sheet's view (rule 5): running while anything runs, then the failures among the entries it has listed,
 * then ready; nothing left closes it. `listed` holds the ids of the entries the sheet has listed while open.
 */
export declare function finishView(entries: readonly CoreEntry[], listed: ReadonlySet<number>, phase: (entry: CoreEntry) => TaskPhase): "running" | "failed" | "ready" | undefined;
export declare function step(state: CoreState, event: CoreEvent): Step;
//# sourceMappingURL=media-core.d.ts.map