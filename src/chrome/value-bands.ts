// Value-list geometry (#68, ruled after review round 3: option B, docs/specs/artefacts/2026-12-value-list-geometry.html).
// Pure: boxes in, custom-property values out; no DOM. The shell (`attachList` in lists.ts) measures the boxes from the
// page and writes the values.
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
  frame: { top: number; height: number };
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
export function valueBands(listBox: { height: number }, itemBoxes: readonly ItemBoxes[], pad: number): ValueGeometry {
  return {
    frame: { top: 0 - pad, height: listBox.height + 2 * pad },
    bands: itemBoxes.map(({ border, padding }) => {
      const top = border.t - pad;
      const left = border.l - pad;
      return {
        top: top - padding.t,
        bottom: padding.b - (border.b + pad),
        left: left - padding.l,
        width: border.r - border.l + 2 * pad,
        toolsAbove: padding.t - top,
        toolsLeft: left + pad - padding.l,
      };
    }),
  };
}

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

export function paddingBoxOf(rect: Rect, client: Rect, borders: () => Borders): Rect {
  void [rect, client, borders];
  throw new Error("not implemented");
}
