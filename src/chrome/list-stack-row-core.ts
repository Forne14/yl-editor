// Which stacked list the editing bar's row shows, and when (#83, D7: B2, B3, B11, B12, B19, B20, B23), pure:
// `(state, event) → { state, effects }`. No DOM, no observers, no timers: the mount (mount.ts) reads the ratios from its
// one IntersectionObserver, the focus from the document, the compact layout from `matchMedia` of the bar's breakpoint,
// and hands them in; it carries out the one effect. Policy: docs/specs/2026-12-83-stacked-lists-policy.md, "D7".
//
// Invariants of the area:
// - Lists are named by their id (`docKey:path`) only: copies of one list count as one (D2), and the mount hands the
//   highest ratio of its copies (B19). `lists` is the dressed stacked lists in page order; a list that leaves it (Q9: a
//   never-published list emptied by Discard is undressed) takes its ratio, its nearness and its engagement with it.
// - On screen (B19): a list's visible height over min(its height, the viewport's height), against the full viewport
//   (the bar doesn't count): `onScreen`. A box with no height is 0.
// - Near (B3), with two thresholds so the row never flickers: a list becomes near at a ratio of `SHOW_AT` or more and
//   stops being near under `LEAVE_UNDER`; in between it keeps what it was. A list is eligible while near or holding
//   focus (focus inside it, in the row while the row shows it, or in the open widget of one of its fields: the mount
//   decides which list a focus belongs to, B20).
// - Chosen (B2, B20, B11), the list the row is about:
//   * held: the list chosen now, while a removal from it can be undone, stays chosen whatever else happens (B11);
//   * else the engaged list, the last one the editor focused or pressed inside, sticky: only a focus or a press in
//     another stacked list changes it. It is chosen only while eligible; when it isn't, nothing is (the row hides);
//   * else, nothing engaged, the eligible list with the highest ratio, the first in page order on a tie.
// - Shown: the chosen list, unless the phone layout (`compact`) has a text field focused (B12), and never while not
//   editing. At most one list is shown; one with a ratio under `LEAVE_UNDER` and no focus is shown only while held
//   (B11).
// - Effects: `show` exactly when the shown list changes, with the one it replaces (`was`), so the mount closes `was`'s
//   phone tools (B23: hiding the row closes them, and so does a switch to another list) and moves the frame's ring.
// - Claims and resets. Edit starts from nothing but the lists and the focus; Done gives everything back (B17): no
//   ratios, nothing near, engaged or held. Bounds: O(lists) per event; the state holds one entry per dressed list.

/** B3: a list's row appears once this much of it is on screen. */
export const SHOW_AT = 1 / 4;
/** B3: and leaves when less than this is, with focus outside it. */
export const LEAVE_UNDER = 1 / 10;

/** B19: how much of a list is on screen, its visible height over min(its height, the viewport's); 0 with no height. */
export function onScreen(visible: number, height: number, viewport: number): number {
  throw new Error("not implemented");
}

export interface RowState {
  editing: boolean;
  /** The dressed stacked lists, by id, in page order. */
  lists: readonly string[];
  /** Per list, the highest on-screen ratio of its copies, as last measured. */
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
  /** Lists with a removal that can still be undone (B11). */
  undoable: readonly string[];
  /** The list the row is about (B2), shown unless B12 hides it. */
  chosen: string | undefined;
  /** What the row shows; undefined: the row is hidden. */
  shown: string | undefined;
}

export type RowEvent =
  | { type: "edit"; lists: readonly string[]; focus: string | undefined; typing: boolean; compact: boolean }
  | { type: "lists"; lists: readonly string[] }
  | { type: "ratio"; id: string; ratio: number }
  /** Focus moved: `id` is the stacked list it belongs to, if any; `typing`, a text field holds it. */
  | { type: "focus"; id: string | undefined; typing: boolean }
  /** A press (pointerdown) inside a stacked list. */
  | { type: "press"; id: string }
  | { type: "undoable"; ids: readonly string[] }
  | { type: "compact"; on: boolean }
  | { type: "done" };

export type RowEffect = { type: "show"; id: string | undefined; was: string | undefined };

export const initialRow: RowState = {
  editing: false,
  lists: [],
  ratios: {},
  near: [],
  engaged: undefined,
  focus: undefined,
  typing: false,
  compact: false,
  undoable: [],
  chosen: undefined,
  shown: undefined,
};

export function rowStep(_state: RowState, _event: RowEvent): { state: RowState; effects: RowEffect[] } {
  throw new Error("not implemented");
}
