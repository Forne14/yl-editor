// The media field lifecycle as a pure core (#64): `step(state, event) → { state, effects }`. No DOM, timers, fetch or
// Promise. `TaskRegistry` (media-lifecycle.ts) and `mountEditor` (mount.ts) are its shell: they turn task callbacks and
// browser events into events, and carry out the effects. TABLE AND INVARIANTS TO BE WRITTEN.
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
  /** What its task's state says: a task whose state says ready is running here until its value is known. */
  readonly taskPhase: "running" | "failed";
  /** `done` rejected on its own (rule 8): failed for good. */
  readonly broken: boolean;
  /** The value `done` resolved with. Set once. */
  readonly ready?: { value: unknown };
  /** The phase its toast was told for: told once per phase, reset when it runs again. */
  readonly told?: "ready" | "failed";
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

/** What the shell knows at the moment of an event, outside the lifecycle: read, never kept. */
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
}

export type CoreEvent = { readonly world: World } & (
  | {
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
      taskPhase: "running" | "failed";
      /** The task's value, known synchronously (`readyValue`). */
      known?: { value: unknown };
    }
  | { type: "orphan"; slotId: string; taskId: number }
  | { type: "taskState"; id: number; phase: "running" | "failed" }
  | { type: "taskDone"; id: number; value: unknown }
  | { type: "taskFailed"; id: number; abort: boolean }
  | { type: "leavingExpired"; id: number }
  | { type: "popoverOpened"; slotId: string }
  | { type: "popoverCommit"; slotId: string }
  | { type: "popoverCancel"; slotId: string }
  | { type: "discardUpload"; slotId: string }
  | { type: "toastSave"; id: number }
  | { type: "toastOpen"; id: number }
  | { type: "offer" }
  | { type: "settleLeaving"; known: readonly { id: number; value: unknown }[] }
  | { type: "doneRequested"; known: readonly { id: number; value: unknown }[] }
  | { type: "saveAll" }
  | { type: "finishStop" }
  | { type: "finishDiscard" }
  | { type: "finishSettled"; failed: boolean }
  | { type: "done" }
  | { type: "destroy" }
  | { type: "pageDrop"; reason: "discard" | "restore"; found: readonly number[] }
  | { type: "itemRemoved"; key: string; itemPath: string }
  | { type: "listLanded"; key: string; path: string }
  | { type: "catchUp"; key: string; theirs: WireDocument; skip: readonly string[] }
  | { type: "refreshed"; editable: readonly string[] }
  | { type: "publishOpened"; readyToastShowing: boolean }
  | { type: "publishClosed" }
);

export type CoreEffect =
  | { kind: "claim"; id: number; taskId: number }
  | { kind: "release"; id: number; taskId: number; abort: boolean }
  | { kind: "unsubscribe"; id: number; taskId: number }
  | { kind: "abort"; taskId: number }
  | { kind: "guard"; on: boolean }
  | { kind: "changed"; id: number; slotId: string }
  | { kind: "hideFailure"; id: number }
  | { kind: "hideReady"; clear: boolean }
  | { kind: "tellFailed"; id: number }
  | { kind: "tellReady"; id: number; show: boolean }
  | { kind: "remember"; id: number; taskId: number; key: string }
  | {
      kind: "commit";
      id: number;
      key: string;
      path: string;
      fieldType: string;
      initial: unknown;
      theirs?: WireDocument;
      value: unknown;
    }
  | { kind: "closePopover" }
  | { kind: "itemGone"; label: string }
  | { kind: "open"; slotId: string }
  | { kind: "note"; reason: "discard" | "restore" | "remove" | "list" | "refresh"; entries: readonly CoreEntry[] }
  | { kind: "announce"; what: "listBusy" }
  | { kind: "expireLeaving"; id: number }
  | { kind: "next"; next: "done" | "sheet" | "sync" | "close" };

export interface Step {
  state: CoreState;
  effects: CoreEffect[];
}

export const initialCore: CoreState = {
  entries: [],
  nextId: 1,
  readySeq: 0,
  publishing: false,
  closed: false,
  guard: false,
};

/** Where an entry is: holding a ready value, else what its task shows (a broken one is failed). */
// Stub (red): the rules are not written yet.
export function phaseOf(entry: CoreEntry): TaskPhase {
  return entry.ready ? "ready" : "running";
}

/** The pending set: running and ready entries. */
export function isPending(entry: CoreEntry): boolean {
  return entry.inSet;
}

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

/** The Finish sheet's view (rule 5): running first, then the failures it listed, then ready; none closes it. */
export function finishView(
  entries: readonly CoreEntry[],
  listed: ReadonlySet<number>,
): "running" | "failed" | "ready" | undefined {
  return entries.length > 0 && listed.size >= 0 ? "running" : undefined;
}

export function step(state: CoreState, event: CoreEvent): Step {
  return { state, effects: event.type === "offer" ? [] : [] };
}
