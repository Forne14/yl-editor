// Value-list geometry, option B (#68, ruled after review round 3), table-driven: each orderable item's band is its own
// border box plus the pad, its toolbar centred on the band's top edge at the item's own left, and the outline is the
// list's padding box plus the pad. Then a property over random boxes: a band depends on its own item's boxes only. Pure:
// no DOM. The shell's writing of these values is value-lists.test.ts's; the real browser's boxes are e2e's.
import { describe, expect, test } from "vitest";
import type { Box } from "./lists.ts";
import { valueBands, type ItemBoxes, type ValueBand } from "./value-bands.ts";

const box = (l: number, t: number, width: number, height: number): Box => ({ l, t, r: l + width, b: t + height });
/** An item whose border is `border` px on every side. */
const item = (l: number, t: number, width: number, height: number, border = 0): ItemBoxes => ({
  border: box(l, t, width, height),
  padding: box(l + border, t + border, width - 2 * border, height - 2 * border),
});

interface Row {
  name: string;
  list: { height: number };
  items: readonly ItemBoxes[];
  pad: number;
  frame: { top: number; height: number };
  bands: readonly ValueBand[];
}

const rows: Row[] = [
  {
    name: "an empty list: the outline is the list's padding box plus the pad, and there are no bands",
    list: { height: 300 },
    items: [],
    pad: 12,
    frame: { top: -12, height: 324 },
    bands: [],
  },
  {
    name: "an item with no border: its band is its box plus the pad; the toolbar sits on the band's top at its left",
    list: { height: 220 },
    items: [item(320, 0, 300, 100)],
    pad: 12,
    frame: { top: -12, height: 244 },
    bands: [{ top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 }],
  },
  {
    name: "an item border moves the padding box in: the band still follows the border box",
    list: { height: 220 },
    items: [item(320, 0, 300, 100, 1)],
    pad: 12,
    frame: { top: -12, height: 244 },
    bands: [{ top: -13, bottom: -13, left: -13, width: 324, toolsAbove: 13, toolsLeft: -1 }],
  },
  {
    name: "a first-row card at a row gap wider than twice the pad: the band ends on the outline, not halfway to row 2",
    list: { height: 260 },
    items: [item(320, 0, 300, 100), item(0, 160, 300, 100)],
    pad: 12,
    frame: { top: -12, height: 284 },
    bands: [
      { top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 },
      { top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 },
    ],
  },
  {
    name: "one card per row (a column of one): the toolbar stays at the card's left, never at the list's right edge",
    list: { height: 100 },
    items: [item(320, 0, 300, 100)],
    pad: 12,
    frame: { top: -12, height: 124 },
    bands: [{ top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 }],
  },
  {
    name: "a gap under twice the pad: neighbouring bands overlap, unguarded (known limit)",
    list: { height: 100 },
    items: [item(0, 0, 300, 100), item(310, 0, 300, 100)],
    pad: 12,
    frame: { top: -12, height: 124 },
    bands: [
      { top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 },
      { top: -12, bottom: -12, left: -12, width: 324, toolsAbove: 12, toolsLeft: 0 },
    ],
  },
  {
    name: "a pad of 0: the band is the border box",
    list: { height: 100 },
    items: [item(0, 0, 300, 100, 2)],
    pad: 0,
    frame: { top: 0, height: 100 },
    bands: [{ top: -2, bottom: -2, left: -2, width: 300, toolsAbove: 2, toolsLeft: -2 }],
  },
];

describe("valueBands: option B", () => {
  test.each(rows)("$name", ({ list, items, pad, frame, bands }) => {
    expect(valueBands(list, items, pad)).toEqual({ frame, bands });
  });
});

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe("invariants over random boxes", () => {
  test("each band, put back in the viewport, is its own item's border box plus the pad, whatever the other items", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const count = 1 + Math.floor(next() * 6);
      const items = Array.from({ length: count }, () =>
        item(
          Math.round(next() * 900),
          Math.round(next() * 600),
          20 + Math.round(next() * 300),
          20 + Math.round(next() * 200),
          Math.round(next() * 3),
        ),
      );
      const pad = Math.round(next() * 24);
      const { bands } = valueBands({ height: 800 }, items, pad);
      items.forEach((own, index) => {
        const band = bands[index] as ValueBand;
        const top = own.padding.t + band.top;
        const left = own.padding.l + band.left;
        expect({ top, left, right: left + band.width, bottom: own.padding.b - band.bottom }).toEqual({
          top: own.border.t - pad,
          left: own.border.l - pad,
          right: own.border.r + pad,
          bottom: own.border.b + pad,
        });
        // The toolbar is centred on the band's top edge and starts at the item's own left.
        expect(own.padding.t - band.toolsAbove).toBe(top);
        expect(own.padding.l + band.toolsLeft).toBe(own.border.l);
        // Alone, the item gets the same band: nothing else decides it.
        expect(valueBands({ height: 800 }, [own], pad).bands[0]).toEqual(band);
      });
    }
  });
});
