// The Publish sheet's readiness core (#84): what asking `publish-check` and marking fields does on each lifecycle
// event. Pure: `(state, event) → { state, effects }`, no DOM, timers or `fetch`. The shell is `readiness.ts` (carries
// the effects out) and the publish sheet in `mount.ts` (shows the rows). The table it follows is the board's
// "Lifecycle of a check" (docs/specs/artefacts/2026-12-publish-readiness.html); `readiness-core.test.ts` has one named
// row per cell of it.
//
// Invariants (the property test in readiness-core.test.ts checks each over random event sequences):
// - OWNERSHIP. The open Publish sheet owns every request. A document has a request (`queued` or `running`) only while
//   the sheet is open, and only in phase `checking` or `stale`. Nothing asks on Edit, on a field save with the sheet
//   closed, on a timer, or in the background: an `ask` effect is only ever an answer to `sheetOpened`, `retry`, or a
//   save, list change, catch-up, version-moving refresh, Discard or Restore while the sheet is open. Every one of
//   those that replaces the draft re-asks a listed row (review round 5): no row is left at `none` while the sheet is
//   open, so Confirm never sends a row unchecked.
// - SHEET CLOSED. Closing the sheet (by any route, `done` and `destroy` included) aborts every running request and
//   leaves every phase `none` with no issues. What outlives it is the markers (`marks`), a snapshot taken by `goTo`.
// - TICKETS. One ticket per document, only ever increasing (a document that leaves and comes back starts above its
//   old ticket, `floor`): every new ask, and every `refused`, takes the next one. An
//   `answered` or `timedOut` counts only when it carries the document's newest ticket while its request is running;
//   an older one changes nothing, so a late answer can't overwrite a newer state.
// - ONE REQUEST. At most one outstanding `ask` per document (every ask after the first is preceded by the `abort` of
//   the one it supersedes), and at most MAX_IN_FLIGHT running at once; the rest wait `queued`, first come first served.
//   `inFlight(state)` is exactly the number of documents with `request === "running"`.
// - ANNOUNCE. One `announce` per landing of the newest ticket (not ready, check failed), never for a dropped answer.
// - MARKERS. A document is kept in `docs` only while it has a request, a phase other than `none`, or markers. Markers
//   are set only by `goTo`, and go on: saving that field or a path above it (`save`, no ask), any change of a list
//   holding it (`listChange`: a move, add, remove, or its markup swapped or arranged; ruled in review round 1, so a
//   marker never lands on another item), a catch-up or a version-moving refresh (the draft was replaced), Discard,
//   Restore, `done`, `destroy`, and losing edit access. Every marker removal is an `unmark` effect, so the shell's DOM
//   and the state never disagree. `sheetClosed` leaves markers alone. After a `save` or `listChange` at path p, no
//   marker of the document sits at p or under it (`within`).
// - EDITING (review round 2). `editing` follows edit mode: true at mount, false after `done` and `destroy`, true again
//   on `edit`. Markers exist only while editing: `marks` is empty whenever `editing` is false, because `done` and
//   `destroy` take every marker off and a `goTo` while not editing is ignored (no marks stored, no focus). The sheet
//   may still be open outside editing (a review after a host `api.publish` conflict): its checks run as usual.
// - ROW VIEW (review round 3). What a sheet row draws is `rowView(doc)`, never the phase read on its own: a count of
//   things to fix is drawn only from an issue list that has some. A `stale` row with no issues (it was `ready`, then a
//   save landed) draws like `checking`; Confirm waits for both alike (`confirmPlan`). `announce` counts only a landed
//   or refused list with issues, so no route says "0 things to fix".
// - ACCESS (review round 3). `accessLost` with `publish` ends the row's request and answer; with `edit` it takes the
//   markers off. A 403 from `publish-check` is both (the route allows canEdit OR canPublish), so the shell sends both.
// - BOUND. No timer here: the 10 s timeout is an event (`timedOut`) the shell sends once per running request, and no
//   automatic retry exists (`retry` is the editor's press). One re-ask at most per landed draft change: a `listChange`
//   asks again only when `written` (a write landed); a markup-only swap or arrangement never asks.
import type { PublishCheckIssue } from "../http/wire-types.ts";

/** At most this many documents are asked about at once; the rest wait their turn. */
export const MAX_IN_FLIGHT = 4;

/**
 * One missing thing, as the host's rule worded it: the wire shape of `publish-check`. `field` may be absent: a server
 * from before it, or a refusal body without it, falls back to matching `path` (review round 4).
 */
export type Issue = Omit<PublishCheckIssue, "field"> & { field?: string };

/** A field the markers dress: its own path (`FieldRecord.info.path`) and the host's messages for it. */
export interface Mark {
  path: string;
  messages: string[];
}

export type Phase = "none" | "checking" | "ready" | "notReady" | "failed" | "stale";

export interface DocReadiness {
  phase: Phase;
  /** `queued` waits for one of MAX_IN_FLIGHT places; `running` has had its `ask` effect. Idle means neither. */
  request: "idle" | "queued" | "running";
  /** The newest ticket issued for this document. */
  ticket: number;
  /** The last answer's issues: shown in `notReady`, shown muted while `stale`, empty otherwise. */
  issues: Issue[];
  marks: Mark[];
}

export interface ReadinessState {
  sheet: boolean;
  /** The chrome is in edit mode: Go to field and markers exist only then (review round 2). */
  editing: boolean;
  docs: Record<string, DocReadiness>;
  /** Keys with a queued request, oldest first. */
  queue: string[];
  /** The highest ticket of a document that left `docs`: one that comes back starts above it, so a late answer can't match. */
  floor: number;
}

export type ReadinessEvent =
  /** The editor pressed Edit: the chrome dresses the page again. */
  | { type: "edit" }
  | { type: "sheetOpened"; keys: string[] }
  | { type: "sheetClosed" }
  /** `result` null is a request that failed: the network, a 5xx. */
  | {
      type: "answered";
      key: string;
      ticket: number;
      result: { ready: true } | { ready: false; issues: Issue[] } | null;
    }
  | { type: "timedOut"; key: string; ticket: number }
  | { type: "retry"; key: string }
  /** A publish answered 422 `rule: "publish"`: its issues replace whatever the row showed. */
  | { type: "refused"; key: string; issues: Issue[] }
  | { type: "save"; key: string; path: string }
  /**
   * A list of the document changed at `path` (move, add, remove, or its markup swapped or arranged). `written` is a
   * write that landed (the draft moved); without it only the page's markup changed.
   */
  | { type: "listChange"; key: string; path: string; written: boolean }
  | { type: "catchUp"; key: string }
  | { type: "refresh"; key: string; moved: boolean }
  /** The editor pressed Go to field on `path`; `marks` are every missing field of the document that the page has. */
  | { type: "goTo"; key: string; path: string; marks: Mark[] }
  | { type: "discard"; key: string }
  | { type: "restore"; key: string }
  | { type: "accessLost"; key: string; publish: boolean; edit: boolean }
  | { type: "done" }
  | { type: "destroy" };

export type ReadinessEffect =
  | { type: "ask"; key: string; ticket: number }
  | { type: "abort"; key: string; ticket: number }
  /** The document's markers are exactly these now: the shell draws them and takes off any it had besides. */
  | { type: "mark"; key: string; marks: Mark[] }
  /** `paths` are field paths; without them, every marker of the document. */
  | { type: "unmark"; key: string; paths?: string[] }
  | { type: "announce"; key: string; kind: "notReady"; count: number }
  | { type: "announce"; key: string; kind: "failed" }
  | { type: "focus"; key: string; path: string };

export interface ReadinessStep {
  state: ReadinessState;
  effects: ReadinessEffect[];
}

/** The chrome mounts in edit mode, so a fresh core is editing. */
export const initialReadiness = (): ReadinessState => ({ sheet: false, editing: true, docs: {}, queue: [], floor: 0 });

/** Whether field path `path` is `root` or lies under it (`team` holds `team.0.name` and `team[_key=a].name`). */
export function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}.`) || path.startsWith(`${root}[`);
}

/** Phases in which an answer is on its way: the row waits, and Confirm waits with it. */
const asking = (phase: Phase) => phase === "checking" || phase === "stale";

/** Starts queued requests while a place is free, oldest first. */
function pump(state: ReadinessState, effects: ReadinessEffect[]): void {
  let running = inFlight(state);
  while (running < MAX_IN_FLIGHT && state.queue.length > 0) {
    const key = state.queue.shift() as string;
    const doc = state.docs[key];
    if (!doc || doc.request !== "queued") continue;
    doc.request = "running";
    running += 1;
    effects.push({ type: "ask", key, ticket: doc.ticket });
  }
}

/** Ends the document's request: a running one is aborted, a queued one is forgotten. */
function release(state: ReadinessState, key: string, effects: ReadinessEffect[]): void {
  const doc = state.docs[key];
  if (!doc) return;
  if (doc.request === "running") effects.push({ type: "abort", key, ticket: doc.ticket });
  if (doc.request === "queued") state.queue = state.queue.filter((queued) => queued !== key);
  doc.request = "idle";
}

/** A new ticket and a queued request, superseding whatever the document had. `pump` starts it. */
function reask(state: ReadinessState, key: string, phase: Phase, effects: ReadinessEffect[]): void {
  const doc = state.docs[key];
  if (!doc) return;
  release(state, key, effects);
  doc.ticket += 1;
  doc.request = "queued";
  doc.phase = phase;
  state.queue.push(key);
}

/** The draft moved under an open sheet: a row that was answered, or asked, or failed asks again. */
function draftMoved(state: ReadinessState, key: string, effects: ReadinessEffect[]): void {
  const doc = state.docs[key];
  if (!state.sheet || !doc || doc.phase === "none") return;
  reask(state, key, doc.phase === "checking" || doc.phase === "failed" ? "checking" : "stale", effects);
}

/** Drops the document's entry once it holds nothing, remembering its ticket. */
function tidy(state: ReadinessState, key: string): void {
  const doc = state.docs[key];
  if (!doc || doc.request !== "idle" || doc.phase !== "none" || doc.marks.length > 0) return;
  state.floor = Math.max(state.floor, doc.ticket);
  delete state.docs[key];
}

/** Takes off the document's markers at `root` or under it, as one `unmark` naming them. */
function unmarkWithin(state: ReadinessState, key: string, root: string, effects: ReadinessEffect[]): void {
  const doc = state.docs[key];
  if (!doc) return;
  const gone = doc.marks.filter((mark) => within(mark.path, root));
  if (gone.length === 0) return;
  doc.marks = doc.marks.filter((mark) => !within(mark.path, root));
  effects.push({ type: "unmark", key, paths: gone.map((mark) => mark.path) });
}

function unmarkAll(state: ReadinessState, key: string, effects: ReadinessEffect[]): void {
  const doc = state.docs[key];
  if (!doc || doc.marks.length === 0) return;
  doc.marks = [];
  effects.push({ type: "unmark", key });
}

function clearAnswer(doc: DocReadiness): void {
  doc.phase = "none";
  doc.issues = [];
}

/** Every request ends and every phase goes back to none; the markers are not the sheet's. */
function closeSheet(state: ReadinessState, effects: ReadinessEffect[]): void {
  for (const key of Object.keys(state.docs)) {
    release(state, key, effects);
    const doc = state.docs[key];
    if (doc) clearAnswer(doc);
    tidy(state, key);
  }
  state.queue = [];
  state.sheet = false;
}

/** A request's answer, for the newest ticket of a running request only; `null` is a failed check. */
function land(
  state: ReadinessState,
  key: string,
  ticket: number,
  outcome: { ready: true } | { ready: false; issues: Issue[] } | "failed",
  effects: ReadinessEffect[],
): void {
  const doc = state.docs[key];
  if (!doc || doc.request !== "running" || doc.ticket !== ticket) return;
  doc.request = "idle";
  if (outcome === "failed") {
    clearAnswer(doc);
    doc.phase = "failed";
    effects.push({ type: "announce", key, kind: "failed" });
  } else if (outcome.ready || outcome.issues.length === 0) {
    clearAnswer(doc);
    doc.phase = "ready";
  } else {
    doc.phase = "notReady";
    doc.issues = outcome.issues;
    effects.push({ type: "announce", key, kind: "notReady", count: outcome.issues.length });
  }
}

export function stepReadiness(previous: ReadinessState, event: ReadinessEvent): ReadinessStep {
  const state = structuredClone(previous);
  const effects: ReadinessEffect[] = [];
  const doc = "key" in event ? state.docs[event.key] : undefined;
  switch (event.type) {
    case "edit":
      state.editing = true;
      break;
    case "sheetOpened": {
      closeSheet(state, effects);
      state.sheet = true;
      for (const key of new Set(event.keys)) {
        state.docs[key] ??= { phase: "none", request: "idle", ticket: state.floor, issues: [], marks: [] };
        reask(state, key, "checking", effects);
      }
      break;
    }
    case "sheetClosed":
      closeSheet(state, effects);
      break;
    case "answered":
      land(state, event.key, event.ticket, event.result === null ? "failed" : event.result, effects);
      break;
    case "timedOut":
      if (doc?.request === "running" && doc.ticket === event.ticket) {
        effects.push({ type: "abort", key: event.key, ticket: doc.ticket });
        // The abort above is the request's end: `land` takes it from here as a failed answer.
        land(state, event.key, event.ticket, "failed", effects);
      }
      break;
    case "retry":
      if (state.sheet && doc?.phase === "failed") reask(state, event.key, "checking", effects);
      break;
    case "refused":
      if (state.sheet && doc && event.issues.length > 0) {
        release(state, event.key, effects);
        doc.ticket += 1;
        doc.phase = "notReady";
        doc.issues = event.issues;
        effects.push({ type: "announce", key: event.key, kind: "notReady", count: event.issues.length });
      }
      break;
    case "save":
      // A save of a whole list replaces its items too: their markers go with the field's own.
      unmarkWithin(state, event.key, event.path, effects);
      draftMoved(state, event.key, effects);
      break;
    case "listChange":
      unmarkWithin(state, event.key, event.path, effects);
      if (event.written) draftMoved(state, event.key, effects);
      break;
    case "catchUp":
      unmarkAll(state, event.key, effects);
      draftMoved(state, event.key, effects);
      break;
    case "refresh":
      if (event.moved) {
        unmarkAll(state, event.key, effects);
        draftMoved(state, event.key, effects);
      }
      break;
    case "goTo": {
      // Markers dress fields, and fields are dressed only while editing: outside it there is nothing to go to.
      if (!state.editing) break;
      const target = (state.docs[event.key] ??= {
        phase: "none",
        request: "idle",
        ticket: state.floor,
        issues: [],
        marks: [],
      });
      const had = target.marks.length > 0;
      target.marks = event.marks.map((mark) => ({ path: mark.path, messages: [...mark.messages] }));
      if (target.marks.length > 0) effects.push({ type: "mark", key: event.key, marks: event.marks });
      else if (had) effects.push({ type: "unmark", key: event.key });
      effects.push({ type: "focus", key: event.key, path: event.path });
      break;
    }
    case "discard":
    case "restore":
      unmarkAll(state, event.key, effects);
      // The draft was replaced: a row the open sheet still lists asks again, as on a catch-up, so it never sits at
      // none for Confirm to send unchecked (review round 5). With the sheet closed there is no row and nothing to ask.
      draftMoved(state, event.key, effects);
      break;
    case "accessLost":
      if (event.publish) {
        release(state, event.key, effects);
        if (doc) clearAnswer(doc);
      }
      if (event.edit) unmarkAll(state, event.key, effects);
      break;
    case "done":
    case "destroy":
      for (const key of Object.keys(state.docs)) {
        release(state, key, effects);
        const held = state.docs[key];
        if (held) clearAnswer(held);
        unmarkAll(state, key, effects);
        tidy(state, key);
      }
      state.queue = [];
      state.sheet = false;
      state.editing = false;
      break;
  }
  if ("key" in event) tidy(state, event.key);
  pump(state, effects);
  return { state, effects };
}

/**
 * What a sheet row draws for a document: nothing, the checking line, the failed line with Retry, or the issue list
 * (muted while `stale`). A count is drawn only from a list that has issues (review round 3).
 */
export type RowView =
  { kind: "none" } | { kind: "checking" } | { kind: "failed" } | { kind: "issues"; stale: boolean; issues: Issue[] };

export function rowView(doc: DocReadiness | undefined): RowView {
  switch (doc?.phase) {
    case "checking":
      return { kind: "checking" };
    case "failed":
      return { kind: "failed" };
    case "notReady":
    case "stale":
      // A stale row with no issues was ready before the save: there is no old list to show, only the new question.
      if (doc.issues.length === 0) return { kind: "checking" };
      return { kind: "issues", stale: doc.phase === "stale", issues: doc.issues };
    default:
      return { kind: "none" };
  }
}

/** Documents with a running request: never more than MAX_IN_FLIGHT. */
export function inFlight(state: ReadinessState): number {
  return Object.values(state.docs).filter((doc) => doc.request === "running").length;
}

/** What Confirm does with the sheet's rows: wait for the unanswered ones, hold back the not ready, send the rest. */
export function confirmPlan(
  state: ReadinessState,
  keys: readonly string[],
): { wait: string[]; held: string[]; go: string[] } {
  const plan = { wait: [] as string[], held: [] as string[], go: [] as string[] };
  for (const key of keys) {
    const phase = state.docs[key]?.phase ?? "none";
    if (asking(phase)) plan.wait.push(key);
    else if (phase === "notReady") plan.held.push(key);
    else plan.go.push(key);
  }
  return plan;
}
