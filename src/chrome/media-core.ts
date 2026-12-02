// The media field lifecycle as a pure core (#64, Functional Core, Imperative Shell): `step(state, event) →
// { state, effects }` for each media field's background task (one entry per save slot) and the registry that holds
// them. No DOM, timers, fetch or Promise: effects are plain data. Its shell is `TaskRegistry` in media-lifecycle.ts
// (task callbacks in, subscribe/abort/unload listener out) and `mountEditor` in mount.ts (browser events in, toasts,
// renders, commits and sheets out). The shell reads the facts the core can't know at each event (`World`: popovers,
// sheets, an error toast, list writes on their way, addresses gone, what each task's state says) and holds no
// lifecycle rule. Spec: docs/specs/artefacts/2026-11-media-widget.html §6.5, §8.3-8.6, §8.9, §8.10, §8.13 (§8.13 wins
// over §8, which wins over §6), and option B of docs/specs/artefacts/2026-11-media-background-save.html.
//
// The one rule between core and shell: the core decides only from facts the shell hands it with the event, and those
// facts are read fresh at dispatch time; the shell never re-decides an effect from its own read. So the core keeps no
// copy of a fact someone else owns (what a task's state says is `World.failed`, read at every dispatch, since
// `subscribe` is optional on a host task), an effect carries the facts it was decided from (`tellFailed`'s state), and
// an effect whose carrying out runs host code that reads the registry (a popover closing: its widget's `destroy()` may
// read `ctx.background` or hand the task back) is its own step, before the step that changes the registry
// (`closePopover`, then `saveAfterClose`).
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
// The lifecycle table
// Rows are the states of the one entry on a slot: - (none), run (running), lv (running, handed over by its popover
// this tick: `leaving`), rdy (ready, untold), tld (ready, told), F (failed, told), Fu (failed, untold), B (broken:
// `done` rejected on its own, rule 8; failed for good), rdyF and tldF (rdy and tld whose failure toast was told while
// it failed, F × E6-E8: it shows until the entry goes). F and Fu are failed because the world says their task's state
// does at that event; on E4 it says running. A catch-up's mark (`theirs`) is orthogonal: it rides along
// and is read only by a commit. Columns are the events (E1-E46, named below, as `media-core.test.ts` names them).
// A cell is `next state:effects`; the state is left out when it stays, `·` is nothing at all. `changed` (the field,
// badge and sheets redraw) and `guard` (the unload listener) are left out: every sync emits them.
// Effects: c claim (subscribe, follow `done`) · e leaving until the next microtask · A abort (task stopped, leaves as
// aborted, told nothing) · d release without abort (committed, dropped or gone) · S commit (the editor's word,
// through the mount's `settleValue`) · m remember (render cached, ready order) · t ready toast (t' announced over an
// error toast) · f failure toast · u unsubscribe · h hide the failure toast · x hide the ready toast (x' hide it,
// keep it recorded) · o abort the handed task (an orphan) · O open the field · ! announce listBusy · g mediaItemGone
// · p close the popover, the entry kept (the shell then steps E47) · Nk note naming k entries · >D Done goes ahead ·
// >S the Finish sheet · >Y redraw the sheet · >C close the sheet.
//
//  state  E1       E2       E3       E4       E5       E6       E7       E8       E9       E10      E11
//  -      lv:ce    lv:ce    cmSd     ·        ·        ·        ·        ·        ·        ·        ·
//  run    lv:Ace   lv:e     -:AcmSd  ·        F:f      tld:mt   rdy:m    tld:mt   -:d      B:uf     ·
//  lv     Ace      e        -:AcmSd  ·        F:f      -:mSd    rdy:m    tld:mt   -:d      B:uf     run
//  rdy    lv:Ace   -:Sd     -:AcmSd  ·        ·        ·        ·        ·        ·        ·        ·
//  tld    lv:Axce  -:Sdx    -:AxcmSd ·        ·        ·        ·        ·        ·        ·        ·
//  F      lv:Ahce  e        -:AhcmSd run:h    ·        tldF:mt  rdyF:m   tldF:mt  -:dh     B:u      ·
//  Fu     lv:Ace   e        -:AcmSd  run      ·        tld:mt   rdy:m    tld:mt   -:d      B:u      ·
//  B      lv:Ahce  e        -:AhcmSd ·        ·        ·        ·        ·        ·        ·        ·
//  rdyF   lv:Ahce  -:Sdh    -:AhcmSd ·        ·        ·        ·        ·        ·        ·        ·
//  tldF   lv:Ahxce -:Sdhx   -:AhxcmSd ·        ·        ·        ·        ·        ·        ·        ·
//
//  state  E12      E13      E14      E15      E16      E17      E18      E19      E20      E21      E22
//  -      ·        ·        ·        ·        o        o        ·        ·        ·        ·        ·
//  run    ·        -:A      -:A      -:A      o        ·        ·        ·        ·        ·        O
//  lv     ·        -:A      -:A      -:A      o        ·        ·        ·        ·        ·        O
//  rdy    ·        -:d      ·        -:d      o        ·        -:Sd     !        -:dg     p        O
//  tld    x'       -:dx     ·        -:dx     o        ·        -:Sdx    !        -:dxg    p        x'O
//  F      ·        -:Ah     -:Ah     -:Ah     o        ·        ·        ·        ·        ·        O
//  Fu     ·        -:A      -:A      -:A      o        ·        ·        ·        ·        ·        O
//  B      -:Ah     -:Ah     -:Ah     -:Ah     o        ·        ·        ·        ·        ·        O
//  rdyF   ·        -:dh     ·        -:dh     o        ·        -:Sdh    !        -:dhg    p        O
//  tldF   x'       -:dhx    ·        -:dhx    o        ·        -:Sdhx   !        -:dhxg   p        x'O
//
//  state  E23      E24      E25      E26      E27      E28      E29      E30      E31      E32      E33
//  -      ·        ·        ·        ·        >D       ·        ·        >D       ·        >D       >C
//  run    ·        ·        ·        ·        >S       ·        ·        -:A>D    -:A      >Y       >C
//  lv     ·        ·        ·        -:mSd    run:>S   ·        ·        -:A>D    -:A      >Y       >C
//  rdy    tld:t    ·        ·        ·        >S       -:Sd     !        >Y       -:d      >Y       >C
//  tld    ·        ·        ·        ·        >S       -:Sdx    !        >Y       -:dx     >Y       >C
//  F      ·        ·        ·        ·        >D       ·        ·        -:Ah>D   -:Ah     >D       >C
//  Fu     F:f      ·        F:f      ·        >D       ·        ·        -:A>D    -:A      >D       >C
//  B      ·        ·        ·        ·        >D       ·        ·        -:Ah>D   -:Ah     >D       >C
//  rdyF   tldF:t   ·        ·        ·        >S       -:Sdh    !        >Y       -:dh     >Y       >C
//  tldF   ·        ·        ·        ·        >S       -:Sdhx   !        >Y       -:dhx    >Y       >C
//
//  state  E34      E35      E36      E37      E38      E39      E40      E41      E42      E43      E44
//  -      ·        ·        N0       N0       N0       ·        ·        ·        ·        ·        ·
//  run    -:A      -:A      -:AN1    -:AN1    -:AN1    -:AN1    ·        ·        ·        ·        -:AN1
//  lv     -:A      -:A      -:AN1    -:AN1    -:AN1    -:AN1    ·        ·        ·        ·        -:AN1
//  rdy    -:d      -:d      -:dN1    -:dN1    -:dN1    -:dN1    ·        ·        ·        ·        -:dN1
//  tld    -:dx     -:dx     -:dxN1   -:dxN1   -:dxN1   -:dxN1   ·        ·        ·        ·        -:dxN1
//  F      -:Ah     -:Ah     -:AhN0   -:AhN0   -:AhN0   -:Ah     ·        ·        ·        ·        -:Ah
//  Fu     -:A      -:A      -:AN0    -:AN0    -:AN0    -:A      ·        ·        ·        ·        -:A
//  B      -:Ah     -:Ah     -:AhN0   -:AhN0   -:AhN0   -:Ah     ·        ·        ·        ·        -:Ah
//  rdyF   -:dh     -:dh     -:dhN1   -:dhN1   -:dhN1   -:dhN1   ·        ·        ·        ·        -:dhN1
//  tldF   -:dhx    -:dhx    -:dhxN1  -:dhxN1  -:dhxN1  -:dhxN1  ·        ·        ·        ·        -:dhxN1
//
//  state  E45      E46      E47      E48      E49
//  -      ·        ·        ·        ·        ·
//  run    ·        ·        ·        ·        ·
//  lv     ·        ·        ·        ·        ·
//  rdy    ·        ·        -:Sd     -:Sd     -:dg
//  tld    rdy:x    ·        -:Sdx    -:Sdx    -:dxg
//  F      ·        ·        ·        ·        ·
//  Fu     ·        ·        ·        ·        ·
//  B      ·        ·        ·        ·        ·
//  rdyF   ·        ·        -:Sdh    -:Sdh    -:dhg
//  tldF   rdyF:x   ·        -:Sdhx   -:Sdhx   -:dhxg
//
// Events:
//   E1  handOver (another task) · E2  handOver (the same task) · E3  handOver (ready at hand-over) · E4  taskState
//   (its state says running) · E5  taskState (its state says failed) · E6  taskDone · E7  taskDone (popover open) ·
//   E8  taskDone (sheet open) · E9  taskFailed (abort) · E10  taskFailed (broken) · E11  leavingExpired · E12  popoverOpened · E13  popoverCommit ·
//   E14  popoverCancel · E15  discardUpload · E16  orphan (another task) · E17  orphan (the slot's task) · E18
//   toastSave · E19  toastSave (list write on its way) · E20  toastSave (address gone) · E21  toastSave (popover open)
//   · E22  toastOpen · E23  offer · E24  offer (popover open) · E25  offer (Publish open) · E26  settleLeaving (value
//   known) · E27  doneRequested · E28  saveAll · E29  saveAll (list write on its way) · E30  finishStop · E31
//   finishDiscard · E32  finishSettled · E33  finishSettled (a save failed) · E34  done · E35  destroy · E36  Discard
//   (success) · E37  Restore (success) · E38  itemRemoved · E39  listLanded (its list) · E40  listLanded (elsewhere) ·
//   E41  catchUp · E42  catchUp (a save on its way) · E43  refreshed (still editable) · E44  refreshed (gone or not
//   editable) · E45  publishOpened · E46  publishClosed · E47  saveAfterClose · E48  saveAfterClose (a popover still
//   listed) · E49  saveAfterClose (address gone)
//
// Cells worth a word (every cell has a named test in media-core.test.ts; none is left empty):
// - Unreachable, and the core ignores them: rdy/tld × E6-E10 (`done` settles once, and it resolved); B × E4-E10 (a
//   broken entry is unsubscribed and its `done` has rejected); B × E2 (opening a field aborts a broken entry, E12,
//   before its widget can hand anything back).
// - F/Fu × E6-E8: a host task whose `done` resolves while its state still says failed becomes ready and is told. A
//   failure toast told for it (F) stays while it is ready (a ready entry isn't running) and goes when the entry does,
//   as main's `onTaskChanged` hid it (rows rdyF and tldF; PR #67 review round 4, finding 1).
// - E3 with a task whose state says failed: claimed, told failed, then saved in the same step. Only a host task can
//   be both (a media task's state is ready once its value is known); kept as today's code does it.
// - E2 on F/Fu/B: the same task handed back keeps its entry and is marked leaving, though it isn't running. Harmless
//   (only a ready value is saved by leaving) and kept.
// - "held": there is no held state here. A ready value marked `theirs` is committed as usual; the mount's commit rule
//   then holds it as a conflict in the session (rule 3). "Access lost" is E44 (a refresh that finds the document
//   gone or no longer editable); "Edit" has no cell: no entry exists outside editing (Done, E34, drops them all).
//
// - E21/E47: Save over an open popover only closes it (`p`): the entry stays registered and ready while the widget
//   goes, as main's order had it, and E47 saves it from the facts after the close (gone or not). E48: E47 starts with
//   every popover closed, so it never closes one again.
// - Fresh facts: an entry is failed exactly while the world says its task's state is (or it is broken), with no
//   `taskState` event needed: Done goes ahead past it, the field says failed, a page event's note leaves it out.
//
// Invariants that keep it (property-tested over random event sequences in media-core.test.ts)
// - One owner, one entry per slot: at most one entry per slot id (`key:path`), never per field record, since a scan
//   makes new records and a task follows its address. A different task on the slot aborts the old one first; the same
//   task again keeps its entry (and the value it started from).
// - An entry's phase (`phaseOf`) is running, ready (it holds `ready`, set once) or failed (its task's state says so
//   in this event's world, or it is broken). The core keeps no copy of what a task's state says. The pending set is
//   running ∪ ready: the Finish sheet, the Publish notes and the unload guard read it. `inSet` is the pending set as
//   last synced (an entry synced in a step is in it exactly while pending by that step's facts), and the guard is on
//   exactly while one entry is in it, never after destroy().
// - Only the editor writes a ready value: a `commit` effect comes only from the editor's word (the toast's Save, the
//   popover handing a ready task back or one that finishes as it is handed back, `leaving`, the Finish sheet's Save
//   and finish, a sheet settling a leaving entry whose value is known), never from a page event, and the entry leaves
//   in the same step. Nothing is committed, shown or told once the mount is destroyed.
// - Settled before a sheet builds: E26/E27 settle every `leaving` entry before the sheet reads the pending set (one
//   whose value is known is saved; any other stops leaving), and a `leaving` ready that comes once a sheet is open is
//   a ready entry, never a save behind it.
// - One exit: an entry leaves the pending set only through `sync`, once per leave, with its outcome: committed, gone
//   (mediaItemGone), dropped (a ready value thrown away), failed (told unless a popover is on its slot), aborted (told
//   nothing). Releases: every claim is released exactly once (`release`, with or without `abort`); a broken entry is
//   unsubscribed but stays registered (its Open runs on it). Claims, releases and unsubscribes are per entry (they
//   carry its id): one task handed over on two slots is two entries, and releasing one never touches the other.
// - Told once: `told` is the phase an entry was told for. A popover on the slot, an opening or a Publish sheet keeps
//   it untold, and `offer` tells it once they have gone (failures each, one ready toast for the newest by `readySeq`,
//   the others marked told). Running again resets it.
// - A failure toast goes with its entry: a released or running-again entry's failure toast is hidden (`failureTold`,
//   kept apart from `told`, which a ready value told later overwrites). Bound: one `hideFailure` per `tellFailed`. A ready value a list write on its
//   way kept from saving stays untold until that write settles. No ready toast is offered or announced while a
//   Publish sheet is open; one showing when it opens is hidden and told again after.
// - Continuation tokens: entry ids are never reused; a task callback for an id no longer registered does nothing.
// - Effects stand alone: one step can claim, tell, remember, commit and release the same entry (E3, a leaving entry's
//   `done`), so every effect carries what carrying it out needs (the task's id, the entry as told, the failure it was
//   told for, its label, the value). The shell never looks an effect's entry up in the state after the step, and
//   never drops one on a read of its own.
// - Host code before registry changes: a popover closes in its own step (`closePopover`, the entry still registered)
//   before `saveAfterClose` commits and releases it. Bound: one `saveAfterClose` per `closePopover`, and it never
//   emits `closePopover`.
// - Facts read when used: `World.busy` and `World.gone` are read only by the events `readsAddresses` names, so the
//   shell computes them only for those (still at dispatch time); any other event decides the same whatever they say
//   (property-tested).
// - Counters only go up (`nextId`, `readySeq`: an order, never compared to a bound). `leaving` is cleared at the first
//   ready, by the shell's next microtask (E11), or by a sheet opening (E26/E27). `readyToast` names a registered ready
//   entry or nothing.
// - Bounds: one entry per slot, one ready toast, one failure toast per entry. Nothing here waits on a page event: a
//   ready value waits only for the editor.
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
  readonly ready?: { value: unknown };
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
  readonly action?: { label: string; run(): void };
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
      /** The task's state, read as it is handed over, when it says failed: it has no entry id in the world yet. */
      failed?: FailedState;
      /** The task's value, known synchronously (`readyValue`). */
      known?: { value: unknown };
    }
  | { type: "orphan"; slotId: string; taskId: number }
  /** A task's state changed (`subscribe`): the world says what it says now. */
  | { type: "taskState"; id: number }
  | { type: "taskDone"; id: number; value: unknown }
  | { type: "taskFailed"; id: number; abort: boolean }
  | { type: "leavingExpired"; id: number }
  | { type: "popoverOpened"; slotId: string }
  | { type: "popoverCommit"; slotId: string }
  | { type: "popoverCancel"; slotId: string }
  | { type: "discardUpload"; slotId: string }
  | { type: "toastSave"; id: number }
  /** The popover a Save closed (a `closePopover` effect) has closed: the Save goes on, from the facts after it. */
  | { type: "saveAfterClose"; id: number }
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
  /**
   * `entry` as it was told: the same step may release it, so the shell never looks it up by id. `state` is the failure
   * it was decided from (the world's, or the hand-over's); a broken entry has none: the shell says what one shows.
   */
  | { kind: "tellFailed"; id: number; entry: CoreEntry; state?: FailedState }
  | { kind: "tellReady"; id: number; label: string; show: boolean }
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
  /**
   * Close the popover on the entry's slot, settling nothing, then step `saveAfterClose` for it: the entry stays
   * registered while the popover closes (its widget may read `ctx.background` or hand the same task back).
   */
  | { kind: "closePopover"; id: number }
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

/**
 * Where an entry is: holding a ready value, else what its task shows (a broken one is failed). `taskFailed` is what its
 * task's state says now, read fresh by whoever asks: a task whose state says ready is running until its value is known.
 */
export function phaseOf(entry: CoreEntry, taskFailed: boolean): TaskPhase {
  if (entry.ready) return "ready";
  return entry.broken || taskFailed ? "failed" : "running";
}

/** Whether an event of this type reads `World.busy` or `World.gone`: the shell computes them only for these. */
export function readsAddresses(type: CoreEvent["type"]): boolean {
  return ADDRESS_READERS.has(type);
}

/**
 * The events that can reach `saveReady` (or `toastSave` and `saveAll`'s own list check): the only readers of
 * `World.busy` and `World.gone`. A new reader goes here too; the property test in media-core.test.ts fails otherwise.
 */
const ADDRESS_READERS: ReadonlySet<CoreEvent["type"]> = new Set([
  "handOver",
  "taskDone",
  "toastSave",
  "saveAfterClose",
  "settleLeaving",
  "doneRequested",
  "saveAll",
]);

/** The pending set: running and ready entries. The Finish sheet, the Publish notes and the unload guard read it. */
export function isPending(entry: CoreEntry, taskFailed: boolean): boolean {
  return phaseOf(entry, taskFailed) !== "failed";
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

/**
 * The Finish sheet's view (rule 5): running while anything runs, then the failures among the entries it has listed,
 * then ready; nothing left closes it. `listed` holds the ids of the entries the sheet has listed while open.
 */
export function finishView(
  entries: readonly CoreEntry[],
  listed: ReadonlySet<number>,
  phase: (entry: CoreEntry) => TaskPhase,
): "running" | "failed" | "ready" | undefined {
  if (entries.some((entry) => phase(entry) === "running")) return "running";
  if (entries.some((entry) => phase(entry) === "failed" && listed.has(entry.id))) return "failed";
  if (entries.some((entry) => phase(entry) === "ready")) return "ready";
  return undefined;
}

// ---------- The step ----------

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Entry = Mutable<CoreEntry>;
type Draft = Omit<Mutable<CoreState>, "entries"> & { entries: Entry[] };

/** One step's working copy: the state is copied once, changed in place, and handed back. */
class Run {
  readonly effects: CoreEffect[] = [];
  /**
   * What each entry's task's state says now: the world's, plus a hand-over's own task. Never carried to the next step.
   */
  private readonly failures: Map<number, FailedState>;
  /**
   * An error toast is showing from this step on: a background error (a failure, mediaItemGone, a note) either showed
   * one or was announced over one.
   */
  private errorShown = false;

  constructor(
    readonly s: Draft,
    readonly world: World,
    /**
     * A popover a Save closed (`closePopover`) no longer counts as open: set when this step closes one, and from the
     * start of a `saveAfterClose`, so a Save closes a popover at most once.
     */
    private popoverClosed = false,
  ) {
    this.failures = new Map(world.failed);
  }

  /** What the entry's task's state says at this event, when it says failed. */
  failure(entry: Entry): FailedState | undefined {
    return this.failures.get(entry.id);
  }

  /** A hand-over's own task: its state is read with the event, before the entry has an id. */
  failedAtHandOver(entry: Entry, state: FailedState): void {
    this.failures.set(entry.id, state);
  }

  phase(entry: Entry): TaskPhase {
    return phaseOf(entry, this.failure(entry) !== undefined);
  }

  pending(entry: Entry): boolean {
    return this.phase(entry) !== "failed";
  }

  byId(id: number): Entry | undefined {
    return this.s.entries.find((entry) => entry.id === id);
  }

  bySlot(slotId: string): Entry | undefined {
    return this.s.entries.find((entry) => entry.slotId === slotId);
  }

  registered(entry: Entry): boolean {
    return this.s.entries.includes(entry);
  }

  popoverOn(slotId: string): boolean {
    return !this.popoverClosed && this.world.popovers.includes(slotId);
  }

  emit(effect: CoreEffect): void {
    this.effects.push(effect);
  }

  /**
   * The one place an entry enters or leaves the pending set; `outcome` is why, if it leaves now. Then the unload guard,
   * then what the field shows, then the one exit.
   */
  sync(entry: Entry, outcome: TaskOutcome): void {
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
        if (entry.failureTold) this.emit({ kind: "hideFailure", id: entry.id });
        entry.failureTold = undefined;
        entry.told = undefined;
      }
      // The ready toast goes with its entry.
      if (this.s.readyToast === entry.id && (!registered || !entry.ready)) {
        this.emit({ kind: "hideReady", clear: true });
        this.s.readyToast = undefined;
      }
    }
    if (was && !now) this.left(entry, outcome);
  }

  /** The one exit: once per leave. */
  private left(entry: Entry, outcome: TaskOutcome): void {
    if (this.world.destroyed) return;
    if (outcome === "gone") {
      this.emit({ kind: "itemGone", label: entry.label });
      this.errorShown = true;
    }
    // A popover on the slot shows the failure instead; `offer` tells it once the popover has gone.
    if (outcome === "failed" && !this.popoverOn(entry.slotId)) this.tellFailed(entry);
  }

  syncGuard(): void {
    const wanted = !this.s.closed && this.s.entries.some((entry) => entry.inSet);
    if (wanted === this.s.guard) return;
    this.s.guard = wanted;
    this.emit({ kind: "guard", on: wanted });
  }

  tellFailed(entry: Entry): void {
    if (this.phase(entry) !== "failed" || entry.told === "failed") return;
    entry.told = "failed";
    entry.failureTold = true;
    // Decided from the facts at this event: the effect carries them, and the shell never re-reads the task to drop it.
    const state = entry.broken ? undefined : this.failure(entry);
    this.emit({ kind: "tellFailed", id: entry.id, entry: { ...entry }, ...(state ? { state } : {}) });
    this.errorShown = true;
  }

  /** The ready toast (rule 2): never over an error toast, which only announces it. */
  tellReady(entry: Entry): void {
    entry.told = "ready";
    const show = !this.world.errorShowing && !this.errorShown;
    this.emit({ kind: "tellReady", id: entry.id, label: entry.label, show });
    if (show) this.s.readyToast = entry.id;
  }

  /** Releases: the entry leaves the registry, its task unsubscribed (and stopped when `abort`). */
  private letGo(entry: Entry, outcome: TaskOutcome, abort: boolean): void {
    this.s.entries = this.s.entries.filter((candidate) => candidate !== entry);
    this.emit({ kind: "release", id: entry.id, taskId: entry.taskId, abort });
    this.sync(entry, outcome);
  }

  /** The entry goes without aborting its task: its ready value was committed, found gone, or thrown away. */
  leave(entry: Entry, outcome: Extract<TaskOutcome, "committed" | "gone" | "dropped">): void {
    if (this.registered(entry)) this.letGo(entry, outcome, false);
  }

  /** An abort someone else issued: the entry goes as aborted, without calling `abort()`. */
  leaveAborted(entry: Entry): void {
    if (this.registered(entry)) this.letGo(entry, "aborted", false);
  }

  /** Stops the task and writes nothing. */
  abort(entry: Entry): void {
    if (this.registered(entry)) this.letGo(entry, "aborted", true);
  }

  /** A page event lets go of the entry: a ready value is thrown away, anything else is aborted. */
  drop(entry: Entry): void {
    if (entry.ready) this.leave(entry, "dropped");
    else this.abort(entry);
  }

  /** Drops every entry `which` accepts; returns those that were pending (running or ready), for the note. */
  dropWhere(which: (entry: Entry) => boolean): CoreEntry[] {
    const gone = this.s.entries.filter(which);
    const named = gone.filter((entry) => this.pending(entry)).map((entry) => ({ ...entry }));
    for (const entry of gone) this.drop(entry);
    return named;
  }

  /** What every ready entry gets, however it became ready: its render cached, its place in the ready order. */
  noteReady(entry: Entry): void {
    this.emit({ kind: "remember", id: entry.id, taskId: entry.taskId, key: entry.key });
    this.s.readySeq += 1;
    entry.readySeq = this.s.readySeq;
  }

  /** The value is known: ready now, synchronously. */
  settleReady(entry: Entry, value: unknown): void {
    if (!this.registered(entry) || entry.ready) return;
    entry.ready = { value };
    this.sync(entry, "failed");
  }

  /**
   * The editor's word on a ready value (rule 3). Over a list write on its way nothing is written (rule 4): it stays
   * ready and untold. A popover on the slot goes first, while the entry is still registered: this step only closes it,
   * and `saveAfterClose` saves from the facts after the close. The address gone gives mediaItemGone; else the commit
   * rule.
   */
  saveReady(entry: Entry | undefined): void {
    if (!entry || this.world.destroyed || !entry.ready || !this.registered(entry)) return;
    if (this.world.busy.includes(entry.slotId)) return;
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
  settleLeaving(known: readonly { id: number; value: unknown }[]): void {
    for (const entry of [...this.s.entries]) {
      if (!entry.leaving) continue;
      entry.leaving = false;
      const value = known.find((candidate) => candidate.id === entry.id);
      if (!value || entry.ready) continue;
      this.noteReady(entry);
      this.settleReady(entry, value.value);
      this.saveReady(entry);
    }
  }

  next(next: "done" | "sheet" | "sync" | "close"): void {
    this.emit({ kind: "next", next });
  }

  note(reason: "discard" | "restore" | "remove" | "list" | "refresh", entries: readonly CoreEntry[]): void {
    this.emit({ kind: "note", reason, entries });
    // The list and refresh notes are background errors; Discard, Restore and Remove fold theirs into their own toast.
    if (reason === "list" || reason === "refresh") this.errorShown = true;
  }
}

export function step(state: CoreState, event: CoreEvent): Step {
  const draft: Draft = { ...state, entries: state.entries.map((entry) => ({ ...entry })) };
  const run = new Run(draft, event.world, event.type === "saveAfterClose");
  apply(run, event);
  return { state: draft, effects: run.effects };
}

function apply(run: Run, event: CoreEvent): void {
  const s = run.s;
  switch (event.type) {
    case "handOver": {
      const existing = run.bySlot(event.slotId);
      let entry: Entry;
      if (existing?.taskId === event.taskId) entry = existing;
      else {
        // A different task on the slot: the old one is aborted first.
        if (existing) run.abort(existing);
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
        if (event.failed) run.failedAtHandOver(entry, event.failed);
        run.emit({ kind: "claim", id: entry.id, taskId: entry.taskId });
        run.sync(entry, "failed");
      }
      if (event.theirs) entry.theirs = event.theirs;
      // Rule 1: a ready task handed back from its popover is the editor leaving with it, which commits it.
      if (entry.ready) run.saveReady(entry);
      else if (event.known) {
        run.noteReady(entry);
        run.settleReady(entry, event.known.value);
        run.saveReady(entry);
      } else {
        // Bound: cleared at its first ready, by the shell's next microtask, or by a sheet opening.
        entry.leaving = true;
        run.emit({ kind: "expireLeaving", id: entry.id });
      }
      return;
    }
    case "orphan":
      // No orphans (rule 7): nothing would own it. The slot's own task already has an owner, the registry.
      if (run.bySlot(event.slotId)?.taskId !== event.taskId) run.emit({ kind: "abort", taskId: event.taskId });
      return;
    case "taskState": {
      const entry = run.byId(event.id);
      if (!entry || entry.broken) return;
      run.sync(entry, "failed");
      return;
    }
    case "taskDone": {
      const entry = run.byId(event.id);
      // Settled already: at its hand-over, or its done rejected.
      if (!entry || entry.ready || entry.broken) return;
      entry.ready = { value: event.value };
      run.sync(entry, "failed");
      run.noteReady(entry);
      const leaving = entry.leaving;
      entry.leaving = false;
      // A task ready while its popover is open (or opening) is the popover's (rule 1).
      if (run.world.destroyed || run.popoverOn(entry.slotId)) return;
      // It finished as its popover handed it over: the editor leaving with it. Never behind a sheet (rules 5, 6).
      if (leaving && !run.world.sheetOpen) {
        run.saveReady(entry);
        return;
      }
      // Behind a Publish sheet nothing is offered or announced: it is told once the sheet closes.
      if (s.publishing) return;
      run.tellReady(entry);
      return;
    }
    case "taskFailed": {
      const entry = run.byId(event.id);
      if (!entry || entry.ready || entry.broken) return;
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
      if (entry) entry.leaving = false;
      return;
    }
    case "popoverOpened": {
      // A broken task has nothing left to give: the widget starts afresh, and its failure goes with it.
      const entry = run.bySlot(event.slotId);
      if (entry?.broken) run.abort(entry);
      // The popover takes a ready entry over: the toast offering it goes.
      const shown = s.readyToast === undefined ? undefined : run.byId(s.readyToast);
      if (shown?.slotId === event.slotId) run.emit({ kind: "hideReady", clear: false });
      return;
    }
    case "popoverCommit": {
      // A commit replaces whatever the slot's task would have written: its ready value is this one, or it is stopped.
      const entry = run.bySlot(event.slotId);
      if (!entry) return;
      if (!entry.ready) run.abort(entry);
      else run.leave(entry, "committed");
      return;
    }
    case "popoverCancel": {
      // Esc stops an upload or a job and writes nothing; a ready value stays ready.
      const entry = run.bySlot(event.slotId);
      if (entry && !entry.ready) run.abort(entry);
      return;
    }
    case "discardUpload": {
      const entry = run.bySlot(event.slotId);
      if (entry) run.drop(entry);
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
      if (s.readyToast === event.id) run.emit({ kind: "hideReady", clear: false });
      const entry = run.byId(event.id);
      if (entry) run.emit({ kind: "open", slotId: entry.slotId });
      return;
    }
    case "offer": {
      if (run.world.destroyed || !run.world.editing) return;
      for (const entry of s.entries) {
        if (run.phase(entry) === "failed" && !run.popoverOn(entry.slotId)) run.tellFailed(entry);
      }
      if (s.publishing) return;
      const untold = s.entries.filter(
        (entry) => run.phase(entry) === "ready" && entry.told !== "ready" && !run.popoverOn(entry.slotId),
      );
      const newest = untold.reduce<Entry | undefined>(
        (best, entry) => (best === undefined || (entry.readySeq ?? 0) > (best.readySeq ?? 0) ? entry : best),
        undefined,
      );
      for (const entry of untold) entry.told = "ready";
      if (newest) run.tellReady(newest);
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
      for (const entry of holding) run.saveReady(entry);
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
      run.note(
        event.reason,
        run.dropWhere((entry) => event.found.includes(entry.id)),
      );
      return;
    case "itemRemoved": {
      const inItem = (path: string) => path === event.itemPath || path.startsWith(`${event.itemPath}.`);
      run.note(
        "remove",
        run.dropWhere((entry) => entry.key === event.key && inItem(entry.path)),
      );
      return;
    }
    case "listLanded": {
      if (run.world.destroyed) return;
      const moved = run.dropWhere(
        (entry) => entry.key === event.key && positionalLists(entry.path).includes(event.path),
      );
      if (moved.length > 0) run.note("list", moved);
      return;
    }
    case "catchUp":
      // Marked the same way, running or ready: Save holds its value against this document.
      for (const entry of s.entries) {
        if (entry.key === event.key && !event.skip.includes(entry.slotId)) entry.theirs = event.theirs;
      }
      return;
    case "refreshed": {
      const lost = run.dropWhere((entry) => !event.editable.includes(entry.key));
      if (lost.length > 0) run.note("refresh", lost);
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
