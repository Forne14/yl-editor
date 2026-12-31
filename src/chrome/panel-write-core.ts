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
// - BOTH. A `foreign` answer is another editor's document and this session's write at once: it does all a catch-up does
//   (taken, the page repainted, the Undo windows gone) and all an own write does (counted, a review at the version it
//   was sent with moved on, uploads of a replaced list dropped).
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
  const segments: Segment[] = [];
  for (const part of path.split(".")) {
    const keyed = part.includes(KEY_MARKER) ? KEYED_PART.exec(part) : undefined;
    if (keyed === null) return undefined;
    const name = keyed?.[1] ?? part;
    if (name === "" || name.includes(KEY_MARKER) || FORBIDDEN.has(name)) return undefined;
    segments.push(/^\d+$/.test(name) ? Number(name) : name);
    if (!keyed) continue;
    if (!isItemKey(keyed[2])) return undefined;
    segments.push({ key: keyed[2] });
  }
  return segments;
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
  const a = segmentsOf(left);
  const b = segmentsOf(right);
  return a !== undefined && b !== undefined && overlap(a, b);
}

/** Whether `outer` equals `inner` or contains it. */
export function covers(outer: string, inner: string): boolean {
  const a = segmentsOf(outer);
  const b = segmentsOf(inner);
  return a !== undefined && b !== undefined && a.length <= b.length && overlap(a, b);
}

/**
 * Whether a landed write to `written` surely replaced what is at `path`: a failed value there is dropped (5). Unlike
 * `overlaps`, an index and a key are not the same item here: when it isn't clear, the editor's text is kept.
 */
export function replaces(written: string, path: string): boolean {
  if (!covers(written, path)) return false;
  const inner = segmentsOf(path) as Segment[];
  return (segmentsOf(written) as Segment[]).every((step, index) => typeof step === typeof inner[index]);
}

/** Whether writing `path` replaces the list at `list`: it equals it, contains it, or is one whole item of it (7). */
export function writesList(path: string, list: string): boolean {
  if (covers(path, list)) return true;
  const written = segmentsOf(path);
  return (
    written !== undefined &&
    covers(list, path) &&
    written.length === (segmentsOf(list) as Segment[]).length + 1 &&
    typeof written.at(-1) !== "string"
  );
}

/** The path of the item of `list` that `path` sits in, as `path` writes it; undefined when it sits in none. */
export function itemPathIn(path: string, list: string): string | undefined {
  const written = segmentsOf(path);
  const depth = (segmentsOf(list)?.length ?? 0) + 1;
  if (!written || written.length <= depth || !covers(list, path) || typeof written[depth - 1] === "string")
    return undefined;
  const parts = path.split(".");
  for (let end = 1; end <= parts.length; end += 1) {
    const candidate = parts.slice(0, end).join(".");
    if (segmentsOf(candidate)?.length === depth) return candidate;
  }
  return undefined;
}

// ---------- The call ----------

/** A call's arguments, checked and copied. */
export interface PanelCall {
  key: string;
  entries: readonly { path: string; value: unknown }[];
  basedOn?: number;
}

export type Refusal = { code: "bad_request" | "not_found" | "conflict"; message: string };

/** The objects JSON carries (a date is a string by then): plain ones, arrays and boxed values. */
const JSON_OBJECT = /^\[object (Object|Array|String|Number|Boolean)\]$/;

/** A copy of `value` as JSON carries it, or undefined when it can't. */
function copied(value: unknown): { value: unknown } | undefined {
  try {
    const text = JSON.stringify(value, function (this: Record<string, unknown>, name, held: unknown) {
      // JSON would write null in place of these. `this[name]` is the value before its `toJSON`, as an invalid date's.
      const given = this[name];
      if (held === undefined && Array.isArray(this)) throw new TypeError("not JSON");
      if (given instanceof Date && Number.isNaN(given.getTime())) throw new TypeError("not JSON");
      // A Map, a Set or a file: JSON would write `{}`.
      if (typeof held === "object" && held !== null && !JSON_OBJECT.test(Object.prototype.toString.call(held)))
        throw new TypeError("not JSON");
      if (typeof held === "function" || typeof held === "symbol") throw new TypeError("not JSON");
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
  const bad = (message: string) => ({ refusal: { code: "bad_request" as const, message: `${method}: ${message}` } });
  if (typeof key !== "string") return bad("the document key is not a string");
  if (typeof options === "number") return bad(`pass { basedOn: ${options} } as the options, not a bare number`);
  const { basedOn } = (options ?? {}) as { basedOn?: unknown };
  if (basedOn !== undefined && !Number.isInteger(basedOn)) return bad("basedOn is not a version number");
  if (!Array.isArray(entries) || entries.length === 0) return bad("there is nothing to write");
  const read: { path: string; value: unknown }[] = [];
  for (const entry of entries as unknown[]) {
    const { path, value } = (entry ?? {}) as { path?: unknown; value?: unknown };
    if (typeof path !== "string") return bad("a path is not a string");
    const copy = copied(value);
    if (!copy) return bad(`the value for ${path} can't be sent as JSON`);
    read.push({ path, value: copy.value });
  }
  return { call: { key, entries: read, ...(basedOn === undefined ? {} : { basedOn: basedOn as number }) } };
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
  return state.calls.some(
    (call) => call.key === key && (path === undefined || call.paths.some((held) => overlaps(held, path))),
  );
}

const without = (state: PanelState, id: number): PanelState => ({
  ...state,
  calls: state.calls.filter((call) => call.id !== id),
});

const reject = (code: Refusal["code"], message: string, warn = false): PanelEffect => ({
  kind: "reject",
  refusal: { code, message },
  warn,
});

const DESTROYED = reject("bad_request", "The editor has been destroyed");

export function panelStep(state: PanelState, event: PanelEvent): PanelStep {
  switch (event.type) {
    case "call":
      return { state, effects: atCall(state, event) };
    case "join": {
      if (state.destroyed) return { state, effects: [DESTROYED] };
      const { key, paths, basedOn } = event;
      const id = state.nextId;
      const call = { id, key, paths, ...(basedOn === undefined ? {} : { basedOn }) };
      return {
        state: { ...state, nextId: id + 1, calls: [...state.calls, call] },
        effects: [{ kind: "saving" }, { kind: "enqueue", id }],
      };
    }
    case "destroy":
      return { state: { ...state, destroyed: true }, effects: [] };
  }
  const call = state.calls.find((candidate) => candidate.id === event.id);
  if (!call) return { state, effects: [] };
  switch (event.type) {
    case "turn":
      return call.sent ? { state, effects: [] } : atTurn(state, call, event.document);
    case "landed":
      return { state: without(state, call.id), effects: landed(state, call.sent?.as ?? "own") };
    case "failed":
      return { state: without(state, call.id), effects: failed(state, event.conflict) };
  }
}

function atCall(state: PanelState, { key, paths, page }: Extract<PanelEvent, { type: "call" }>): PanelEffect[] {
  if (state.destroyed) return [DESTROYED];
  if (!page.loaded) return [reject("not_found", `The page has not loaded a document ${key}`, true)];
  for (const path of paths) {
    const list = page.lists.find((candidate) => writesList(path, candidate));
    if (list === undefined) continue;
    const message = `${path} would write the list ${list} on the page, or a whole item of it. Write a field inside an item`;
    return [reject("bad_request", message, true)];
  }
  const touches = (field: Address | undefined) =>
    field !== undefined && field.key === key && paths.some((path) => overlaps(path, field.path));
  return [
    ...(touches(page.open) ? [{ kind: "commitOpen" } as const] : []),
    ...(touches(page.opening) ? [{ kind: "giveUpOpening" } as const] : []),
    { kind: "join" },
  ];
}

function atTurn(
  state: PanelState,
  call: QueuedCall,
  document: Extract<PanelEvent, { type: "turn" }>["document"],
): PanelStep {
  const refused = (code: Refusal["code"], message: string, told: PanelEffect[]): PanelStep => ({
    state: without(state, call.id),
    effects: [reject(code, message), ...(state.destroyed ? [] : told)],
  });
  // The words are the server's own, for the same two refusals.
  if (!document)
    return refused("not_found", `No document ${call.key}`, [{ kind: "toast", what: "failed" }, { kind: "recheck" }]);
  const { version, foreign } = document;
  const { basedOn } = call;
  if (basedOn !== undefined && foreign !== undefined && basedOn < foreign)
    return refused("conflict", `Document ${call.key} is at version ${version}, not the expected ${basedOn}`, [
      { kind: "showHeld" },
      ...failed(state, true),
    ]);
  const as: AnswerAs = basedOn !== undefined && basedOn > version ? "foreign" : "own";
  const expected = as === "foreign" ? (basedOn as number) : version;
  return {
    state: { ...state, calls: state.calls.map((other) => (other === call ? { ...call, sent: { as } } : other)) },
    effects: [{ kind: "send", expected, as }],
  };
}

/** The write is in the draft (8). Another editor's document is asked about and its lists redrawn by its own path. */
function landed({ destroyed }: PanelState, as: AnswerAs): PanelEffect[] {
  const content: PanelEffect[] = [
    { kind: "take", as },
    { kind: "count" },
    { kind: "dropFailed" },
    { kind: "repaint", what: as === "foreign" ? "document" : "paths" },
  ];
  if (destroyed) return content;
  return [
    ...content,
    ...(as === "own"
      ? [{ kind: "askAgain" } as const, { kind: "dataOrder" } as const]
      : [{ kind: "forgetUndo" } as const]),
    { kind: "saved" },
    // After the Saved toast, so its note about a dropped upload is the one that shows.
    { kind: "listsLanded" },
    { kind: "recheck" },
  ];
}

/** Nothing was written (3, 4): only said. A conflict's catch-up and repaint are `guarded`'s, in mount.ts. */
function failed({ destroyed }: PanelState, conflict: boolean): PanelEffect[] {
  if (destroyed) return [];
  return [
    ...(conflict ? [{ kind: "forgetUndo" } as const] : []),
    { kind: "toast", what: conflict ? "conflict" : "failed" },
    { kind: "recheck" },
  ];
}
