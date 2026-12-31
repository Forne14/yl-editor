// The readiness core: what asking `publish-check` does on each lifecycle event (#84), and which fields are marked as
// missing something after Go to field (#102). Pure: `(state, event) → { state, effects }`, no DOM, timers or `fetch`.
// The shell is `readiness.ts` (carries the effects out), with the publish sheet (shows the rows) and `showField` (draws
// a marked field) in `mount.ts`. The tables it follows are the board's "Lifecycle of a check"
// (docs/specs/artefacts/2026-12-publish-readiness.html) and docs/specs/2026-12-102-field-markers-policy.md, whose rule
// numbers the MARKS lines give. `readiness-core.test.ts` has one named row per cell.
//
// Invariants (the property test in readiness-core.test.ts checks each over random event sequences):
// Field markers (`marks`, #102):
// - MARKS OWNED. `marks` is written here only, and only `goTo` adds one, while editing: it replaces the document's marks
//   with the ones it carries (rule 1). Not editing there are none (`done` and `destroy` clear all, rule 12). A document
//   without a mark has no entry.
// - MARKS APART. `docs`, the sheet and the requests never touch `marks`, and no mark asks anything: `sheetOpened`,
//   `sheetClosed`, `accessLost`, `refused`, `retry` and `timedOut` leave them as they are (rule 2). One answer does: a
//   check whose newest ticket lands ready clears its document's (rule 10).
// - MARKS AND WRITES. After `saved`, no mark's field path equals, contains or sits under a written path. Paths are
//   compared as written (an index is never taken for a key): the shell sends each path in every form a field may write it,
//   each item on the way by key or by index (`writtenPaths`). After `listWritten`, no mark's issue is on that list or above it, and none names one of its items
//   by position; a mark whose issue is inside a keyed item stays, whether or not that item is still stored (rules 8, 9).
// - MARKS GONE. `took`, `discard`, `restore`, `gone`, `published`, `editLost` and `refreshed` with `foreign` leave the
//   document without marks (rules 10 and 11). Every other event keeps them.
// - MARKS DRAWN. One `redraw` per document whose marks changed, in the step that changed them, and before any `focus`
//   (rule 4). No event redraws a document whose marks stayed, but a second `goTo`.
// - MARKS BOUND. At most one mark per issue and field it reaches, per document; no request, timer or retry is theirs.
// The Publish sheet's checks (#84):
// - OWNERSHIP. The open Publish sheet owns every request. A document has a request (`queued` or `running`) only while
//   the sheet is open, and only in phase `checking` or `stale`. Nothing asks on Edit, on a write with the sheet
//   closed, on a timer, or in the background: an `ask` effect is only ever an answer to `sheetOpened`, `retry`, or a
//   write, catch-up, version-moving refresh, Discard or Restore while the sheet is open. Every one of those that
//   replaces the draft re-asks a listed row (review round 5): no listed row is left at `none` while the sheet is open,
//   so Confirm never sends a row unchecked.
// - SHEET CLOSED. Closing the sheet (by any route, `done` and `destroy` included) aborts every running request and
//   leaves no document behind: `docs` is empty and the queue too.
// - TICKETS. One ticket per document, only ever increasing (a document that leaves and comes back starts above its
//   old ticket, `floor`): every new ask, and every `refused`, takes the next one. An `answered` or `timedOut` counts
//   only when it carries the document's newest ticket while its request is running; an older one changes nothing, so
//   a late answer can't overwrite a newer state.
// - ONE REQUEST. At most one outstanding `ask` per document (every ask after the first is preceded by the `abort` of
//   the one it supersedes), and at most MAX_IN_FLIGHT running at once; the rest wait `queued`, first come first served.
//   `inFlight(state)` is exactly the number of documents with `request === "running"`.
// - ANNOUNCE. One `announce` per landing of the newest ticket (not ready, check failed), never for a dropped answer.
// - KEPT. A document is kept in `docs` only while it has a request or a phase other than `none`.
// - EDITING (review round 2). `editing` follows edit mode: true at mount, false after `done` and `destroy`, true again
//   on `edit`. Go to field exists only while editing: a `goTo` outside it is ignored (no focus). The sheet may still be
//   open outside editing (a review after a host `api.publish` conflict): its checks run as usual. `goTo` changes nothing
//   but the marks: it focuses the field, never opens it.
// - ROW VIEW (review round 3). What a sheet row draws is `rowView(doc)`, never the phase read on its own: a count of
//   things to fix is drawn only from an issue list that has some. A `stale` row with no issues (it was `ready`, then a
//   write landed) draws like `checking`; Confirm waits for both alike (`confirmPlan`). `announce` counts only a landed
//   or refused list with issues, so no route says "0 things to fix".
// - ACCESS (review round 3). `accessLost` ends the row's request and answer: its publish access went, or the row left
//   the sheet. A 403 from `publish-check` is both rights lost (the route allows canEdit OR canPublish): the shell drops
//   both in the session and sends `accessLost`.
// - BOUND. No timer here: the 10 s timeout is an event (`timedOut`) the shell sends once per running request, and no
//   automatic retry exists (`retry` is the editor's press). One re-ask per draft change the chrome hears of; a refresh
//   that reads a version this session wrote itself may re-ask once more (it doesn't track its own writes), so at most
//   one extra request per listed document per refresh, superseding the one before it.
import type { PublishCheckIssue } from "../http/wire-types.ts";

/** At most this many documents are asked about at once; the rest wait their turn. */
export const MAX_IN_FLIGHT = 4;

/**
 * One missing thing, as the host's rule worded it: the wire shape of `publish-check`. `field` may be absent: a server
 * from before it, or a refusal body without it, falls back to matching `path` (review round 4).
 */
export type Issue = Omit<PublishCheckIssue, "field"> & { field?: string };

export type Phase = "none" | "checking" | "ready" | "notReady" | "failed" | "stale";

export interface DocReadiness {
  phase: Phase;
  /** `queued` waits for one of MAX_IN_FLIGHT places; `running` has had its `ask` effect. Idle means neither. */
  request: "idle" | "queued" | "running";
  /** The newest ticket issued for this document. */
  ticket: number;
  /** The last answer's issues: shown in `notReady`, shown muted while `stale`, empty otherwise. */
  issues: Issue[];
}

/** One missing thing drawn on one page field (#102). */
export interface Mark {
  /** The field it is drawn on, as the page writes its path. A write clears the mark by this path (rule 8). */
  path: string;
  /** The path of the issue it came from, keyed where the item has a key: what a list write asks about (rule 9). */
  issue: string;
  /** The host's words, as sent. */
  message: string;
}

export interface ReadinessState {
  sheet: boolean;
  /** The chrome is in edit mode: Go to field exists only then (review round 2). */
  editing: boolean;
  docs: Record<string, DocReadiness>;
  /** The field markers, per document that has any (#102). Apart from `docs`: the sheet and its rows never touch them. */
  marks: Record<string, Mark[]>;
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
  /** A write of this session landed in the draft: a field save, or a list's move, add or remove. */
  | { type: "save"; key: string }
  | { type: "catchUp"; key: string }
  /** `moved`: the refresh found a version other than the one the session held before it. */
  | { type: "refresh"; key: string; moved: boolean }
  /** The editor pressed Go to field on the field at `path`; `marks` is every field the document's issues reach now. */
  | { type: "goTo"; key: string; path: string; marks: Mark[] }
  /** A field save or a panel's write landed. `paths`: each written path, in every form a field may write it. */
  | { type: "saved"; key: string; paths: string[] }
  /** A write to the list at `path` landed: an item added, moved, removed, duplicated or put back. */
  | { type: "listWritten"; key: string; path: string }
  /** A Publish or Publish at landed, by any route. */
  | { type: "published"; key: string }
  /** The session took another editor's document. */
  | { type: "took"; key: string }
  | { type: "editLost"; key: string }
  /** The document is gone: a Discard deleted it, or a refresh no longer finds it. */
  | { type: "gone"; key: string }
  /** A refresh read the document; `foreign`: it found another editor's version. */
  | { type: "refreshed"; key: string; foreign: boolean }
  | { type: "discard"; key: string }
  | { type: "restore"; key: string }
  /** The row's check ends: its publish access went (a refresh, a 403), or the row left the sheet. */
  | { type: "accessLost"; key: string }
  | { type: "done" }
  | { type: "destroy" };

export type ReadinessEffect =
  | { type: "ask"; key: string; ticket: number }
  | { type: "abort"; key: string; ticket: number }
  | { type: "announce"; key: string; kind: "notReady"; count: number }
  | { type: "announce"; key: string; kind: "failed" }
  /** The document's marks changed: its dressed fields and the badge are drawn again. */
  | { type: "redraw"; key: string }
  | { type: "focus"; key: string; path: string };

export interface ReadinessStep {
  state: ReadinessState;
  effects: ReadinessEffect[];
}

/** The chrome mounts in edit mode, so a fresh core is editing. */
export const initialReadiness = (): ReadinessState => ({
  sheet: false,
  editing: true,
  docs: {},
  marks: {},
  queue: [],
  floor: 0,
});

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
  if (!doc || doc.request !== "idle" || doc.phase !== "none") return;
  state.floor = Math.max(state.floor, doc.ticket);
  delete state.docs[key];
}

/** Keeps the document's marks that `keep` accepts, and draws it again when some went. */
function keepMarks(
  state: ReadinessState,
  key: string,
  effects: ReadinessEffect[],
  keep: (mark: Mark) => boolean = () => false,
): void {
  const marks = state.marks[key];
  if (!marks) return;
  const kept = marks.filter(keep);
  if (kept.length === marks.length) return;
  if (kept.length > 0) state.marks[key] = kept;
  else delete state.marks[key];
  effects.push({ type: "redraw", key });
}

/** Whether `path` counts an item of the list at `list` by position (`team.0.photo` for `team`). */
const byPosition = (path: string, list: string) =>
  path.startsWith(`${list}.`) && /^\d+(\.|\[|$)/.test(path.slice(list.length + 1));

function clearAnswer(doc: DocReadiness): void {
  doc.phase = "none";
  doc.issues = [];
}

/** Every request ends and every phase goes back to none: no document is left. */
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
    // Nothing is missing any more (ruled in #102, Q3).
    keepMarks(state, key, effects);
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
        state.docs[key] ??= { phase: "none", request: "idle", ticket: state.floor, issues: [] };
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
    case "catchUp":
      draftMoved(state, event.key, effects);
      break;
    case "refresh":
      if (event.moved) draftMoved(state, event.key, effects);
      break;
    case "goTo":
      // Fields are dressed only while editing: outside it there is nothing to go to. Focused, never opened.
      if (!state.editing) break;
      if (event.marks.length > 0) {
        state.marks[event.key] = structuredClone(event.marks);
        effects.push({ type: "redraw", key: event.key });
      } else keepMarks(state, event.key, effects);
      effects.push({ type: "focus", key: event.key, path: event.path });
      break;
    case "saved":
      keepMarks(
        state,
        event.key,
        effects,
        ({ path }) => !event.paths.some((written) => within(path, written) || within(written, path)),
      );
      break;
    case "listWritten":
      keepMarks(
        state,
        event.key,
        effects,
        ({ path, issue }) =>
          !within(event.path, issue) && !byPosition(issue, event.path) && !byPosition(path, event.path),
      );
      break;
    case "published":
    case "took":
    case "editLost":
    case "gone":
      keepMarks(state, event.key, effects);
      break;
    case "refreshed":
      if (event.foreign) keepMarks(state, event.key, effects);
      break;
    case "discard":
    case "restore":
      keepMarks(state, event.key, effects);
      // The draft was replaced: a row the open sheet still lists asks again, as on a catch-up, so it never sits at
      // none for Confirm to send unchecked (review round 5). With the sheet closed there is no row and nothing to ask.
      draftMoved(state, event.key, effects);
      break;
    case "accessLost":
      release(state, event.key, effects);
      if (doc) clearAnswer(doc);
      break;
    case "done":
    case "destroy":
      closeSheet(state, effects);
      for (const key of Object.keys(state.marks)) keepMarks(state, key, effects);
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
