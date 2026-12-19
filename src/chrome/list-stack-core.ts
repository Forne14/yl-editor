// The stacked list's rules (#83), pure: `(state, event) → { state, effects }`, and the radius share of its frame's
// inset. No DOM, no timers, no `fetch`: the shell (list-stack.ts, mount.ts) reads the boxes, hands them in, and
// carries the effects out. Policy: docs/specs/2026-12-83-stacked-lists-policy.md.
//
// Invariants of the area:
// - What decides current. Only the editor's choices (Edit, a chip, Go to field) and a handful of landings do:
//   * Edit: the item holding a focused field, else the first (Q2). It moves `epoch` on, like a chip does.
//   * Switch: the chosen item, if the list holds it. It moves `epoch` on, closes an open widget (P18), closes the
//     phone's tools and announces (P28). A switch to the item already current only closes the phone's tools: it is no
//     choice, so `epoch` stays and a write pressed before it still lands (F4, review round 5 finding 3).
//   * Add, Duplicate and Undo landing: the new item, only when focus is free and `epoch` is the one the press saw (F4):
//     a write never takes the item from under the editor. No announcement (the action's own says where the item is).
//   * Remove of the current item: the next item, else the previous, else none. Always (F4).
//   * Everything else (a re-dress after Discard, Restore, catch-up, swap or refresh; Move; a drop; a refused write):
//     current stays on its key if the list still holds it, else the nearest index, clamped, else none (P22, P23). A
//     list that had none and now has items starts on its first.
//   * Current is keyed by `_key`, or the item path in an unkeyed list (F5): the shell hands ids, never positions.
// - What survives a re-dress (D1, B24): the current item, and the phone's tools as they were: the row that shows them
//   lives in the editing bar and no re-dress rebuilds it, so a dress never closes them (the tools-hold is gone). A
//   layout flip (`flip`, compact to wide or back) closes them; so does hiding the row (B23, the mount sends
//   `closeTools`).
// - Claims and releases. `epoch` is claimed by Edit and by a Switch that changes the item, and never given back: it only grows, for the mount's
//   lifetime, so a write captured in one editing session can't match an epoch of the next (F4, review round 4). Done
//   resets every other field (`started` false, no current, tools closed) and keeps the epoch. The phone's tools are
//   open only for a current item on a list that can act (S4, S5): `openTools` is refused otherwise, and a switch, a
//   flip, `closeTools`, an empty list and Done close them.
// - Bounds. One state per list, shared by all its dressed copies (D2: the mount keys it by `docKey:path`, so a choice
//   in one copy is current in every copy and the epoch is per list). Every event is O(items); no effect repeats: `show`
//   only when current changed (Edit always says where it landed), `release` only on Done.
// - The frame's placement (B10): the list's own box inset by max(pad, 0.3 × its own radius). CSS insets it in the list
//   and takes the max; the one number the chrome hands it is `roundInset`, from the list's computed corners.
//   The radius is the one CSS draws (review round 7 finding 2): horizontal radii of the border box's width, vertical
//   of its height (percentages too), every radius scaled by CSS's one overlap factor f = min(1, side / sum of the two
//   radii on it) over the four sides, then the largest drawn value, horizontal or vertical. So the inset is at most
//   0.3 × half the box's longer side, and a pill (`9999px`) never insets the frame out of its box.
// - The fade (`chipCues`, on the chips' row and the phone's open tools, D3): an edge shows its cue only while more than
//   the threshold of the row is scrolled out past it, counted from the row's start in either direction; a row that fits
//   shows none.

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

export type StackEvent =
  | { type: "edit"; ids: readonly string[]; focused?: string }
  | { type: "dress"; ids: readonly string[] }
  | { type: "switch"; id: string }
  | {
      type: "landed";
      kind: "add" | "duplicate" | "undo";
      ids: readonly string[];
      id: string;
      /** The epoch when the editor pressed. */
      epoch: number;
      focusFree: boolean;
    }
  | { type: "removed"; ids: readonly string[]; id: string }
  | { type: "moved"; ids: readonly string[] }
  | { type: "refused"; ids: readonly string[] }
  /** `canAct`: the list's items can be acted on (keyed, `actions`); without it there are no tools to open (S4). */
  | { type: "openTools"; canAct: boolean }
  | { type: "closeTools" }
  /** The row turned compact or wide (D1): the phone's tools close. */
  | { type: "flip" }
  | { type: "done" };

export type StackEffect =
  | { type: "show"; id: string | undefined }
  | { type: "announce"; id: string }
  | { type: "close-widget" }
  | { type: "release" };

export const initialStack: StackState = {
  ids: [],
  current: undefined,
  epoch: 0,
  started: false,
  toolsOpen: false,
};

/** Current after the list became `ids`: its key if still there, else the nearest index (clamped), else none. */
function settle(state: StackState, ids: readonly string[]): string | undefined {
  if (ids.length === 0) return undefined;
  if (state.current === undefined) return ids[0];
  if (ids.includes(state.current)) return state.current;
  const was = Math.max(state.ids.indexOf(state.current), 0);
  return ids[Math.min(was, ids.length - 1)];
}

function result(
  before: StackState,
  after: StackState,
  extra: StackEffect[] = [],
): { state: StackState; effects: StackEffect[] } {
  const state = { ...after, toolsOpen: after.toolsOpen && after.current !== undefined };
  const effects: StackEffect[] =
    before.current === state.current ? extra : [{ type: "show", id: state.current }, ...extra];
  return { state, effects };
}

function start(state: StackState, ids: readonly string[], focused: string | undefined) {
  const current = focused !== undefined && ids.includes(focused) ? focused : ids[0];
  const next: StackState = { ids, current, epoch: state.epoch + 1, started: true, toolsOpen: false };
  return { state: next, effects: [{ type: "show", id: current } satisfies StackEffect] };
}

export function stackStep(state: StackState, event: StackEvent): { state: StackState; effects: StackEffect[] } {
  switch (event.type) {
    case "edit":
      return start(state, event.ids, event.focused);
    case "done":
      // F4: everything but the epoch goes back, so the next Edit's epoch is past every one a write may hold.
      return { state: { ...initialStack, epoch: state.epoch }, effects: [{ type: "release" }] };
    case "openTools":
      // S4: tools need something to act on. Refused, nothing changes: the shell offers no more button either.
      if (!event.canAct || state.current === undefined) return { state, effects: [] };
      return result(state, { ...state, toolsOpen: true });
    case "closeTools":
      return result(state, { ...state, toolsOpen: false });
    case "flip":
      // D1: the phone's row and the wide row are different views; a flip between them closes the tools.
      return result(state, { ...state, toolsOpen: false });
    case "switch": {
      if (!state.started || !state.ids.includes(event.id)) return { state, effects: [] };
      // Showing the item already current is no choice (review round 5 finding 3): the epoch stays, so an Add,
      // Duplicate or Undo pressed before it still lands (F4). The phone's tools close, as on any chip.
      if (event.id === state.current) return { state: { ...state, toolsOpen: false }, effects: [] };
      const next = { ...state, current: event.id, epoch: state.epoch + 1, toolsOpen: false };
      return result(state, next, [{ type: "close-widget" }, { type: "announce", id: event.id }]);
    }
    default:
      break;
  }
  // Every other event carries the list as it is now.
  if (!state.started) {
    const begun = start({ ...state, epoch: state.epoch - 1 }, event.ids, undefined);
    return begun.state.current === undefined ? { state: begun.state, effects: [] } : begun;
  }
  const { ids } = event;
  if (event.type === "removed" && state.current === event.id) {
    const was = Math.max(state.ids.indexOf(event.id), 0);
    return result(state, { ...state, ids, current: ids[Math.min(was, ids.length - 1)] });
  }
  if (event.type === "landed") {
    const free = event.epoch === state.epoch && event.focusFree && ids.includes(event.id);
    return result(state, { ...state, ids, current: free ? event.id : settle(state, ids) });
  }
  // B24: a re-dress keeps the phone's tools as they were (only an empty list closes them, in `result`).
  return result(state, { ...state, ids, current: settle(state, ids) });
}

// ---------- Placement ----------

/** P13: the frame's inset is at least this share of the list's own largest corner radius. */
const ROUND_SHARE = 0.3;

/** One computed radius value (`60px`, `10%`) in px against `side`; no length, a negative one or no side counts as 0. */
function radiusPx(value: string, side: number): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return value.endsWith("%") ? (side > 0 ? (parsed / 100) * side : 0) : parsed;
}

/**
 * B10, P13: 0.3 of the list's largest corner radius as CSS draws it, from its four computed `border-*-radius` values in
 * the order top-left, top-right, bottom-right, bottom-left, as the engine gives them (`60px`, `20px 40px`, `10%`), and
 * its border box (`width`, `height`, in its own px). A corner's first value is its horizontal radius, of the width, its
 * second (else the first again) its vertical one, of the height. Where two radii on one side add up to more than that
 * side, CSS scales every radius by f = min(1, side / sum) over the four sides (CSS Backgrounds 3, corner overlap); the
 * largest drawn radius, horizontal or vertical, is what counts. A box with no size draws none. CSS takes the max of
 * this and the pad (chrome.css, stacked lists), so the pad token is never parsed.
 */
export function roundInset(corners: readonly string[], width: number, height: number): number {
  const radii = [0, 1, 2, 3].map((index) => {
    const [h = "", v = h] = (corners[index] ?? "").trim().split(/\s+/);
    return { h: radiusPx(h, width), v: radiusPx(v, height) };
  });
  const [tl, tr, br, bl] = radii as [
    (typeof radii)[number],
    (typeof radii)[number],
    (typeof radii)[number],
    (typeof radii)[number],
  ];
  let f = 1;
  for (const [side, sum] of [
    [width, tl.h + tr.h],
    [width, bl.h + br.h],
    [height, tl.v + bl.v],
    [height, tr.v + br.v],
  ] as const) {
    if (sum > 0) f = Math.min(f, Math.max(side, 0) / sum);
  }
  const largest = Math.max(...radii.map(({ h, v }) => Math.max(h, v)));
  return ROUND_SHARE * largest * f;
}

/**
 * Which physical edges of the chips' row have chips scrolled out past them (Q7's fade), more than `threshold` px. The
 * shell hands the scroller's numbers as read; `scrollLeft` runs 0..max in LTR and 0..-max in RTL, where 0 is the
 * start (the right edge) and the chips run out to the left.
 */
export function chipCues(input: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  rtl: boolean;
  threshold: number;
}): { left: boolean; right: boolean } {
  const max = Math.max(input.scrollWidth - input.clientWidth, 0);
  // How far the row is scrolled from its start, 0..max in either direction.
  const scrolled = Math.min(Math.max(input.rtl ? -input.scrollLeft : input.scrollLeft, 0), max);
  const pastStart = scrolled;
  const pastEnd = max - scrolled;
  const left = input.rtl ? pastEnd : pastStart;
  const right = input.rtl ? pastStart : pastEnd;
  return { left: left > input.threshold, right: right > input.threshold };
}

/** How far the chips scroll to put the current chip `peek` in from the leading edge, the previous one showing (Q7). */
export function scrollDelta(chip: Rect, scroller: Rect, peek: number, rtl: boolean): number {
  return rtl ? chip.r - (scroller.r - peek) : chip.l - (scroller.l + peek);
}
