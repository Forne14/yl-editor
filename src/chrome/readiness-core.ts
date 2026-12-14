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
//   save, list change, catch-up or version-moving refresh while the sheet is open.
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
//   are set only by `goTo`, and go on: saving that field (`save`, no ask), a catch-up or a version-moving refresh
//   (the draft was replaced), Discard, Restore, `done`, `destroy`, and losing edit access. Every marker removal is an
//   `unmark` effect, so the shell's DOM and the state never disagree. `sheetClosed` leaves markers alone.
// - BOUND. No timer here: the 10 s timeout is an event (`timedOut`) the shell sends once per running request, and no
//   automatic retry exists (`retry` is the editor's press). One re-ask at most per landed draft change.
import type { PublishCheckIssue, PublishCheckResponse } from "../http/wire-types.ts";

/** At most this many documents are asked about at once; the rest wait their turn. */
export const MAX_IN_FLIGHT = 4;

/** One missing thing, as the host's rule worded it: the wire shape of `publish-check`. */
export type Issue = PublishCheckIssue;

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
  docs: Record<string, DocReadiness>;
  /** Keys with a queued request, oldest first. */
  queue: string[];
  /** The highest ticket of a document that left `docs`: one that comes back starts above it, so a late answer can't match. */
  floor: number;
}

export type ReadinessEvent =
  | { type: "sheetOpened"; keys: string[] }
  | { type: "sheetClosed" }
  /** `result` null is a request that failed: the network, a 5xx. */
  | { type: "answered"; key: string; ticket: number; result: PublishCheckResponse | null }
  | { type: "timedOut"; key: string; ticket: number }
  | { type: "retry"; key: string }
  /** A publish answered 422 `rule: "publish"`: its issues replace whatever the row showed. */
  | { type: "refused"; key: string; issues: Issue[] }
  | { type: "save"; key: string; path: string }
  | { type: "listChange"; key: string }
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

export const initialReadiness = (): ReadinessState => ({ sheet: false, docs: {}, queue: [], floor: 0 });

export function stepReadiness(_state: ReadinessState, _event: ReadinessEvent): ReadinessStep {
  throw new Error("not implemented");
}

/** Documents with a running request: never more than MAX_IN_FLIGHT. */
export function inFlight(_state: ReadinessState): number {
  throw new Error("not implemented");
}

/** What Confirm does with the sheet's rows: wait for the unanswered ones, hold back the not ready, send the rest. */
export function confirmPlan(
  _state: ReadinessState,
  _keys: readonly string[],
): { wait: string[]; held: string[]; go: string[] } {
  throw new Error("not implemented");
}
