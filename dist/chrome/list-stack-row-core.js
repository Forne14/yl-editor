// Which stacked list the editing bar's row shows, and when (#83, D7: B2, B3, B12, B19, B20, B23; D8, D9), pure:
// `(state, event) → { state, effects }`. No DOM, no observers, no timers: the mount (mount.ts) reads the ratios from its
// one IntersectionObserver, the focus from the document, the compact layout from `matchMedia` of the bar's breakpoint,
// and hands them in; it carries out the one effect. Policy: docs/specs/2026-12-83-stacked-lists-policy.md, "D7".
//
// Invariants of the area:
// - Lists are named by their id (`docKey:path`): the mount dresses one copy per id as a stack (D9), so an id is one
//   list. `lists` is the dressed stacked lists in page order; a list that leaves it (Q9: a never-published list emptied
//   by Discard is undressed) takes its ratio, its nearness and its engagement with it.
// - On screen (B19): a list's visible height over min(its height, the viewport's height), against the full viewport
//   (the bar doesn't count): `onScreen`. A box with no height is 0.
// - Near (B3), with two thresholds so the row never flickers: a list becomes near at a ratio of `SHOW_AT` or more and
//   stops being near under `LEAVE_UNDER`; in between it keeps what it was. A list is eligible while near or holding
//   focus (focus inside it, in the row while the row shows it, or in the open widget of one of its fields: the mount
//   decides which list a focus belongs to, B20).
// - Chosen (B2, B20), the list the row is about. Nothing holds it (D8: an undoable removal doesn't):
//   * the engaged list, the last one the editor focused or pressed inside, while it is eligible: sticky, only a
//     focus or a press in another stacked list changes `engaged`;
//   * else (nothing engaged, or the engaged list not eligible: scrolled under `LEAVE_UNDER` with focus outside it) the
//     eligible list with the highest ratio, the first in page order on a tie, else none (B20 as clarified). Falling
//     back doesn't engage: the engaged list passing B3 again takes the row back.
// - Shown: the chosen list, unless the phone layout (`compact`) has a text field focused (B12), and never while not
//   editing. At most one list is shown, and never one with a ratio under `LEAVE_UNDER` and no focus.
// - Effects: `show` exactly when the shown list changes, with the one it replaces (`was`), so the mount closes `was`'s
//   phone tools (B23: hiding the row closes them, and so does a switch to another list) and moves the frame's ring.
// - Claims and resets. Edit starts from nothing but the lists and the focus; Done gives everything back (B17): no
//   ratios, nothing near, engaged or held. Bounds: O(lists) per event; the state holds one entry per dressed list.
/** B3: a list's row appears once this much of it is on screen. */
export const SHOW_AT = 1 / 4;
/** B3: and leaves when less than this is, with focus outside it. */
export const LEAVE_UNDER = 1 / 10;
/** B19: how much of a list is on screen, its visible height over min(its height, the viewport's); 0 with no height. */
export function onScreen(visible, height, viewport) {
    const of = Math.min(height, viewport);
    if (!(of > 0) || !(visible > 0))
        return 0;
    return Math.min(visible / of, 1);
}
export const initialRow = {
    editing: false,
    lists: [],
    ratios: {},
    near: [],
    engaged: undefined,
    focus: undefined,
    typing: false,
    compact: false,
    chosen: undefined,
    shown: undefined,
};
const eligible = (state, id) => state.lists.includes(id) && (state.near.includes(id) || state.focus === id);
function choose(state) {
    if (!state.editing)
        return undefined;
    if (state.engaged !== undefined && eligible(state, state.engaged))
        return state.engaged;
    let best;
    for (const id of state.lists) {
        if (!eligible(state, id))
            continue;
        if (best === undefined || (state.ratios[id] ?? 0) > (state.ratios[best] ?? 0))
            best = id;
    }
    return best;
}
function settle(before, next) {
    const chosen = choose(next);
    const shown = chosen !== undefined && !(next.compact && next.typing) ? chosen : undefined;
    const state = { ...next, chosen, shown };
    const effects = before.shown === shown ? [] : [{ type: "show", id: shown, was: before.shown }];
    return { state, effects };
}
/** `engaged` and `focus` kept only for lists still dressed. */
const within = (lists, id) => id !== undefined && lists.includes(id) ? id : undefined;
export function rowStep(state, event) {
    switch (event.type) {
        case "edit": {
            const focus = within(event.lists, event.focus);
            return settle(state, {
                ...initialRow,
                editing: true,
                lists: event.lists,
                focus,
                engaged: focus,
                typing: event.typing,
                compact: event.compact,
            });
        }
        case "done":
            return settle(state, { ...initialRow, compact: state.compact });
        case "lists": {
            const ratios = {};
            for (const id of event.lists)
                if (state.ratios[id] !== undefined)
                    ratios[id] = state.ratios[id];
            return settle(state, {
                ...state,
                lists: event.lists,
                ratios,
                near: state.near.filter((id) => event.lists.includes(id)),
                engaged: within(event.lists, state.engaged),
                focus: within(event.lists, state.focus),
            });
        }
        case "ratio": {
            if (!state.lists.includes(event.id))
                return { state, effects: [] };
            const ratios = { ...state.ratios, [event.id]: event.ratio };
            const was = state.near.includes(event.id);
            const now = event.ratio >= SHOW_AT || (was && event.ratio >= LEAVE_UNDER);
            const near = now === was ? state.near : now ? [...state.near, event.id] : state.near.filter((id) => id !== event.id);
            return settle(state, { ...state, ratios, near });
        }
        case "focus": {
            const focus = within(state.lists, event.id);
            return settle(state, { ...state, focus, engaged: focus ?? state.engaged, typing: event.typing });
        }
        case "press": {
            if (!state.lists.includes(event.id))
                return { state, effects: [] };
            return settle(state, { ...state, engaged: event.id });
        }
        case "compact":
            return settle(state, { ...state, compact: event.on });
        default:
            return { state, effects: [] };
    }
}
//# sourceMappingURL=list-stack-row-core.js.map