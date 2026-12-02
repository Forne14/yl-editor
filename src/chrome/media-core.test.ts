// The media field lifecycle core (#64): one named test per cell of the lifecycle table at the top of media-core.ts,
// then a property test of random event sequences against its invariants. Pure: no DOM, no timers.
import { describe, expect, test } from "vitest";
import {
  finishView,
  initialCore,
  isPending,
  phaseOf,
  readsAddresses,
  step,
  type CoreEffect,
  type CoreEntry,
  type CoreEvent,
  type CoreState,
  type World,
} from "./media-core.ts";
import type { WireDocument } from "../http/wire-types.ts";

const KEY = "pages/home";
const SLOT = `${KEY}:gallery.2.photo`;

const world = (extra: Partial<World> = {}): World => ({
  destroyed: false,
  editing: true,
  popovers: [],
  sheetOpen: false,
  errorShowing: false,
  busy: [],
  gone: [],
  failed: new Map(),
  ...extra,
});

/** What a task's state says once it failed: the shell reads it fresh at each event and hands it over in the world. */
const FAILED_STATE = { phase: "failed", message: "Hero image: the upload stopped." } as const;
/** The world's `failed`: the entries whose task's state says failed at this event. */
const failing = (...ids: number[]) => new Map(ids.map((id) => [id, FAILED_STATE] as const));

const theirsDoc = { key: KEY, version: 9, payload: { gallery: [] } } as unknown as WireDocument;

function entry(extra: Partial<CoreEntry> = {}): CoreEntry {
  return {
    id: 1,
    taskId: 1,
    slotId: SLOT,
    key: KEY,
    path: "gallery.2.photo",
    type: "media",
    label: "Photo",
    initial: { id: "old" },
    broken: false,
    leaving: false,
    inSet: true,
    ...extra,
  };
}

function withEntry(one: CoreEntry, extra: Partial<CoreState> = {}): CoreState {
  return { ...initialCore, entries: [one], nextId: 2, readySeq: one.readySeq ?? 0, guard: one.inSet, ...extra };
}

/** The table's rows: the one entry on the slot, by state. */
const ROWS = {
  none: { ...initialCore },
  running: withEntry(entry()),
  leaving: withEntry(entry({ leaving: true })),
  ready: withEntry(entry({ ready: { value: { id: "new" } }, readySeq: 1 })),
  told: withEntry(entry({ ready: { value: { id: "new" } }, readySeq: 1, told: "ready" }), { readyToast: 1 }),
  failed: withEntry(entry({ told: "failed", failureTold: true, inSet: false })),
  untold: withEntry(entry({ inSet: false })),
  broken: withEntry(entry({ broken: true, told: "failed", failureTold: true, inSet: false })),
  // A host task told failed whose `done` then resolved (F × E6-E8): its failure toast still shows.
  readyAfterFailure: withEntry(
    entry({ ready: { value: { id: "new" } }, readySeq: 1, told: "failed", failureTold: true }),
  ),
  toldAfterFailure: withEntry(
    entry({ ready: { value: { id: "new" } }, readySeq: 1, told: "ready", failureTold: true }),
    { readyToast: 1 },
  ),
} satisfies Record<string, CoreState>;
type Row = keyof typeof ROWS;
type After = Row;

/** The facts a row stands on: a failed entry's task says failed, read fresh by the shell at each event. */
const ROW_WORLD: Partial<Record<Row, Partial<World>>> = {
  failed: { failed: failing(1) },
  untold: { failed: failing(1) },
  // A host task's state may still say failed once its `done` resolved: a ready value wins.
  readyAfterFailure: { failed: failing(1) },
  toldAfterFailure: { failed: failing(1) },
};

type Input = CoreEvent extends infer E ? (E extends unknown ? Omit<E, "world"> : never) : never;

interface Column {
  event: Input;
  world?: Partial<World>;
  prep?: (state: CoreState) => CoreState;
}

const handOver = (taskId: number, known?: { value: unknown }): Input => ({
  type: "handOver",
  slotId: SLOT,
  taskId,
  key: KEY,
  path: "gallery.2.photo",
  fieldType: "media",
  label: "Photo",
  initial: { id: "old" },
  ...(known ? { known } : {}),
});

/** The table's columns: the events, with the facts that decide a cell. */
const COLUMNS = {
  "handOver (another task)": { event: handOver(2) },
  "handOver (the same task)": { event: handOver(1) },
  "handOver (ready at hand-over)": { event: handOver(2, { value: { id: "known" } }) },
  "taskState running": { event: { type: "taskState", id: 1 }, world: { failed: new Map() } },
  "taskState failed": { event: { type: "taskState", id: 1 }, world: { failed: failing(1) } },
  taskDone: { event: { type: "taskDone", id: 1, value: { id: "new" } } },
  "taskDone (popover open)": {
    event: { type: "taskDone", id: 1, value: { id: "new" } },
    world: { popovers: [SLOT] },
  },
  "taskDone (sheet open)": { event: { type: "taskDone", id: 1, value: { id: "new" } }, world: { sheetOpen: true } },
  "taskFailed (abort)": { event: { type: "taskFailed", id: 1, abort: true } },
  "taskFailed (broken)": { event: { type: "taskFailed", id: 1, abort: false } },
  leavingExpired: { event: { type: "leavingExpired", id: 1 } },
  popoverOpened: { event: { type: "popoverOpened", slotId: SLOT } },
  popoverCommit: { event: { type: "popoverCommit", slotId: SLOT } },
  popoverCancel: { event: { type: "popoverCancel", slotId: SLOT } },
  discardUpload: { event: { type: "discardUpload", slotId: SLOT } },
  "orphan (another task)": { event: { type: "orphan", slotId: SLOT, taskId: 2 } },
  "orphan (the slot's task)": { event: { type: "orphan", slotId: SLOT, taskId: 1 } },
  toastSave: { event: { type: "toastSave", id: 1 } },
  "toastSave (list write on its way)": { event: { type: "toastSave", id: 1 }, world: { busy: [SLOT] } },
  "toastSave (address gone)": { event: { type: "toastSave", id: 1 }, world: { gone: [SLOT] } },
  "toastSave (popover open)": { event: { type: "toastSave", id: 1 }, world: { popovers: [SLOT] } },
  saveAfterClose: { event: { type: "saveAfterClose", id: 1 } },
  "saveAfterClose (popover still listed)": { event: { type: "saveAfterClose", id: 1 }, world: { popovers: [SLOT] } },
  "saveAfterClose (address gone)": { event: { type: "saveAfterClose", id: 1 }, world: { gone: [SLOT] } },
  toastOpen: { event: { type: "toastOpen", id: 1 } },
  offer: { event: { type: "offer" } },
  "offer (popover open)": { event: { type: "offer" }, world: { popovers: [SLOT] } },
  "offer (Publish open)": { event: { type: "offer" }, prep: (state) => ({ ...state, publishing: true }) },
  "settleLeaving (value known)": { event: { type: "settleLeaving", known: [{ id: 1, value: { id: "known" } }] } },
  doneRequested: { event: { type: "doneRequested", known: [] } },
  saveAll: { event: { type: "saveAll" } },
  "saveAll (list write on its way)": { event: { type: "saveAll" }, world: { busy: [SLOT] } },
  finishStop: { event: { type: "finishStop" } },
  finishDiscard: { event: { type: "finishDiscard" } },
  finishSettled: { event: { type: "finishSettled", failed: false } },
  "finishSettled (a save failed)": { event: { type: "finishSettled", failed: true } },
  done: { event: { type: "done" } },
  destroy: { event: { type: "destroy" } },
  "Discard (success)": { event: { type: "pageDrop", reason: "discard", found: [1] } },
  "Restore (success)": { event: { type: "pageDrop", reason: "restore", found: [1] } },
  itemRemoved: { event: { type: "itemRemoved", key: KEY, itemPath: "gallery.2" } },
  "listLanded (its list)": { event: { type: "listLanded", key: KEY, path: "gallery" } },
  "listLanded (elsewhere)": { event: { type: "listLanded", key: KEY, path: "gallery.2.tags" } },
  catchUp: { event: { type: "catchUp", key: KEY, theirs: theirsDoc, skip: [] } },
  "catchUp (a save on its way)": { event: { type: "catchUp", key: KEY, theirs: theirsDoc, skip: [SLOT] } },
  "refreshed (still editable)": { event: { type: "refreshed", editable: [KEY] } },
  "refreshed (gone or not editable)": { event: { type: "refreshed", editable: [] } },
  publishOpened: { event: { type: "publishOpened", readyToastShowing: true } },
  publishClosed: { event: { type: "publishClosed" } },
} satisfies Record<string, Column>;
type ColumnName = keyof typeof COLUMNS;

/** A cell: the row the slot's entry ends in, and the effects that matter, in order (`changed` and `guard` left out). */
type Cell = readonly [After, string];

function rowOf(state: CoreState, facts: World): After {
  const found = state.entries.find((candidate) => candidate.slotId === SLOT);
  if (!found) return "none";
  if (found.broken) return "broken";
  if (found.ready && found.failureTold) return found.told === "ready" ? "toldAfterFailure" : "readyAfterFailure";
  if (found.ready) return found.told === "ready" ? "told" : "ready";
  if (facts.failed.has(found.id)) return found.told === "failed" ? "failed" : "untold";
  return found.leaving ? "leaving" : "running";
}

function said(effect: CoreEffect): string | undefined {
  switch (effect.kind) {
    case "changed":
    case "guard":
      return undefined;
    case "release":
      return effect.abort ? "stop" : "release";
    case "abort":
      return "abortOrphan";
    case "hideReady":
      return effect.clear ? "hideReady" : "hideReadyKeep";
    case "tellReady":
      return effect.show ? "toastReady" : "announceReady";
    case "note":
      return `note:${effect.reason}:${effect.entries.length}`;
    case "announce":
      return "listBusy";
    case "next":
      return `next:${effect.next}`;
    default:
      return effect.kind;
  }
}

const summary = (effects: readonly CoreEffect[]) =>
  effects
    .map(said)
    .filter((text) => text !== undefined)
    .join(" ");

function run(row: Row, column: Column) {
  const state = ROWS[row];
  const prepared = column.prep ? column.prep(state) : state;
  const facts = world({ ...ROW_WORLD[row], ...column.world });
  return { ...step(prepared, { ...column.event, world: facts } as CoreEvent), facts };
}

// Shared cells: rows that behave alike on most columns.
const NOTHING = (row: After): Cell => [row, ""];

/** The lifecycle table, one cell per row and column (media-core.ts's header says why each is so). */
const TABLE: Record<Row, Record<ColumnName, Cell>> = {
  none: {
    "handOver (another task)": ["leaving", "claim expireLeaving"],
    "handOver (the same task)": ["leaving", "claim expireLeaving"],
    "handOver (ready at hand-over)": ["none", "claim remember commit release"],
    "taskState running": NOTHING("none"),
    "taskState failed": NOTHING("none"),
    taskDone: NOTHING("none"),
    "taskDone (popover open)": NOTHING("none"),
    "taskDone (sheet open)": NOTHING("none"),
    "taskFailed (abort)": NOTHING("none"),
    "taskFailed (broken)": NOTHING("none"),
    leavingExpired: NOTHING("none"),
    popoverOpened: NOTHING("none"),
    popoverCommit: NOTHING("none"),
    popoverCancel: NOTHING("none"),
    discardUpload: NOTHING("none"),
    "orphan (another task)": ["none", "abortOrphan"],
    "orphan (the slot's task)": ["none", "abortOrphan"],
    toastSave: NOTHING("none"),
    "toastSave (list write on its way)": NOTHING("none"),
    "toastSave (address gone)": NOTHING("none"),
    "toastSave (popover open)": NOTHING("none"),
    saveAfterClose: NOTHING("none"),
    "saveAfterClose (popover still listed)": NOTHING("none"),
    "saveAfterClose (address gone)": NOTHING("none"),
    toastOpen: NOTHING("none"),
    offer: NOTHING("none"),
    "offer (popover open)": NOTHING("none"),
    "offer (Publish open)": NOTHING("none"),
    "settleLeaving (value known)": NOTHING("none"),
    doneRequested: ["none", "next:done"],
    saveAll: NOTHING("none"),
    "saveAll (list write on its way)": NOTHING("none"),
    finishStop: ["none", "next:done"],
    finishDiscard: NOTHING("none"),
    finishSettled: ["none", "next:done"],
    "finishSettled (a save failed)": ["none", "next:close"],
    done: NOTHING("none"),
    destroy: NOTHING("none"),
    "Discard (success)": ["none", "note:discard:0"],
    "Restore (success)": ["none", "note:restore:0"],
    itemRemoved: ["none", "note:remove:0"],
    "listLanded (its list)": NOTHING("none"),
    "listLanded (elsewhere)": NOTHING("none"),
    catchUp: NOTHING("none"),
    "catchUp (a save on its way)": NOTHING("none"),
    "refreshed (still editable)": NOTHING("none"),
    "refreshed (gone or not editable)": NOTHING("none"),
    publishOpened: NOTHING("none"),
    publishClosed: NOTHING("none"),
  },
  running: {
    "handOver (another task)": ["leaving", "stop claim expireLeaving"],
    "handOver (the same task)": ["leaving", "expireLeaving"],
    "handOver (ready at hand-over)": ["none", "stop claim remember commit release"],
    "taskState running": NOTHING("running"),
    "taskState failed": ["failed", "tellFailed"],
    taskDone: ["told", "remember toastReady"],
    "taskDone (popover open)": ["ready", "remember"],
    "taskDone (sheet open)": ["told", "remember toastReady"],
    "taskFailed (abort)": ["none", "release"],
    "taskFailed (broken)": ["broken", "unsubscribe tellFailed"],
    leavingExpired: NOTHING("running"),
    popoverOpened: NOTHING("running"),
    popoverCommit: ["none", "stop"],
    popoverCancel: ["none", "stop"],
    discardUpload: ["none", "stop"],
    "orphan (another task)": ["running", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("running"),
    toastSave: NOTHING("running"),
    "toastSave (list write on its way)": NOTHING("running"),
    "toastSave (address gone)": NOTHING("running"),
    "toastSave (popover open)": NOTHING("running"),
    saveAfterClose: NOTHING("running"),
    "saveAfterClose (popover still listed)": NOTHING("running"),
    "saveAfterClose (address gone)": NOTHING("running"),
    toastOpen: ["running", "open"],
    offer: NOTHING("running"),
    "offer (popover open)": NOTHING("running"),
    "offer (Publish open)": NOTHING("running"),
    "settleLeaving (value known)": NOTHING("running"),
    doneRequested: ["running", "next:sheet"],
    saveAll: NOTHING("running"),
    "saveAll (list write on its way)": NOTHING("running"),
    finishStop: ["none", "stop next:done"],
    finishDiscard: ["none", "stop"],
    finishSettled: ["running", "next:sync"],
    "finishSettled (a save failed)": ["running", "next:close"],
    done: ["none", "stop"],
    destroy: ["none", "stop"],
    "Discard (success)": ["none", "stop note:discard:1"],
    "Restore (success)": ["none", "stop note:restore:1"],
    itemRemoved: ["none", "stop note:remove:1"],
    "listLanded (its list)": ["none", "stop note:list:1"],
    "listLanded (elsewhere)": NOTHING("running"),
    catchUp: NOTHING("running"),
    "catchUp (a save on its way)": NOTHING("running"),
    "refreshed (still editable)": NOTHING("running"),
    "refreshed (gone or not editable)": ["none", "stop note:refresh:1"],
    publishOpened: NOTHING("running"),
    publishClosed: NOTHING("running"),
  },
  leaving: {
    "handOver (another task)": ["leaving", "stop claim expireLeaving"],
    "handOver (the same task)": ["leaving", "expireLeaving"],
    "handOver (ready at hand-over)": ["none", "stop claim remember commit release"],
    "taskState running": NOTHING("leaving"),
    "taskState failed": ["failed", "tellFailed"],
    taskDone: ["none", "remember commit release"],
    "taskDone (popover open)": ["ready", "remember"],
    "taskDone (sheet open)": ["told", "remember toastReady"],
    "taskFailed (abort)": ["none", "release"],
    "taskFailed (broken)": ["broken", "unsubscribe tellFailed"],
    leavingExpired: NOTHING("running"),
    popoverOpened: NOTHING("leaving"),
    popoverCommit: ["none", "stop"],
    popoverCancel: ["none", "stop"],
    discardUpload: ["none", "stop"],
    "orphan (another task)": ["leaving", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("leaving"),
    toastSave: NOTHING("leaving"),
    "toastSave (list write on its way)": NOTHING("leaving"),
    "toastSave (address gone)": NOTHING("leaving"),
    "toastSave (popover open)": NOTHING("leaving"),
    saveAfterClose: NOTHING("leaving"),
    "saveAfterClose (popover still listed)": NOTHING("leaving"),
    "saveAfterClose (address gone)": NOTHING("leaving"),
    toastOpen: ["leaving", "open"],
    offer: NOTHING("leaving"),
    "offer (popover open)": NOTHING("leaving"),
    "offer (Publish open)": NOTHING("leaving"),
    "settleLeaving (value known)": ["none", "remember commit release"],
    doneRequested: ["running", "next:sheet"],
    saveAll: NOTHING("leaving"),
    "saveAll (list write on its way)": NOTHING("leaving"),
    finishStop: ["none", "stop next:done"],
    finishDiscard: ["none", "stop"],
    finishSettled: ["leaving", "next:sync"],
    "finishSettled (a save failed)": ["leaving", "next:close"],
    done: ["none", "stop"],
    destroy: ["none", "stop"],
    "Discard (success)": ["none", "stop note:discard:1"],
    "Restore (success)": ["none", "stop note:restore:1"],
    itemRemoved: ["none", "stop note:remove:1"],
    "listLanded (its list)": ["none", "stop note:list:1"],
    "listLanded (elsewhere)": NOTHING("leaving"),
    catchUp: NOTHING("leaving"),
    "catchUp (a save on its way)": NOTHING("leaving"),
    "refreshed (still editable)": NOTHING("leaving"),
    "refreshed (gone or not editable)": ["none", "stop note:refresh:1"],
    publishOpened: NOTHING("leaving"),
    publishClosed: NOTHING("leaving"),
  },
  ready: {
    "handOver (another task)": ["leaving", "stop claim expireLeaving"],
    "handOver (the same task)": ["none", "commit release"],
    "handOver (ready at hand-over)": ["none", "stop claim remember commit release"],
    "taskState running": NOTHING("ready"),
    "taskState failed": NOTHING("ready"),
    taskDone: NOTHING("ready"),
    "taskDone (popover open)": NOTHING("ready"),
    "taskDone (sheet open)": NOTHING("ready"),
    "taskFailed (abort)": NOTHING("ready"),
    "taskFailed (broken)": NOTHING("ready"),
    leavingExpired: NOTHING("ready"),
    popoverOpened: NOTHING("ready"),
    popoverCommit: ["none", "release"],
    popoverCancel: NOTHING("ready"),
    discardUpload: ["none", "release"],
    "orphan (another task)": ["ready", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("ready"),
    toastSave: ["none", "commit release"],
    "toastSave (list write on its way)": ["ready", "listBusy"],
    "toastSave (address gone)": ["none", "release itemGone"],
    "toastSave (popover open)": ["ready", "closePopover"],
    saveAfterClose: ["none", "commit release"],
    "saveAfterClose (popover still listed)": ["none", "commit release"],
    "saveAfterClose (address gone)": ["none", "release itemGone"],
    toastOpen: ["ready", "open"],
    offer: ["told", "toastReady"],
    "offer (popover open)": NOTHING("ready"),
    "offer (Publish open)": NOTHING("ready"),
    "settleLeaving (value known)": NOTHING("ready"),
    doneRequested: ["ready", "next:sheet"],
    saveAll: ["none", "commit release"],
    "saveAll (list write on its way)": ["ready", "listBusy"],
    finishStop: ["ready", "next:sync"],
    finishDiscard: ["none", "release"],
    finishSettled: ["ready", "next:sync"],
    "finishSettled (a save failed)": ["ready", "next:close"],
    done: ["none", "release"],
    destroy: ["none", "release"],
    "Discard (success)": ["none", "release note:discard:1"],
    "Restore (success)": ["none", "release note:restore:1"],
    itemRemoved: ["none", "release note:remove:1"],
    "listLanded (its list)": ["none", "release note:list:1"],
    "listLanded (elsewhere)": NOTHING("ready"),
    catchUp: NOTHING("ready"),
    "catchUp (a save on its way)": NOTHING("ready"),
    "refreshed (still editable)": NOTHING("ready"),
    "refreshed (gone or not editable)": ["none", "release note:refresh:1"],
    publishOpened: NOTHING("ready"),
    publishClosed: NOTHING("ready"),
  },
  told: {
    "handOver (another task)": ["leaving", "stop hideReady claim expireLeaving"],
    "handOver (the same task)": ["none", "commit release hideReady"],
    "handOver (ready at hand-over)": ["none", "stop hideReady claim remember commit release"],
    "taskState running": NOTHING("told"),
    "taskState failed": NOTHING("told"),
    taskDone: NOTHING("told"),
    "taskDone (popover open)": NOTHING("told"),
    "taskDone (sheet open)": NOTHING("told"),
    "taskFailed (abort)": NOTHING("told"),
    "taskFailed (broken)": NOTHING("told"),
    leavingExpired: NOTHING("told"),
    popoverOpened: ["told", "hideReadyKeep"],
    popoverCommit: ["none", "release hideReady"],
    popoverCancel: NOTHING("told"),
    discardUpload: ["none", "release hideReady"],
    "orphan (another task)": ["told", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("told"),
    toastSave: ["none", "commit release hideReady"],
    "toastSave (list write on its way)": ["told", "listBusy"],
    "toastSave (address gone)": ["none", "release hideReady itemGone"],
    "toastSave (popover open)": ["told", "closePopover"],
    saveAfterClose: ["none", "commit release hideReady"],
    "saveAfterClose (popover still listed)": ["none", "commit release hideReady"],
    "saveAfterClose (address gone)": ["none", "release hideReady itemGone"],
    toastOpen: ["told", "hideReadyKeep open"],
    offer: NOTHING("told"),
    "offer (popover open)": NOTHING("told"),
    "offer (Publish open)": NOTHING("told"),
    "settleLeaving (value known)": NOTHING("told"),
    doneRequested: ["told", "next:sheet"],
    saveAll: ["none", "commit release hideReady"],
    "saveAll (list write on its way)": ["told", "listBusy"],
    finishStop: ["told", "next:sync"],
    finishDiscard: ["none", "release hideReady"],
    finishSettled: ["told", "next:sync"],
    "finishSettled (a save failed)": ["told", "next:close"],
    done: ["none", "release hideReady"],
    destroy: ["none", "release hideReady"],
    "Discard (success)": ["none", "release hideReady note:discard:1"],
    "Restore (success)": ["none", "release hideReady note:restore:1"],
    itemRemoved: ["none", "release hideReady note:remove:1"],
    "listLanded (its list)": ["none", "release hideReady note:list:1"],
    "listLanded (elsewhere)": NOTHING("told"),
    catchUp: NOTHING("told"),
    "catchUp (a save on its way)": NOTHING("told"),
    "refreshed (still editable)": NOTHING("told"),
    "refreshed (gone or not editable)": ["none", "release hideReady note:refresh:1"],
    publishOpened: ["ready", "hideReady"],
    publishClosed: NOTHING("told"),
  },
  failed: {
    "handOver (another task)": ["leaving", "stop hideFailure claim expireLeaving"],
    "handOver (the same task)": ["failed", "expireLeaving"],
    "handOver (ready at hand-over)": ["none", "stop hideFailure claim remember commit release"],
    "taskState running": ["running", "hideFailure"],
    "taskState failed": NOTHING("failed"),
    taskDone: ["toldAfterFailure", "remember toastReady"],
    "taskDone (popover open)": ["readyAfterFailure", "remember"],
    "taskDone (sheet open)": ["toldAfterFailure", "remember toastReady"],
    "taskFailed (abort)": ["none", "release hideFailure"],
    "taskFailed (broken)": ["broken", "unsubscribe"],
    leavingExpired: NOTHING("failed"),
    popoverOpened: NOTHING("failed"),
    popoverCommit: ["none", "stop hideFailure"],
    popoverCancel: ["none", "stop hideFailure"],
    discardUpload: ["none", "stop hideFailure"],
    "orphan (another task)": ["failed", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("failed"),
    toastSave: NOTHING("failed"),
    "toastSave (list write on its way)": NOTHING("failed"),
    "toastSave (address gone)": NOTHING("failed"),
    "toastSave (popover open)": NOTHING("failed"),
    saveAfterClose: NOTHING("failed"),
    "saveAfterClose (popover still listed)": NOTHING("failed"),
    "saveAfterClose (address gone)": NOTHING("failed"),
    toastOpen: ["failed", "open"],
    offer: NOTHING("failed"),
    "offer (popover open)": NOTHING("failed"),
    "offer (Publish open)": NOTHING("failed"),
    "settleLeaving (value known)": NOTHING("failed"),
    doneRequested: ["failed", "next:done"],
    saveAll: NOTHING("failed"),
    "saveAll (list write on its way)": NOTHING("failed"),
    finishStop: ["none", "stop hideFailure next:done"],
    finishDiscard: ["none", "stop hideFailure"],
    finishSettled: ["failed", "next:done"],
    "finishSettled (a save failed)": ["failed", "next:close"],
    done: ["none", "stop hideFailure"],
    destroy: ["none", "stop hideFailure"],
    "Discard (success)": ["none", "stop hideFailure note:discard:0"],
    "Restore (success)": ["none", "stop hideFailure note:restore:0"],
    itemRemoved: ["none", "stop hideFailure note:remove:0"],
    "listLanded (its list)": ["none", "stop hideFailure"],
    "listLanded (elsewhere)": NOTHING("failed"),
    catchUp: NOTHING("failed"),
    "catchUp (a save on its way)": NOTHING("failed"),
    "refreshed (still editable)": NOTHING("failed"),
    "refreshed (gone or not editable)": ["none", "stop hideFailure"],
    publishOpened: NOTHING("failed"),
    publishClosed: NOTHING("failed"),
  },
  untold: {
    "handOver (another task)": ["leaving", "stop claim expireLeaving"],
    "handOver (the same task)": ["untold", "expireLeaving"],
    "handOver (ready at hand-over)": ["none", "stop claim remember commit release"],
    "taskState running": NOTHING("running"),
    "taskState failed": NOTHING("untold"),
    taskDone: ["told", "remember toastReady"],
    "taskDone (popover open)": ["ready", "remember"],
    "taskDone (sheet open)": ["told", "remember toastReady"],
    "taskFailed (abort)": ["none", "release"],
    "taskFailed (broken)": ["broken", "unsubscribe"],
    leavingExpired: NOTHING("untold"),
    popoverOpened: NOTHING("untold"),
    popoverCommit: ["none", "stop"],
    popoverCancel: ["none", "stop"],
    discardUpload: ["none", "stop"],
    "orphan (another task)": ["untold", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("untold"),
    toastSave: NOTHING("untold"),
    "toastSave (list write on its way)": NOTHING("untold"),
    "toastSave (address gone)": NOTHING("untold"),
    "toastSave (popover open)": NOTHING("untold"),
    saveAfterClose: NOTHING("untold"),
    "saveAfterClose (popover still listed)": NOTHING("untold"),
    "saveAfterClose (address gone)": NOTHING("untold"),
    toastOpen: ["untold", "open"],
    offer: ["failed", "tellFailed"],
    "offer (popover open)": NOTHING("untold"),
    "offer (Publish open)": ["failed", "tellFailed"],
    "settleLeaving (value known)": NOTHING("untold"),
    doneRequested: ["untold", "next:done"],
    saveAll: NOTHING("untold"),
    "saveAll (list write on its way)": NOTHING("untold"),
    finishStop: ["none", "stop next:done"],
    finishDiscard: ["none", "stop"],
    finishSettled: ["untold", "next:done"],
    "finishSettled (a save failed)": ["untold", "next:close"],
    done: ["none", "stop"],
    destroy: ["none", "stop"],
    "Discard (success)": ["none", "stop note:discard:0"],
    "Restore (success)": ["none", "stop note:restore:0"],
    itemRemoved: ["none", "stop note:remove:0"],
    "listLanded (its list)": ["none", "stop"],
    "listLanded (elsewhere)": NOTHING("untold"),
    catchUp: NOTHING("untold"),
    "catchUp (a save on its way)": NOTHING("untold"),
    "refreshed (still editable)": NOTHING("untold"),
    "refreshed (gone or not editable)": ["none", "stop"],
    publishOpened: NOTHING("untold"),
    publishClosed: NOTHING("untold"),
  },
  broken: {
    "handOver (another task)": ["leaving", "stop hideFailure claim expireLeaving"],
    "handOver (the same task)": ["broken", "expireLeaving"],
    "handOver (ready at hand-over)": ["none", "stop hideFailure claim remember commit release"],
    "taskState running": NOTHING("broken"),
    "taskState failed": NOTHING("broken"),
    taskDone: NOTHING("broken"),
    "taskDone (popover open)": NOTHING("broken"),
    "taskDone (sheet open)": NOTHING("broken"),
    "taskFailed (abort)": NOTHING("broken"),
    "taskFailed (broken)": NOTHING("broken"),
    leavingExpired: NOTHING("broken"),
    popoverOpened: ["none", "stop hideFailure"],
    popoverCommit: ["none", "stop hideFailure"],
    popoverCancel: ["none", "stop hideFailure"],
    discardUpload: ["none", "stop hideFailure"],
    "orphan (another task)": ["broken", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("broken"),
    toastSave: NOTHING("broken"),
    "toastSave (list write on its way)": NOTHING("broken"),
    "toastSave (address gone)": NOTHING("broken"),
    "toastSave (popover open)": NOTHING("broken"),
    saveAfterClose: NOTHING("broken"),
    "saveAfterClose (popover still listed)": NOTHING("broken"),
    "saveAfterClose (address gone)": NOTHING("broken"),
    toastOpen: ["broken", "open"],
    offer: NOTHING("broken"),
    "offer (popover open)": NOTHING("broken"),
    "offer (Publish open)": NOTHING("broken"),
    "settleLeaving (value known)": NOTHING("broken"),
    doneRequested: ["broken", "next:done"],
    saveAll: NOTHING("broken"),
    "saveAll (list write on its way)": NOTHING("broken"),
    finishStop: ["none", "stop hideFailure next:done"],
    finishDiscard: ["none", "stop hideFailure"],
    finishSettled: ["broken", "next:done"],
    "finishSettled (a save failed)": ["broken", "next:close"],
    done: ["none", "stop hideFailure"],
    destroy: ["none", "stop hideFailure"],
    "Discard (success)": ["none", "stop hideFailure note:discard:0"],
    "Restore (success)": ["none", "stop hideFailure note:restore:0"],
    itemRemoved: ["none", "stop hideFailure note:remove:0"],
    "listLanded (its list)": ["none", "stop hideFailure"],
    "listLanded (elsewhere)": NOTHING("broken"),
    catchUp: NOTHING("broken"),
    "catchUp (a save on its way)": NOTHING("broken"),
    "refreshed (still editable)": NOTHING("broken"),
    "refreshed (gone or not editable)": ["none", "stop hideFailure"],
    publishOpened: NOTHING("broken"),
    publishClosed: NOTHING("broken"),
  },
  readyAfterFailure: {
    "handOver (another task)": ["leaving", "stop hideFailure claim expireLeaving"],
    "handOver (the same task)": ["none", "commit release hideFailure"],
    "handOver (ready at hand-over)": ["none", "stop hideFailure claim remember commit release"],
    "taskState running": NOTHING("readyAfterFailure"),
    "taskState failed": NOTHING("readyAfterFailure"),
    taskDone: NOTHING("readyAfterFailure"),
    "taskDone (popover open)": NOTHING("readyAfterFailure"),
    "taskDone (sheet open)": NOTHING("readyAfterFailure"),
    "taskFailed (abort)": NOTHING("readyAfterFailure"),
    "taskFailed (broken)": NOTHING("readyAfterFailure"),
    leavingExpired: NOTHING("readyAfterFailure"),
    popoverOpened: NOTHING("readyAfterFailure"),
    popoverCommit: ["none", "release hideFailure"],
    popoverCancel: NOTHING("readyAfterFailure"),
    discardUpload: ["none", "release hideFailure"],
    "orphan (another task)": ["readyAfterFailure", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("readyAfterFailure"),
    toastSave: ["none", "commit release hideFailure"],
    "toastSave (list write on its way)": ["readyAfterFailure", "listBusy"],
    "toastSave (address gone)": ["none", "release hideFailure itemGone"],
    "toastSave (popover open)": ["readyAfterFailure", "closePopover"],
    saveAfterClose: ["none", "commit release hideFailure"],
    "saveAfterClose (popover still listed)": ["none", "commit release hideFailure"],
    "saveAfterClose (address gone)": ["none", "release hideFailure itemGone"],
    toastOpen: ["readyAfterFailure", "open"],
    offer: ["toldAfterFailure", "toastReady"],
    "offer (popover open)": NOTHING("readyAfterFailure"),
    "offer (Publish open)": NOTHING("readyAfterFailure"),
    "settleLeaving (value known)": NOTHING("readyAfterFailure"),
    doneRequested: ["readyAfterFailure", "next:sheet"],
    saveAll: ["none", "commit release hideFailure"],
    "saveAll (list write on its way)": ["readyAfterFailure", "listBusy"],
    finishStop: ["readyAfterFailure", "next:sync"],
    finishDiscard: ["none", "release hideFailure"],
    finishSettled: ["readyAfterFailure", "next:sync"],
    "finishSettled (a save failed)": ["readyAfterFailure", "next:close"],
    done: ["none", "release hideFailure"],
    destroy: ["none", "release hideFailure"],
    "Discard (success)": ["none", "release hideFailure note:discard:1"],
    "Restore (success)": ["none", "release hideFailure note:restore:1"],
    itemRemoved: ["none", "release hideFailure note:remove:1"],
    "listLanded (its list)": ["none", "release hideFailure note:list:1"],
    "listLanded (elsewhere)": NOTHING("readyAfterFailure"),
    catchUp: NOTHING("readyAfterFailure"),
    "catchUp (a save on its way)": NOTHING("readyAfterFailure"),
    "refreshed (still editable)": NOTHING("readyAfterFailure"),
    "refreshed (gone or not editable)": ["none", "release hideFailure note:refresh:1"],
    publishOpened: NOTHING("readyAfterFailure"),
    publishClosed: NOTHING("readyAfterFailure"),
  },
  toldAfterFailure: {
    "handOver (another task)": ["leaving", "stop hideFailure hideReady claim expireLeaving"],
    "handOver (the same task)": ["none", "commit release hideFailure hideReady"],
    "handOver (ready at hand-over)": ["none", "stop hideFailure hideReady claim remember commit release"],
    "taskState running": NOTHING("toldAfterFailure"),
    "taskState failed": NOTHING("toldAfterFailure"),
    taskDone: NOTHING("toldAfterFailure"),
    "taskDone (popover open)": NOTHING("toldAfterFailure"),
    "taskDone (sheet open)": NOTHING("toldAfterFailure"),
    "taskFailed (abort)": NOTHING("toldAfterFailure"),
    "taskFailed (broken)": NOTHING("toldAfterFailure"),
    leavingExpired: NOTHING("toldAfterFailure"),
    popoverOpened: ["toldAfterFailure", "hideReadyKeep"],
    popoverCommit: ["none", "release hideFailure hideReady"],
    popoverCancel: NOTHING("toldAfterFailure"),
    discardUpload: ["none", "release hideFailure hideReady"],
    "orphan (another task)": ["toldAfterFailure", "abortOrphan"],
    "orphan (the slot's task)": NOTHING("toldAfterFailure"),
    toastSave: ["none", "commit release hideFailure hideReady"],
    "toastSave (list write on its way)": ["toldAfterFailure", "listBusy"],
    "toastSave (address gone)": ["none", "release hideFailure hideReady itemGone"],
    "toastSave (popover open)": ["toldAfterFailure", "closePopover"],
    saveAfterClose: ["none", "commit release hideFailure hideReady"],
    "saveAfterClose (popover still listed)": ["none", "commit release hideFailure hideReady"],
    "saveAfterClose (address gone)": ["none", "release hideFailure hideReady itemGone"],
    toastOpen: ["toldAfterFailure", "hideReadyKeep open"],
    offer: NOTHING("toldAfterFailure"),
    "offer (popover open)": NOTHING("toldAfterFailure"),
    "offer (Publish open)": NOTHING("toldAfterFailure"),
    "settleLeaving (value known)": NOTHING("toldAfterFailure"),
    doneRequested: ["toldAfterFailure", "next:sheet"],
    saveAll: ["none", "commit release hideFailure hideReady"],
    "saveAll (list write on its way)": ["toldAfterFailure", "listBusy"],
    finishStop: ["toldAfterFailure", "next:sync"],
    finishDiscard: ["none", "release hideFailure hideReady"],
    finishSettled: ["toldAfterFailure", "next:sync"],
    "finishSettled (a save failed)": ["toldAfterFailure", "next:close"],
    done: ["none", "release hideFailure hideReady"],
    destroy: ["none", "release hideFailure hideReady"],
    "Discard (success)": ["none", "release hideFailure hideReady note:discard:1"],
    "Restore (success)": ["none", "release hideFailure hideReady note:restore:1"],
    itemRemoved: ["none", "release hideFailure hideReady note:remove:1"],
    "listLanded (its list)": ["none", "release hideFailure hideReady note:list:1"],
    "listLanded (elsewhere)": NOTHING("toldAfterFailure"),
    catchUp: NOTHING("toldAfterFailure"),
    "catchUp (a save on its way)": NOTHING("toldAfterFailure"),
    "refreshed (still editable)": NOTHING("toldAfterFailure"),
    "refreshed (gone or not editable)": ["none", "release hideFailure hideReady note:refresh:1"],
    publishOpened: ["readyAfterFailure", "hideReady"],
    publishClosed: NOTHING("toldAfterFailure"),
  },
};

describe("the lifecycle table", () => {
  for (const row of Object.keys(TABLE) as Row[]) {
    describe(row, () => {
      for (const column of Object.keys(COLUMNS) as ColumnName[]) {
        const [after, effects] = TABLE[row][column];
        test(`${row} × ${column} → ${after}${effects ? `: ${effects}` : ""}`, () => {
          const result = run(row, COLUMNS[column]);
          expect([rowOf(result.state, result.facts), summary(result.effects)]).toEqual([after, effects]);
        });
      }
    });
  }
});

// ---------- What the cells carry ----------

describe("what a commit carries (rule 3)", () => {
  test("the ready value, the value the widget started from, and the document a catch-up marked it with", () => {
    const marked = step(ROWS.ready, {
      type: "catchUp",
      key: KEY,
      theirs: theirsDoc,
      skip: [],
      world: world(),
    }).state;
    const { effects } = step(marked, { type: "toastSave", id: 1, world: world() });
    expect(effects.find((effect) => effect.kind === "commit")).toEqual({
      kind: "commit",
      id: 1,
      key: KEY,
      path: "gallery.2.photo",
      fieldType: "media",
      initial: { id: "old" },
      theirs: theirsDoc,
      value: { id: "new" },
    });
  });

  test("a hand-over of the same task keeps the entry's starting value and takes the popover's mark", () => {
    const { effects } = step(ROWS.ready, {
      ...handOver(1),
      initial: { id: "other" },
      theirs: theirsDoc,
      world: world(),
    } as CoreEvent);
    const commit = effects.find((effect) => effect.kind === "commit");
    expect(commit).toMatchObject({ initial: { id: "old" }, theirs: theirsDoc });
  });
});

describe("telling (rule 2)", () => {
  test("one ready toast, naming the newest; the others are marked told", () => {
    const older = entry({ id: 1, slotId: "a", ready: { value: 1 }, readySeq: 1 });
    const newer = entry({ id: 2, taskId: 2, slotId: "b", ready: { value: 2 }, readySeq: 2 });
    const state: CoreState = { ...initialCore, entries: [newer, older], nextId: 3, readySeq: 2, guard: true };
    const { state: after, effects } = step(state, { type: "offer", world: world() });
    expect(effects.filter((effect) => effect.kind === "tellReady")).toEqual([
      { kind: "tellReady", id: 2, label: "Photo", show: true },
    ]);
    expect(after.entries.map((one) => one.told)).toEqual(["ready", "ready"]);
    expect(after.readyToast).toBe(2);
  });

  test("over an error toast a ready value is only announced, and no ready toast is recorded", () => {
    const { state, effects } = step(ROWS.running, {
      type: "taskDone",
      id: 1,
      value: "v",
      world: world({ errorShowing: true }),
    });
    expect(summary(effects)).toBe("remember announceReady");
    expect(state.readyToast).toBeUndefined();
  });

  test("a failure told in the same step leaves an error toast showing: the ready toast after it only announces", () => {
    const failed = entry({ id: 1, slotId: "a", inSet: false });
    const ready = entry({ id: 2, taskId: 2, slotId: "b", ready: { value: 1 }, readySeq: 1 });
    const state: CoreState = { ...initialCore, entries: [failed, ready], nextId: 3, readySeq: 1, guard: true };
    const { state: after, effects } = step(state, { type: "offer", world: world({ failed: failing(1) }) });
    expect(summary(effects)).toBe("tellFailed announceReady");
    expect(after.readyToast).toBeUndefined();
  });

  test("a leaving task ready behind a Publish sheet is neither saved nor told", () => {
    const publishing = { ...ROWS.leaving, publishing: true };
    const { effects } = step(publishing, { type: "taskDone", id: 1, value: "v", world: world({ sheetOpen: true }) });
    expect(summary(effects)).toBe("remember");
  });

  test("nothing is shown, told or saved once the mount is destroyed; the task still lets go", () => {
    const { effects } = step(ROWS.leaving, { type: "taskDone", id: 1, value: "v", world: world({ destroyed: true }) });
    expect(summary(effects)).toBe("remember");
    const failed = step(ROWS.running, {
      type: "taskState",
      id: 1,
      world: world({ destroyed: true, failed: failing(1) }),
    });
    expect(summary(failed.effects)).toBe("");
  });

  test("offer does nothing while not editing", () => {
    expect(summary(step(ROWS.untold, { type: "offer", world: world({ editing: false }) }).effects)).toBe("");
  });
});

describe("the registry", () => {
  test("after destroy(), a hand-over is aborted and claims nothing (rule 7)", () => {
    const closed = step(ROWS.none, { type: "destroy", world: world() }).state;
    const { state, effects } = step(closed, { ...handOver(3), world: world() } as CoreEvent);
    expect(summary(effects)).toBe("abortOrphan");
    expect(state.entries).toEqual([]);
  });

  test("the unload guard follows the pending set (rule 7)", () => {
    const on = step(ROWS.none, { ...handOver(1), world: world() } as CoreEvent);
    expect(on.effects).toContainEqual({ kind: "guard", on: true });
    const off = step(on.state, { type: "taskState", id: 1, world: world({ failed: failing(1) }) });
    expect(off.effects).toContainEqual({ kind: "guard", on: false });
  });

  test("a task already failed at hand-over leaves the pending set at once and is told", () => {
    const failed = { ...handOver(1), failed: FAILED_STATE } as Input;
    const { state, effects } = step(ROWS.none, { ...failed, world: world() } as CoreEvent);
    expect(summary(effects)).toBe("claim tellFailed expireLeaving");
    expect(state.guard).toBe(false);
  });

  test("effects carry what the shell needs: an entry the same step released is not looked up (E3, failed)", () => {
    const failedReady = { ...handOver(1, { value: { id: "known" } }), failed: FAILED_STATE } as Input;
    const { state, effects } = step(ROWS.none, { ...failedReady, world: world() } as CoreEvent);
    expect(summary(effects)).toBe("claim tellFailed remember commit release hideFailure");
    expect(state.entries).toEqual([]);
    expect(effects).toContainEqual(
      expect.objectContaining({
        kind: "tellFailed",
        id: 1,
        entry: expect.objectContaining({ id: 1, taskId: 1, broken: false, label: "Photo" }),
        state: FAILED_STATE,
      }),
    );
    expect(effects).toContainEqual({ kind: "remember", id: 1, taskId: 1, key: KEY });
    const told = step(ROWS.running, { type: "taskDone", id: 1, value: "v", world: world() });
    expect(told.effects).toContainEqual({ kind: "tellReady", id: 1, label: "Photo", show: true });
  });

  test("a page event names only the pending entries it dropped", () => {
    const running = entry({ id: 1, slotId: "a" });
    const failed = entry({ id: 2, taskId: 2, slotId: "b", inSet: false });
    const state: CoreState = { ...initialCore, entries: [running, failed], nextId: 3, guard: true };
    const { effects } = step(state, { type: "refreshed", editable: [], world: world({ failed: failing(2) }) });
    const note = effects.find((effect) => effect.kind === "note");
    expect(note?.kind === "note" && note.entries.map((one) => one.id)).toEqual([1]);
  });

  test("Discard and Restore drop only the entries they found when they started", () => {
    const later = entry({ id: 5, taskId: 5 });
    const { state } = step(withEntry(later), { type: "pageDrop", reason: "discard", found: [1], world: world() });
    expect(state.entries.map((one) => one.id)).toEqual([5]);
  });
});

describe("facts read fresh at each event (PR #67 review, round 2)", () => {
  test("a task whose state says failed counts as failed at the next event, with no taskState event before it", () => {
    // A host task with a `state` getter and no `subscribe`: only the world says it failed.
    const { effects } = step(ROWS.running, { type: "doneRequested", known: [], world: world({ failed: failing(1) }) });
    expect(summary(effects)).toBe("next:done");
  });

  test("the same entry counts as running again once its task's state no longer says failed", () => {
    const { effects } = step(ROWS.untold, { type: "doneRequested", known: [], world: world() });
    expect(summary(effects)).toBe("next:sheet");
  });

  test("a failure is told with the state it was decided from", () => {
    const { effects } = step(ROWS.running, { type: "taskState", id: 1, world: world({ failed: failing(1) }) });
    expect(effects).toContainEqual(expect.objectContaining({ kind: "tellFailed", id: 1, state: FAILED_STATE }));
  });

  test("a broken entry is told without a task state: the shell says what a broken task shows", () => {
    const { effects } = step(ROWS.running, {
      type: "taskFailed",
      id: 1,
      abort: false,
      world: world({ failed: failing(1) }),
    });
    const told = effects.find((effect) => effect.kind === "tellFailed");
    expect(told).toMatchObject({ kind: "tellFailed", id: 1, entry: { broken: true } });
    expect(told && "state" in told ? told.state : undefined).toBeUndefined();
  });

  test("Save with the popover open closes it and keeps the entry: the save comes once it has closed (E21, E47)", () => {
    const closing = step(ROWS.ready, { type: "toastSave", id: 1, world: world({ popovers: [SLOT] }) });
    expect(closing.effects.filter((effect) => effect.kind === "closePopover")).toEqual([
      { kind: "closePopover", id: 1 },
    ]);
    expect(closing.state.entries.map((one) => one.id)).toEqual([1]);
    // The popover's close may read `ctx.background` or hand the same task back: the entry is still the slot's.
    const orphan = step(closing.state, { type: "orphan", slotId: SLOT, taskId: 1, world: world() });
    expect(summary(orphan.effects)).toBe("");
    const saved = step(orphan.state, { type: "saveAfterClose", id: 1, world: world() });
    expect(summary(saved.effects)).toBe("commit release");
  });

  test("Save and finish with a popover open on one of the slots closes it first, then saves the rest in order", () => {
    const a = entry({ id: 1, slotId: "a", ready: { value: 1 }, readySeq: 1 });
    const b = entry({ id: 2, taskId: 2, slotId: "b", ready: { value: 2 }, readySeq: 2 });
    const state: CoreState = { ...initialCore, entries: [a, b], nextId: 3, readySeq: 2, guard: true };
    const { state: after, effects } = step(state, { type: "saveAll", world: world({ popovers: ["a"] }) });
    expect(summary(effects)).toBe("closePopover commit release");
    expect(effects.find((effect) => effect.kind === "commit")).toMatchObject({ id: 2 });
    expect(after.entries.map((one) => one.id)).toEqual([1]);
  });
});

describe("a failure toast goes with its entry (PR #67 review, round 4, finding 1)", () => {
  // Invariant: a released or running-again entry's failure toast is hidden, whatever `told` says since.
  test("told failed, then done resolves: the ready toast doesn't take the failure's place, Save hides it", () => {
    const failed = step(ROWS.running, { type: "taskState", id: 1, world: world({ failed: failing(1) }) });
    expect(summary(failed.effects)).toBe("tellFailed");
    const done = step(failed.state, {
      type: "taskDone",
      id: 1,
      value: { id: "new" },
      world: world({ failed: failing(1) }),
    });
    expect(summary(done.effects)).toBe("remember toastReady");
    const saved = step(done.state, { type: "toastSave", id: 1, world: world({ failed: failing(1) }) });
    expect(summary(saved.effects)).toBe("commit release hideFailure hideReady");
  });

  test("told failed, ready while its popover is open, then offered: Discard upload still hides the failure", () => {
    const failed = step(ROWS.running, { type: "taskState", id: 1, world: world({ failed: failing(1) }) });
    const open = world({ failed: failing(1), popovers: [SLOT] });
    const done = step(failed.state, { type: "taskDone", id: 1, value: { id: "new" }, world: open });
    const offered = step(done.state, { type: "offer", world: world({ failed: failing(1) }) });
    expect(summary(offered.effects)).toBe("toastReady");
    const dropped = step(offered.state, { type: "discardUpload", slotId: SLOT, world: world() });
    expect(summary(dropped.effects)).toBe("release hideFailure hideReady");
  });

  test("an entry never told failed hides nothing when it goes", () => {
    const done = step(ROWS.untold, {
      type: "taskDone",
      id: 1,
      value: { id: "new" },
      world: world({ failed: failing(1) }),
    });
    const saved = step(done.state, { type: "toastSave", id: 1, world: world() });
    expect(summary(saved.effects)).toBe("commit release hideReady");
  });
});

describe("the Finish sheet's view (rule 5)", () => {
  const running = entry({ id: 1, slotId: "a" });
  const ready = entry({ id: 2, slotId: "b", ready: { value: 1 } });
  const failed = entry({ id: 3, slotId: "c", inSet: false });
  test.each([
    ["running wins", [running, ready, failed], [3], "running"],
    ["a failure it listed, then", [ready, failed], [3], "failed"],
    ["a failure it never listed doesn't count", [ready, failed], [], "ready"],
    ["ready last", [ready], [], "ready"],
    ["nothing left closes it", [], [], undefined],
  ] as const)("%s", (_, entries, listed, view) => {
    expect(finishView(entries, new Set(listed), (one) => phaseOf(one, one.id === 3))).toBe(view);
  });
});

// ---------- Invariants, over random event sequences ----------

/** A small seeded generator (mulberry32): the same seed gives the same sequence. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOTS = [`${KEY}:hero`, `${KEY}:gallery.1.photo`, `other:cover`];
const pathOf = (slotId: string) => slotId.slice(slotId.indexOf(":") + 1);
const keyOf = (slotId: string) => slotId.slice(0, slotId.indexOf(":"));

function randomEvent(next: () => number, state: CoreState): CoreEvent {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const some = <T>(items: readonly T[]) => items.filter(() => next() < 0.3);
  const slot = pick(SLOTS);
  const ids = [...state.entries.map((one) => one.id), state.nextId, 99];
  const id = pick(ids);
  const w = world({
    destroyed: next() < 0.05,
    editing: next() < 0.95,
    popovers: some(SLOTS),
    sheetOpen: next() < 0.3,
    errorShowing: next() < 0.3,
    busy: some(SLOTS),
    gone: some(SLOTS),
    // A task's state may say failed at any event, with or without a taskState event before it.
    failed: new Map(some(state.entries).map((one) => [one.id, FAILED_STATE] as const)),
  });
  const events: Input[] = [
    {
      type: "handOver",
      slotId: slot,
      taskId: 1 + Math.floor(next() * 4),
      key: keyOf(slot),
      path: pathOf(slot),
      fieldType: "media",
      label: slot,
      initial: 0,
      ...(next() < 0.2 ? { failed: FAILED_STATE } : {}),
      ...(next() < 0.3 ? { known: { value: next() } } : {}),
      ...(next() < 0.2 ? { theirs: theirsDoc } : {}),
    },
    { type: "orphan", slotId: slot, taskId: 1 + Math.floor(next() * 4) },
    { type: "taskState", id },
    { type: "taskDone", id, value: next() },
    { type: "taskFailed", id, abort: next() < 0.5 },
    { type: "leavingExpired", id },
    { type: "popoverOpened", slotId: slot },
    { type: "popoverCommit", slotId: slot },
    { type: "popoverCancel", slotId: slot },
    { type: "discardUpload", slotId: slot },
    { type: "toastSave", id },
    { type: "saveAfterClose", id },
    { type: "toastOpen", id },
    { type: "offer" },
    { type: "settleLeaving", known: some(state.entries).map((one) => ({ id: one.id, value: next() })) },
    { type: "doneRequested", known: some(state.entries).map((one) => ({ id: one.id, value: next() })) },
    { type: "saveAll" },
    { type: "finishStop" },
    { type: "finishDiscard" },
    { type: "finishSettled", failed: next() < 0.5 },
    { type: "done" },
    { type: "pageDrop", reason: next() < 0.5 ? "discard" : "restore", found: some(ids) },
    { type: "itemRemoved", key: KEY, itemPath: "gallery.1" },
    { type: "listLanded", key: KEY, path: "gallery" },
    { type: "catchUp", key: pick([KEY, "other"]), theirs: theirsDoc, skip: some(SLOTS) },
    { type: "refreshed", editable: some([KEY, "other"]) },
    { type: "publishOpened", readyToastShowing: next() < 0.5 },
    { type: "publishClosed" },
  ];
  // destroy() is rare: it ends the registry.
  const input = next() < 0.01 ? ({ type: "destroy" } as Input) : pick(events);
  return { ...input, world: w } as CoreEvent;
}

/** Events that carry the editor's word: the only ones that may commit a ready value. */
const EDITORS_WORD = new Set([
  "handOver",
  "taskDone",
  "toastSave",
  "saveAll",
  "settleLeaving",
  "doneRequested",
  "saveAfterClose",
]);
const UI = new Set([
  "changed",
  "hideFailure",
  "hideReady",
  "tellFailed",
  "tellReady",
  "itemGone",
  "commit",
  "closePopover",
]);

function checkInvariants(before: CoreState, event: CoreEvent, after: CoreState, effects: readonly CoreEffect[]) {
  // One owner per slot, one entry per id.
  expect(new Set(after.entries.map((one) => one.slotId)).size).toBe(after.entries.length);
  expect(new Set(after.entries.map((one) => one.id)).size).toBe(after.entries.length);
  // What the world says of each entry's task at this event; a hand-over's own task says it with the event.
  const claimedNow = (one: CoreEntry) => !before.entries.some((was) => was.id === one.id);
  const failedNow = (one: CoreEntry) =>
    event.world.failed.has(one.id) || (event.type === "handOver" && event.failed !== undefined && claimedNow(one));
  // The pending set as last synced: an entry this step synced is in it exactly while pending by the fresh facts.
  const synced = new Set(effects.flatMap((effect) => (effect.kind === "changed" ? [effect.id] : [])));
  for (const one of after.entries) {
    if (synced.has(one.id)) expect(one.inSet).toBe(isPending(one, failedNow(one)));
  }
  // The unload guard is on exactly while an entry is in the pending set, never after destroy().
  expect(after.guard).toBe(!after.closed && after.entries.some((one) => one.inSet));
  const guards = effects.filter((effect) => effect.kind === "guard");
  if (guards.length > 0) expect(guards.at(-1)).toEqual({ kind: "guard", on: after.guard });
  else expect(after.guard).toBe(before.guard);
  // Claims and releases: each entry claimed once, released once, and an entry is registered exactly while claimed.
  const claimed = new Set(before.entries.map((one) => one.id));
  for (const effect of effects) {
    if (effect.kind === "claim") {
      expect(claimed.has(effect.id)).toBe(false);
      claimed.add(effect.id);
    } else if (effect.kind === "release") {
      expect(claimed.has(effect.id)).toBe(true);
      claimed.delete(effect.id);
    }
  }
  expect([...claimed].sort()).toEqual(after.entries.map((one) => one.id).sort());
  // Only the editor writes a ready value: a commit comes from the editor's word, for an entry that leaves at once.
  for (const effect of effects) {
    if (effect.kind !== "commit") continue;
    expect(EDITORS_WORD.has(event.type)).toBe(true);
    expect(event.world.destroyed).toBe(false);
    expect(after.entries.some((one) => one.id === effect.id)).toBe(false);
  }
  // Destroyed: nothing is shown, told or saved.
  if (event.world.destroyed) expect(effects.filter((effect) => UI.has(effect.kind))).toEqual([]);
  // Told once per phase; never for a slot under a popover; no ready toast behind a Publish sheet.
  for (const effect of effects) {
    if (effect.kind !== "tellReady" && effect.kind !== "tellFailed") continue;
    const was = before.entries.find((one) => one.id === effect.id);
    const now = after.entries.find((one) => one.id === effect.id);
    // An entry claimed and committed in one step (a hand-over) is in neither: its slot is the event's.
    const slotId = now?.slotId ?? was?.slotId ?? ("slotId" in event ? event.slotId : undefined);
    expect(slotId).toBeDefined();
    expect(event.world.popovers).not.toContain(slotId);
    if (effect.kind === "tellReady") {
      expect(before.publishing || after.publishing).toBe(false);
      expect(was?.told).not.toBe("ready");
    } else expect(was?.told).not.toBe("failed");
  }
  // A ready value is set once; ready entries only come from the editor's word or `done`.
  for (const one of after.entries) {
    const was = before.entries.find((candidate) => candidate.id === one.id);
    if (was?.ready) expect(one.ready).toBe(was.ready);
  }
  // Counters only go up; nothing is registered after destroy().
  expect(after.readySeq).toBeGreaterThanOrEqual(before.readySeq);
  expect(after.nextId).toBeGreaterThanOrEqual(before.nextId);
  if (after.closed) expect(after.entries).toEqual([]);
  // The ready toast belongs to a registered ready entry.
  if (after.readyToast !== undefined) {
    const owner = after.entries.find((one) => one.id === after.readyToast);
    expect(owner?.ready).toBeDefined();
  }
  for (const one of after.entries) expect(["running", "ready", "failed"]).toContain(phaseOf(one, failedNow(one)));
  // A popover closed for a Save leaves its entry registered and ready: the save comes once it has closed.
  for (const effect of effects) {
    if (effect.kind !== "closePopover") continue;
    expect(after.entries.find((one) => one.id === effect.id)?.ready).toBeDefined();
    expect(event.type).not.toBe("saveAfterClose");
  }
}

describe("invariants over random event sequences", () => {
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))("seed %i: 300 events keep every invariant", (seed) => {
    const next = random(seed);
    let state: CoreState = initialCore;
    for (let index = 0; index < 300; index += 1) {
      const event = randomEvent(next, state);
      const before = state;
      const result = step(before, event);
      checkInvariants(before, event, result.state, result.effects);
      state = result.state;
    }
  });

  test("a released or running-again entry's failure toast is hidden (PR #67 review, round 4, finding 1)", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = random(seed);
      let state: CoreState = initialCore;
      /** Entry ids whose failure toast was told and not hidden since. */
      const showing = new Set<number>();
      for (let index = 0; index < 300; index += 1) {
        const event = randomEvent(next, state);
        const result = step(state, event);
        for (const effect of result.effects) {
          if (effect.kind === "tellFailed") showing.add(effect.id);
          else if (effect.kind === "hideFailure") showing.delete(effect.id);
        }
        const synced = new Set(result.effects.flatMap((effect) => (effect.kind === "changed" ? [effect.id] : [])));
        for (const id of [...showing]) {
          const one = result.state.entries.find((candidate) => candidate.id === id);
          // Running again as this step synced it: a task's state is read fresh, but only a synced entry is redrawn
          // (a host task without `subscribe` says it runs again only through the next event that syncs its entry).
          // A hand-over's own task says what its state says with the event, before its entry has an id in the world.
          const failedNow =
            event.world.failed.has(id) ||
            (event.type === "handOver" && event.failed !== undefined && !state.entries.some((was) => was.id === id));
          const running = one !== undefined && synced.has(id) && phaseOf(one, failedNow) === "running";
          // Nothing is shown once the mount is destroyed: its toasts go with it.
          if (event.world.destroyed && (!one || running)) {
            showing.delete(id);
            continue;
          }
          expect({ seed, index, id, released: !one, running }).toEqual({
            seed,
            index,
            id,
            released: false,
            running: false,
          });
        }
        state = result.state;
      }
    }
  });

  test("an event that reads no address decides the same whatever the world says of busy or gone addresses (PR #67 review, round 4, finding 3)", () => {
    const next = random(11);
    let state: CoreState = initialCore;
    for (let index = 0; index < 2000; index += 1) {
      const event = randomEvent(next, state);
      if (!readsAddresses(event.type)) {
        const blind = step(state, { ...event, world: { ...event.world, busy: [], gone: [] } } as CoreEvent);
        expect(blind).toEqual(step(state, event));
      }
      state = step(state, event).state;
    }
  });

  test("step never changes the state it was given", () => {
    const next = random(7);
    let state: CoreState = initialCore;
    for (let index = 0; index < 200; index += 1) {
      const event = randomEvent(next, state);
      const copy = JSON.stringify(state);
      const result = step(state, event);
      expect(JSON.stringify(state)).toBe(copy);
      state = result.state;
    }
  });
});
