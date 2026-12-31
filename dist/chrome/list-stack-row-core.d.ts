/** B3: a list's row appears once this much of it is on screen. */
export declare const SHOW_AT: number;
/** B3: and leaves when less than this is, with focus outside it. */
export declare const LEAVE_UNDER: number;
/** B19: how much of a list is on screen, its visible height over min(its height, the viewport's); 0 with no height. */
export declare function onScreen(visible: number, height: number, viewport: number): number;
export interface RowState {
    editing: boolean;
    /** The dressed stacked lists, by id, in page order. */
    lists: readonly string[];
    /** Per list, its on-screen ratio, as last measured. */
    ratios: Readonly<Record<string, number>>;
    /** B3's hysteresis: the lists past `SHOW_AT` since they were last under `LEAVE_UNDER`. */
    near: readonly string[];
    /** B20: the list the editor last focused or pressed inside; sticky. */
    engaged: string | undefined;
    /** The list holding focus now, if any. */
    focus: string | undefined;
    /** A text field has focus (B12). */
    typing: boolean;
    /** The phone layout: `matchMedia` of the bar's breakpoint (B23). */
    compact: boolean;
    /** The list the row is about (B2), shown unless B12 hides it. */
    chosen: string | undefined;
    /** What the row shows; undefined: the row is hidden. */
    shown: string | undefined;
}
export type RowEvent = {
    type: "edit";
    lists: readonly string[];
    focus: string | undefined;
    typing: boolean;
    compact: boolean;
} | {
    type: "lists";
    lists: readonly string[];
} | {
    type: "ratio";
    id: string;
    ratio: number;
}
/** Focus moved: `id` is the stacked list it belongs to, if any; `typing`, a text field holds it. */
 | {
    type: "focus";
    id: string | undefined;
    typing: boolean;
}
/** A press (pointerdown) inside a stacked list. */
 | {
    type: "press";
    id: string;
} | {
    type: "compact";
    on: boolean;
} | {
    type: "done";
};
export type RowEffect = {
    type: "show";
    id: string | undefined;
    was: string | undefined;
};
export declare const initialRow: RowState;
export declare function rowStep(state: RowState, event: RowEvent): {
    state: RowState;
    effects: RowEffect[];
};
//# sourceMappingURL=list-stack-row-core.d.ts.map