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

export function valueBands(listBox: { height: number }, itemBoxes: readonly ItemBoxes[], pad: number): ValueGeometry {
  throw new Error(`not implemented: ${listBox.height} ${itemBoxes.length} ${pad}`);
}
