import { PathError, type ArrayOp, type PathSegment, type WriteEntry } from "./types.ts";

const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

/** A stable-key segment: resolves to the array element whose own `_key` equals `key`. See docs/paths.md. */
export interface KeySegment {
  readonly key: string;
}

/** Any segment the path functions accept: a property name, an array index, or a stable key. */
export type Segment = PathSegment | KeySegment;

const KEY_ID = /^[A-Za-z0-9_-]+$/;
const KEYED_PART = /^(.+)\[_key=([A-Za-z0-9_-]+)\]$/;
const KEY_MARKER = "[_key=";

function isKeySegment(seg: Segment): seg is KeySegment {
  return typeof seg === "object" && seg !== null;
}

function plainSegment(part: string, path: string): PathSegment {
  if (part.length === 0) throw new PathError(`Empty segment in ${path}`);
  if (FORBIDDEN.has(part)) throw new PathError(`Forbidden segment ${part}`);
  return /^\d+$/.test(part) ? Number(part) : part;
}

/** Whether `id` is a `_key` the paths accept: the id alphabet, and not a forbidden name. */
export function isKeyId(id: unknown): id is string {
  return typeof id === "string" && KEY_ID.test(id) && !FORBIDDEN.has(id);
}

function keySegment(id: string): KeySegment {
  if (!KEY_ID.test(id)) throw new PathError(`Invalid _key ${JSON.stringify(id)}`);
  if (FORBIDDEN.has(id)) throw new PathError(`Forbidden _key ${id}`);
  return { key: id };
}

/**
 * Parses `a.b.0.c` and `items[_key=abc].title` into segments. A `name[_key=<id>]` part yields the segment
 * for `name` followed by a `{ key: id }` segment. Throws `PathError` on any malformed or forbidden part.
 */
export function parsePath(path: string): Segment[] {
  if (path.length === 0) throw new PathError("Empty path");
  return path.split(".").flatMap((part): Segment[] => {
    if (!part.includes(KEY_MARKER)) return [plainSegment(part, path)];
    const match = KEYED_PART.exec(part);
    if (match === null) throw new PathError(`Malformed keyed segment ${part}`);
    const [, name = "", id = ""] = match;
    if (name.includes(KEY_MARKER)) throw new PathError(`Malformed keyed segment ${part}`);
    return [plainSegment(name, path), keySegment(id)];
  });
}

/**
 * The inverse of `parsePath`: `parsePath(formatPath(s))` deep-equals `s`, and `formatPath(parsePath(p)) === p`
 * for every canonical path (no leading zeros in indices). Throws `PathError` for segment lists the grammar
 * cannot express: a key segment first or right after another key segment, a name that is empty, all digits,
 * or contains `.` or `[_key=`, a forbidden name or `_key`, or a negative or fractional index.
 */
export function formatPath(segments: readonly Segment[]): string {
  if (segments.length === 0) throw new PathError("Empty path");
  let out = "";
  segments.forEach((seg, i) => {
    if (isKeySegment(seg)) {
      const prev = segments[i - 1];
      if (prev === undefined || isKeySegment(prev)) throw new PathError("A key segment must follow a name or index");
      checkSegment(seg);
      out += `${KEY_MARKER}${seg.key}]`;
      return;
    }
    if (
      typeof seg === "string" &&
      (seg.length === 0 || seg.includes(".") || seg.includes(KEY_MARKER) || /^\d+$/.test(seg))
    )
      throw new PathError(`Segment ${JSON.stringify(seg)} cannot be formatted`);
    checkSegment(seg);
    out += (i === 0 ? "" : ".") + String(seg);
  });
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkSegment(seg: Segment): void {
  if (isKeySegment(seg)) {
    if (typeof seg.key !== "string") throw new PathError("Invalid _key");
    keySegment(seg.key);
  } else if (typeof seg === "number") {
    if (!Number.isInteger(seg) || seg < 0) throw new PathError(`Invalid index ${seg}`);
  } else if (FORBIDDEN.has(seg)) {
    throw new PathError(`Forbidden segment ${seg}`);
  }
}

/** Index of the first element of `node` whose own `_key` is `key`; -1 when `node` is not an array or none match. */
function keyedIndex(node: unknown, key: string): number {
  if (!Array.isArray(node)) return -1;
  return node.findIndex((el) => isRecord(el) && Object.hasOwn(el, "_key") && el["_key"] === key);
}

/** Own-property child lookup; never follows the prototype chain. */
function childOf(node: unknown, seg: Segment): unknown {
  if (isKeySegment(seg)) {
    const i = keyedIndex(node, seg.key);
    return i === -1 ? undefined : (node as unknown[])[i];
  }
  if (typeof seg === "number") return Array.isArray(node) && Object.hasOwn(node, seg) ? node[seg] : undefined;
  return isRecord(node) && Object.hasOwn(node, seg) ? node[seg] : undefined;
}

function label(seg: Segment): string {
  return isKeySegment(seg) ? `[_key=${seg.key}]` : String(seg);
}

/** Throws `PathError` when `seg` is a key segment and `node` has no element with that `_key`. */
function requireKeyed(node: unknown, seg: Segment): void {
  if (isKeySegment(seg) && keyedIndex(node, seg.key) === -1) throw new PathError(`No item with _key=${seg.key}`);
}

/** The value at `path` in `root`, or `undefined` when any step is missing, malformed or forbidden. Never throws. */
export function getAt(root: unknown, path: Segment[]): unknown {
  let node: unknown = root;
  for (const seg of path) {
    try {
      checkSegment(seg);
    } catch {
      return undefined;
    }
    node = childOf(node, seg);
  }
  return node;
}

/** Walks to the parent of the last segment in a clone; returns [clone, parent, last]. */
function parentOf<T>(root: T, path: Segment[]): [T, unknown, Segment] {
  if (path.length === 0) throw new PathError("Empty path");
  path.forEach(checkSegment);
  const clone = structuredClone(root);
  let node: unknown = clone;
  for (const seg of path.slice(0, -1)) {
    requireKeyed(node, seg);
    const next = childOf(node, seg);
    if (next === undefined || next === null || typeof next !== "object")
      throw new PathError(`No container at ${label(seg)}`);
    node = next;
  }
  return [clone, node, path[path.length - 1] as Segment];
}

/**
 * A copy of `root` with `value` at `path`. Throws `PathError` for any path that doesn't fit `root`: an empty path or a
 * forbidden segment, a parent that doesn't exist or is the wrong kind (a key into a non-object, an index into a
 * non-array), an index out of range, or a `_key` segment that matches no item.
 */
export function setAt<T>(root: T, path: Segment[], value: unknown): T {
  const [clone, parent, last] = parentOf(root, path);
  if (isKeySegment(last)) {
    if (!Array.isArray(parent)) throw new PathError("Key into a non-array");
    requireKeyed(parent, last);
    parent[keyedIndex(parent, last.key)] = value;
  } else if (typeof last === "number") {
    if (!Array.isArray(parent)) throw new PathError("Index into a non-array");
    if (last >= parent.length) throw new PathError(`Index ${last} out of range`);
    parent[last] = value;
  } else {
    if (!isRecord(parent)) throw new PathError("Key into a non-object");
    parent[last] = value;
  }
  return clone;
}

/**
 * A copy of `root` with `op` applied to the array at `path`. Throws `PathError` for any path that doesn't fit `root`
 * (empty, a forbidden segment, a missing parent, a `_key` that matches no item), when the target is not an array, or
 * when an index is out of range.
 */
export function applyArrayOp<T>(root: T, path: Segment[], op: ArrayOp): T {
  const [clone, parent, last] = parentOf(root, path);
  requireKeyed(parent, last);
  const target = childOf(parent, last);
  if (!Array.isArray(target)) throw new PathError("Array operation on a non-array");
  const inRange = (i: number, max: number) => Number.isInteger(i) && i >= 0 && i <= max;
  switch (op.kind) {
    case "insert":
      if (!inRange(op.index, target.length)) throw new PathError(`Insert index ${op.index} out of range`);
      target.splice(op.index, 0, op.value);
      break;
    case "move": {
      if (!inRange(op.from, target.length - 1) || !inRange(op.to, target.length - 1))
        throw new PathError("Move out of range");
      const [item] = target.splice(op.from, 1);
      target.splice(op.to, 0, item);
      break;
    }
    case "remove":
      if (!inRange(op.index, target.length - 1)) throw new PathError(`Remove index ${op.index} out of range`);
      target.splice(op.index, 1);
      break;
  }
  return clone;
}

/** Whether two parsed paths address the same value or one lies inside the other. An index and a key at one depth count as the same step. Conservative: internal, not exported from the package. */
export function pathsOverlap(left: readonly Segment[], right: readonly Segment[]): boolean {
  const sameStep = (a: Segment, b: Segment): boolean => {
    const keyA = typeof a === "object" ? a.key : undefined;
    const keyB = typeof b === "object" ? b.key : undefined;
    if (keyA !== undefined && keyB !== undefined) return keyA === keyB;
    if (keyA !== undefined || keyB !== undefined) return typeof a === "number" || typeof b === "number";
    return a === b;
  };
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) if (!sameStep(left[i] as Segment, right[i] as Segment)) return false;
  return true;
}

/**
 * Resolves `path` against `root` without writing: every `_key` step becomes the index it has in `root`. Throws
 * `PathError` for exactly the paths `setAt` refuses, with `setAt`'s texts. Internal: `applyWrites` and `publishPaths`.
 */
export function resolveSegments(root: unknown, path: readonly Segment[]): PathSegment[] {
  if (path.length === 0) throw new PathError("Empty path");
  path.forEach(checkSegment);
  const resolved: PathSegment[] = [];
  let node: unknown = root;
  path.forEach((seg, i) => {
    if (i < path.length - 1) {
      requireKeyed(node, seg);
      const next = childOf(node, seg);
      if (next === undefined || next === null || typeof next !== "object")
        throw new PathError(`No container at ${label(seg)}`);
      resolved.push(isKeySegment(seg) ? keyedIndex(node, seg.key) : seg);
      node = next;
    } else if (isKeySegment(seg)) {
      if (!Array.isArray(node)) throw new PathError("Key into a non-array");
      requireKeyed(node, seg);
      resolved.push(keyedIndex(node, seg.key));
    } else if (typeof seg === "number") {
      if (!Array.isArray(node)) throw new PathError("Index into a non-array");
      if (seg >= node.length) throw new PathError(`Index ${seg} out of range`);
      resolved.push(seg);
    } else {
      if (!isRecord(node)) throw new PathError("Key into a non-object");
      resolved.push(seg);
    }
  });
  return resolved;
}

/** Writes `value` at a path `resolveSegments` returned for this very tree, in place. Internal. */
export function assignResolved(tree: unknown, path: readonly PathSegment[], value: unknown): void {
  let node = tree as Record<PathSegment, unknown>;
  for (const seg of path.slice(0, -1)) node = node[seg] as Record<PathSegment, unknown>;
  node[path[path.length - 1] as PathSegment] = value;
}

/*
 * `applyWrites` invariants (#87, policy A1 to A4 in docs/specs/2026-12-87-write-fields-policy.md):
 * - Pure: the input payload is never mutated. The payload is cloned once; every entry is written into that clone. Values
 *   are assigned as given (by reference), as `setAt` does. No zod, no I/O, no clock.
 * - Refuse before writing: an `entries` that is not a non-empty array, an entry that is not an object, a path that is
 *   not a string or does not parse, a `value` of `undefined` (present or missing), and two paths that repeat or contain
 *   one another (`pathsOverlap`) all throw `PathError` before anything is written.
 * - Resolve first: every path is resolved against the input payload as it was before the call (`_key` steps become
 *   indices, parents must exist and be the right kind, an index must be in range, the last step follows `setAt`).
 *   All entries resolve before any is written, so entry order cannot change the result, and an entry that rewrites a
 *   `_key` cannot redirect another entry's path.
 * - Disjoint: resolved positions of disjoint paths never contain one another, so the writes commute.
 * - Bounds: no upper limit on entries here (the wire caps at `MAX_WRITE_PATHS`); work is linear in entries times path
 *   length plus one structured clone. No retry, cache or timer.
 */

/**
 * A copy of `payload` with every entry's value written at its path, all or nothing. See the invariants above and
 * docs/paths.md. The result holds the values by reference. Throws `PathError`.
 */
export function applyWrites<T>(payload: T, entries: readonly WriteEntry[]): T {
  if (!Array.isArray(entries) || entries.length === 0) throw new PathError("applyWrites needs at least one entry");
  const parsed = entries.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      throw new PathError(`Entry ${index} is not an object`);
    const { path, value } = entry as { path?: unknown; value?: unknown };
    if (typeof path !== "string") throw new PathError(`Entry ${index} has no string path`);
    const segments = parsePath(path);
    if (value === undefined) throw new PathError(`${JSON.stringify(path)}: the value is undefined`);
    return { path, segments, value };
  });
  parsed.forEach((entry, index) =>
    parsed.slice(index + 1).forEach((other) => {
      if (pathsOverlap(entry.segments, other.segments))
        throw new PathError(
          `Paths must not repeat or contain one another: ${JSON.stringify(entry.path)} and ${JSON.stringify(other.path)}`,
        );
    }),
  );
  const resolved = parsed.map((entry) => {
    try {
      return resolveSegments(payload, entry.segments);
    } catch (error) {
      if (error instanceof PathError) throw new PathError(`${JSON.stringify(entry.path)}: ${error.message}`);
      throw error;
    }
  });
  const next = structuredClone(payload);
  resolved.forEach((at, index) => assignResolved(next, at, (parsed[index] as { value: unknown }).value));
  return next;
}
