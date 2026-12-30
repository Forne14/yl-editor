// Panel writes (#98), the rules: `api.writeField` and `api.writeFields`. Pure: `(state, event) → { state, effects }`, no
// DOM, timers or `fetch`. The shell is panel-write.ts (the chain, the client) and its host in mount.ts (the page). The
// spec, with the table of every state against every event, is docs/specs/2026-12-98-panel-writes-policy.md; the rule
// numbers below are its own.
//
// The rules
// - One request, one answer (1). A call is refused at once, or joins its document's write chain and sends at most one
//   write when its turn comes. Nothing is retried, timed, cancelled or kept: the text is the panel's.
// - At the call (5, 7, 9), in this order: a bad call, a document the page hasn't loaded and a path that would write a
//   list or a whole item are refused before any widget is touched. Then an overlapping open widget commits, so the
//   page's edit is ahead on the chain, and an overlapping one still opening is given up. Then the call joins.
// - At its turn (6, 7): a document that has gone is `not_found`; a `basedOn` older than the last document taken from
//   another editor is a `conflict`, without a request; a `basedOn` newer than the session's version is what is sent,
//   and the answer is then another editor's document plus this write (`as: "foreign"`); else the session's version is.
// - Landed (8) and failed (3, 4): see `landed` and `failed`. After `destroy()` only the session and the page's content
//   are written: no toast, chrome, page request or focus.
//
// Invariants (the property test in panel-write-core.test.ts checks them over random event sequences)
// - CLAIM. A call is in `calls` from `join` to its one ending (`landed`, `failed`, or a `turn` that refuses it), and
//   `join` puts it there in the step that says `enqueue`: a path is on its way (`holds`) exactly while its task is on
//   the chain. The shell steps the ending inside that task, before the chain goes on, so nobody waiting on the chain
//   finds a path still held behind it (a wait on `Session.isSaving` always ends).
// - ONCE. At most one `send` per call, and nothing for a call that has ended: a late event for its id does nothing.
// - LAST ACTION WINS. While a path is held no overlapping field opens and no overlapping ready upload is saved, so no
//   page edit can slip into an earlier place on the chain; a Retry or Keep mine joins behind the call and wins.
// - BOUNDS. One entry per call still on a chain; no timer, retry or cache.
// - OVERLAP is conservative: an index and a key at one depth count as the same item, as in `pathsOverlap` (path.ts,
//   which brings zod in; a parity test holds the two together). A malformed path overlaps nothing.
import { KEY_ID, isItemKey } from "./dom.ts";

// ---------- Paths ----------

type Segment = string | number | { key: string };

const KEY_MARKER = "[_key=";
const KEYED_PART = new RegExp(`^(.+)\\[_key=(${KEY_ID})\\]$`);
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

/** `parsePath` of path.ts without its zod, and without throwing: undefined for a path it refuses. */
export function segmentsOf(path: string): Segment[] | undefined {
  throw new Error("not implemented");
}

function sameStep(left: Segment, right: Segment): boolean {
  if (typeof left === "object" && typeof right === "object") return left.key === right.key;
  if (typeof left === "object") return typeof right === "number";
  if (typeof right === "object") return typeof left === "number";
  return left === right;
}

function overlap(left: readonly Segment[], right: readonly Segment[]): boolean {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.every((segment, index) => sameStep(segment, long[index] as Segment));
}

/** Whether two paths are equal or one contains the other. */
export function overlaps(left: string, right: string): boolean {
  throw new Error("not implemented");
}

/** Whether `outer` equals `inner` or contains it. */
export function covers(outer: string, inner: string): boolean {
  throw new Error("not implemented");
}

/** Whether writing `path` replaces the list at `list`: it equals it, contains it, or is one whole item of it (7). */
export function writesList(path: string, list: string): boolean {
  throw new Error("not implemented");
}

/** The path of the item of `list` that `path` sits in, as `path` writes it; undefined when it sits in none. */
export function itemPathIn(path: string, list: string): string | undefined {
  throw new Error("not implemented");
}

// ---------- The call ----------

/** A call's arguments, checked and copied. */
export interface PanelCall {
  key: string;
  entries: readonly { path: string; value: unknown }[];
  basedOn?: number;
}

export type Refusal = { code: "bad_request" | "not_found" | "conflict"; message: string };

/** A copy of `value` as JSON carries it, or undefined when it can't. */
function copied(value: unknown): { value: unknown } | undefined {
  try {
    const text = JSON.stringify(value, (_, held: unknown) => {
      if (typeof held === "function" || typeof held === "symbol") throw new TypeError("not JSON");
      // JSON would write null in its place.
      if (typeof held === "number" && !Number.isFinite(held)) throw new TypeError("not JSON");
      return held;
    }) as string | undefined;
    return text === undefined ? undefined : { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

/** Reads a call's arguments as the panel gave them (9): the call, its values copied, or why it is a bad one. */
export function readCall(
  method: string,
  key: unknown,
  entries: unknown,
  options: unknown,
): { call: PanelCall } | { refusal: Refusal } {
  throw new Error("not implemented");
}

// ---------- The step ----------

/** Whose document the answer is: the session's own next version, or one that holds another editor's change too (6). */
export type AnswerAs = "own" | "foreign";

export interface QueuedCall {
  readonly id: number;
  readonly key: string;
  readonly paths: readonly string[];
  readonly basedOn?: number;
  /** Set once its request is on the wire. */
  readonly sent?: { readonly as: AnswerAs };
}

export interface PanelState {
  /** The calls on a chain, in call order. */
  readonly calls: readonly QueuedCall[];
  readonly nextId: number;
  readonly destroyed: boolean;
}

export const initialPanel: PanelState = { calls: [], nextId: 1, destroyed: false };

interface Address {
  key: string;
  path: string;
}

/** What the page holds at the call, read by the shell. */
export interface PageFacts {
  /** The session has the document. */
  loaded: boolean;
  /** The paths of the document's lists on the page. */
  lists: readonly string[];
  /** The field whose widget is open. */
  open?: Address;
  /** The field whose widget is still reading its value. */
  opening?: Address;
}

export type PanelEvent =
  /** A panel called: `join` follows once the open widget it overlaps has committed. */
  | { type: "call"; key: string; paths: readonly string[]; page: PageFacts }
  | { type: "join"; key: string; paths: readonly string[]; basedOn?: number }
  /** The call's turn on the chain; `document` is what the session holds, undefined when it has gone. */
  | { type: "turn"; id: number; document: { version: number; foreign: number | undefined } | undefined }
  | { type: "landed"; id: number }
  | { type: "failed"; id: number; conflict: boolean }
  | { type: "destroy" };

export type PanelEffect =
  /** The promise rejects with this. `warn`: the developer hears why in the console (7). */
  | { kind: "reject"; refusal: Refusal; warn: boolean }
  | { kind: "commitOpen" }
  | { kind: "giveUpOpening" }
  | { kind: "join" }
  | { kind: "saving" }
  | { kind: "enqueue"; id: number }
  | { kind: "send"; expected: number; as: AnswerAs }
  | { kind: "take"; as: AnswerAs }
  | { kind: "count" }
  | { kind: "dropFailed" }
  | { kind: "listsLanded" }
  | { kind: "askAgain" }
  /** `document`: every field and list of the document, as after a catch-up; `paths`: the overlapping fields. */
  | { kind: "repaint"; what: "document" | "paths" }
  /** The page shows the document the session already holds: a conflict told without a request. */
  | { kind: "showHeld" }
  | { kind: "dataOrder" }
  | { kind: "saved" }
  | { kind: "forgetUndo" }
  | { kind: "toast"; what: "failed" | "conflict" }
  /** Whatever waited on the document is checked again. */
  | { kind: "recheck" };

export interface PanelStep {
  state: PanelState;
  effects: PanelEffect[];
}

/** Whether a panel write to `key` is on its way: with `path`, one that overlaps it. */
export function holds(state: PanelState, key: string, path?: string): boolean {
  throw new Error("not implemented");
}

export function panelStep(state: PanelState, event: PanelEvent): PanelStep {
  throw new Error(`not implemented: ${event.type}, ${state.nextId}`);
}
