export interface Rect {
    l: number;
    t: number;
    r: number;
    b: number;
}
export interface StackState {
    /** The item ids as the last event gave them, page order: what "the nearest index" is counted in. */
    ids: readonly string[];
    current: string | undefined;
    /** Counts the editor's choices (Edit, a Switch to another item); a write that began before the last one never takes the item. */
    epoch: number;
    started: boolean;
    /** The phone's tools replace the chips in the bar's row (Q3, T1). */
    toolsOpen: boolean;
}
export type StackEvent = {
    type: "edit";
    ids: readonly string[];
    focused?: string;
} | {
    type: "dress";
    ids: readonly string[];
} | {
    type: "switch";
    id: string;
} | {
    type: "landed";
    kind: "add" | "duplicate" | "undo";
    ids: readonly string[];
    id: string;
    /** The epoch when the editor pressed. */
    epoch: number;
    focusFree: boolean;
} | {
    type: "removed";
    ids: readonly string[];
    id: string;
} | {
    type: "moved";
    ids: readonly string[];
} | {
    type: "refused";
    ids: readonly string[];
}
/** `canAct`: the list's items can be acted on (keyed, `actions`); without it there are no tools to open (S4). */
 | {
    type: "openTools";
    canAct: boolean;
} | {
    type: "closeTools";
}
/** The row turned compact or wide (D1): the phone's tools close. */
 | {
    type: "flip";
} | {
    type: "done";
};
export type StackEffect = {
    type: "show";
    id: string | undefined;
} | {
    type: "announce";
    id: string;
} | {
    type: "close-widget";
} | {
    type: "release";
};
export declare const initialStack: StackState;
export declare function stackStep(state: StackState, event: StackEvent): {
    state: StackState;
    effects: StackEffect[];
};
/**
 * B10, P13: 0.3 of the list's largest corner radius as CSS draws it, from its four computed `border-*-radius` values in
 * the order top-left, top-right, bottom-right, bottom-left, as the engine gives them (`60px`, `20px 40px`, `10%`), and
 * its border box (`width`, `height`, in its own px). A corner's first value is its horizontal radius, of the width, its
 * second (else the first again) its vertical one, of the height. Where two radii on one side add up to more than that
 * side, CSS scales every radius by f = min(1, side / sum) over the four sides (CSS Backgrounds 3, corner overlap); the
 * largest drawn radius, horizontal or vertical, is what counts. A box with no size draws none. CSS takes the max of
 * this and the pad (chrome.css, stacked lists), so the pad token is never parsed.
 */
export declare function roundInset(corners: readonly string[], width: number, height: number): number;
/**
 * Which physical edges of the chips' row have chips scrolled out past them (Q7's fade), more than `threshold` px. The
 * shell hands the scroller's numbers as read; `scrollLeft` runs 0..max in LTR and 0..-max in RTL, where 0 is the
 * start (the right edge) and the chips run out to the left.
 */
export declare function chipCues(input: {
    scrollLeft: number;
    scrollWidth: number;
    clientWidth: number;
    rtl: boolean;
    threshold: number;
}): {
    left: boolean;
    right: boolean;
};
/** How far the chips scroll to put the current chip `peek` in from the leading edge, the previous one showing (Q7). */
export declare function scrollDelta(chip: Rect, scroller: Rect, peek: number, rtl: boolean): number;
//# sourceMappingURL=list-stack-core.d.ts.map