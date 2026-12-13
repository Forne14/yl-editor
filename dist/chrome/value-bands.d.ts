import type { Box } from "./lists.ts";
/** One orderable item's rendered boxes, in one coordinate system (the viewport's). */
export interface ItemBoxes {
    /** Its border box (`getBoundingClientRect`). */
    border: Box;
    /** Its padding box, where its absolutely positioned band and toolbar are placed. */
    padding: Box;
}
/** One item's band and toolbar, in px, in the item's own padding box: what `--cms-band-*` and `--cms-tools-*` take. */
export interface ValueBand {
    top: number;
    bottom: number;
    left: number;
    width: number;
    /** From the item's padding-box top up to the band's top edge, which the toolbar is centred on. */
    toolsAbove: number;
    /** From the item's padding-box left to the toolbar's left: the band's left edge plus the pad. */
    toolsLeft: number;
}
export interface ValueGeometry {
    /** The outline, in the list's padding box: `--cms-frame-top` and `--cms-frame-height`. */
    frame: {
        top: number;
        height: number;
    };
    /** One per item, in the order given. */
    bands: ValueBand[];
}
/**
 * The rule. Each band is its own item's border box grown by the pad on every side, so it depends on nothing else: no
 * neighbour, no line, no axis, no card the chrome doesn't order. Its toolbar is centred on the band's top edge and starts
 * where the band does, plus the pad: at the item's own left. The outline is the list's padding box grown by the pad
 * above and below (its sides are the CSS's), so it holds every child of the list. A gap under twice the pad lets two
 * bands overlap: documented, not guarded.
 */
export declare function valueBands(listBox: {
    height: number;
}, itemBoxes: readonly ItemBoxes[], pad: number): ValueGeometry;
/** A rendered box: `getBoundingClientRect`'s, or the `client*` one. */
export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}
/** An element's border widths, in px. */
export interface Borders {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
/**
 * The box an element's absolutely positioned children are placed in: its padding box, in `rect`'s coordinates. A block
 * box's is its client box (`clientLeft`, `clientTop`, `clientWidth`, `clientHeight`) moved in from its border box
 * (`rect`). An inline box has a client box of 0 × 0 (CSSOM), which would place its band from a padding box with no
 * height: there, and only there, it is the border box less the computed borders, which `borders` reads. A box with no
 * size (`display: none`) stays empty. Shared by every painter through `paddingBox` in lists.ts.
 */
export declare function paddingBoxOf(rect: Rect, client: Rect, borders: () => Borders): Rect;
//# sourceMappingURL=value-bands.d.ts.map