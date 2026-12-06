// Value lists (#68, docs/specs/artefacts/2026-12-value-lists-contract.md, D3): the rule for one move in a list keyed
// by value (`edit.list(path, { keyBy: "value" })`), an array of unique strings such as document slugs. Pure: no DOM,
// no timers, no fetch.
//
// Invariants:
// - Who resolves the index, and when: the page names only the moved value and its new neighbour among the items the
//   chrome orders (`orderable`: on the page, stored, not `inert`), by value, at the press. `resolveValueMove` turns that
//   into one `{ from, to }` on the stored array as it is when the write goes out (after every write queued before it
//   on the document's chain), never earlier and never from a page index.
// - What is never touched: every stored value other than the moved one keeps its place relative to every other. Values
//   the page doesn't show (a pinned lead, a deleted document, a filtered card, another copy's items) are never named,
//   so they never move. At most one `move` per press; never a `set`, an insert or a remove.
// - Nothing rather than a guess: no array at the path, an entry that isn't a string, the moved value or its neighbour
//   gone from the stored array, or a move that would leave the array as it is resolves to `{ nothing: reason }`, and
//   nothing is written. Duplicates resolve to the first match, as a `_key` does.
// - Ownership (the shell, mount.ts): the write goes through the list write chain (`listWrite`: the document's
//   `session.run`, with `expectedVersion`), under the document's lock (`withLock`). While that lock is held every
//   press inside the list's outermost list is refused with `listBusy`, until every copy shows the outcome (arranged,
//   or swapped by the catch-up after a move that resolved to nothing). This core holds no state.

/** Where a press puts the moved value: one shown item up or down, or next to a named shown item (a drop). */
export type ValuePlace = "up" | "down" | { after: string } | { before: string };

/** Why a move writes nothing. */
export type NothingReason =
  /** The path holds no array. */
  | "no-array"
  /** A stored entry isn't a string. */
  | "not-strings"
  /** The moved value is first (up) or last (down) among the orderable items: no neighbour to move past. */
  | "no-neighbour"
  /** The moved value is no longer stored. */
  | "moved-gone"
  /** The neighbour the press named is no longer stored. */
  | "neighbour-gone"
  /** The stored array already has the value there: the page showed an older order. */
  | "in-place";

/** One `move` (indices as `ArrayOp` takes them: `to` counted once the item is out), or why there is none. */
export type ValueMove = { from: number; to: number } | { nothing: NothingReason };

/**
 * The move a press on `moved` makes in `stored`, the value at the list's path when the write goes out. `orderable` is
 * the values the pressed copy ordered, in page order, when it was pressed: Move up goes before the previous one, Move
 * down after the next one. A drop names its neighbour itself.
 */
export function resolveValueMove(
  stored: unknown,
  orderable: readonly string[],
  moved: string,
  place: ValuePlace,
): ValueMove {
  if (!Array.isArray(stored)) return { nothing: "no-array" };
  if (!stored.every((entry) => typeof entry === "string")) return { nothing: "not-strings" };
  let neighbour: string | undefined;
  let after: boolean;
  if (place === "up" || place === "down") {
    const at = orderable.indexOf(moved);
    neighbour = at < 0 ? undefined : orderable[place === "up" ? at - 1 : at + 1];
    after = place === "down";
  } else if ("after" in place) {
    neighbour = place.after;
    after = true;
  } else {
    neighbour = place.before;
    after = false;
  }
  if (neighbour === undefined || neighbour === moved) return { nothing: "no-neighbour" };
  const from = stored.indexOf(moved);
  if (from < 0) return { nothing: "moved-gone" };
  // `move` takes the index the value ends at, counted once it is out of the array.
  const at = stored.filter((_, index) => index !== from).indexOf(neighbour);
  if (at < 0) return { nothing: "neighbour-gone" };
  const to = after ? at + 1 : at;
  return to === from ? { nothing: "in-place" } : { from, to };
}
