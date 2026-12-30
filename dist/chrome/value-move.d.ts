/** Where a press puts the moved value: one shown item up or down, or next to a named shown item (a drop). */
export type ValuePlace = "up" | "down" | {
    after: string;
} | {
    before: string;
};
/** Why a move writes nothing. */
export type NothingReason = 
/** The path holds no array. */
"no-array"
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
export type ValueMove = {
    from: number;
    to: number;
} | {
    nothing: NothingReason;
};
/**
 * The move a press on `moved` makes in `stored`, the value at the list's path when the write goes out. `orderable` is
 * the values the pressed copy ordered, in page order, when it was pressed: Move up goes before the previous one, Move
 * down after the next one. A drop names its neighbour itself.
 */
export declare function resolveValueMove(stored: unknown, orderable: readonly string[], moved: string, place: ValuePlace): ValueMove;
//# sourceMappingURL=value-move.d.ts.map