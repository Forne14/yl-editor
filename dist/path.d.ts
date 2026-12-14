import { type ArrayOp, type PathSegment } from "./types.ts";
/** A stable-key segment: resolves to the array element whose own `_key` equals `key`. See docs/paths.md. */
export interface KeySegment {
    readonly key: string;
}
/** Any segment the path functions accept: a property name, an array index, or a stable key. */
export type Segment = PathSegment | KeySegment;
/** Whether `id` is a `_key` the paths accept: the id alphabet, and not a forbidden name. */
export declare function isKeyId(id: unknown): id is string;
/**
 * Parses `a.b.0.c` and `items[_key=abc].title` into segments. A `name[_key=<id>]` part yields the segment
 * for `name` followed by a `{ key: id }` segment. Throws `PathError` on any malformed or forbidden part.
 */
export declare function parsePath(path: string): Segment[];
/**
 * The inverse of `parsePath`: `parsePath(formatPath(s))` deep-equals `s`, and `formatPath(parsePath(p)) === p`
 * for every canonical path (no leading zeros in indices). Throws `PathError` for segment lists the grammar
 * cannot express: a key segment first or right after another key segment, a name that is empty, all digits,
 * or contains `.` or `[_key=`, a forbidden name or `_key`, or a negative or fractional index.
 */
export declare function formatPath(segments: readonly Segment[]): string;
/** The value at `path` in `root`, or `undefined` when any step is missing, malformed or forbidden. Never throws. */
export declare function getAt(root: unknown, path: Segment[]): unknown;
/**
 * A copy of `root` with `value` at `path`. Throws `PathError` for any path that doesn't fit `root`: an empty path or a
 * forbidden segment, a parent that doesn't exist or is the wrong kind (a key into a non-object, an index into a
 * non-array), an index out of range, or a `_key` segment that matches no item.
 */
export declare function setAt<T>(root: T, path: Segment[], value: unknown): T;
/**
 * A copy of `root` with `op` applied to the array at `path`. Throws `PathError` for any path that doesn't fit `root`
 * (empty, a forbidden segment, a missing parent, a `_key` that matches no item), when the target is not an array, or
 * when an index is out of range.
 */
export declare function applyArrayOp<T>(root: T, path: Segment[], op: ArrayOp): T;
//# sourceMappingURL=path.d.ts.map