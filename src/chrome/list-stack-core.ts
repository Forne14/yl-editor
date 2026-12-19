// The stacked list's rules (#83), pure: `(state, event) → { state, effects }`, and the placement of its frame and strip
// as numbers. No DOM, no timers, no `fetch`: the shell (list-stack.ts, mount.ts) reads the boxes, hands them in, and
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
// - What survives a rebuild (D1): the current item, never the view. The phone's tools stay open across a re-dress only
//   while a write pressed in them is held (`held`); every other re-dress (Discard, Restore, catch-up, swap, refresh)
//   closes them, and so does a layout flip (`flip`, compact to wide or back). Nothing about the chips' scroll is kept:
//   the shell scrolls the current chip in after each rebuild.
// - Claims and releases. `epoch` is claimed by Edit and by a Switch that changes the item, and never given back: it only grows, for the mount's
//   lifetime, so a write captured in one editing session can't match an epoch of the next (F4, review round 4). Done
//   resets every other field (`started` false, no current, tools closed, no hold) and keeps the epoch. The
//   phone's tools are open only for a current item on a list that can act (S4, S5): `openTools` is refused otherwise,
//   and a switch, a flip, a re-dress with no held write, an empty list and Done close them. `held` is claimed by
//   `toolsPress` only while the tools are open, and released by `toolsWritten` (the mount sends it in the press's
//   `finally`, whatever the write came to), by Edit and by Done. A press while held claims nothing more: one boolean.
// - Bounds. One state per list, shared by all its dressed copies (D2: the mount keys it by `docKey:path`, so a choice
//   in one copy is current in every copy and the epoch is per list). Every event is O(items); no effect repeats: `show`
//   only when current changed (Edit always says where it landed), `release` only on Done.
// - Placement is pure arithmetic over boxes the shell read: all in client coordinates, scale divided out by the shell
//   (`scaleOf`). The frame is the list ∩ every clip, each inset by `clipInset`: every clipping ancestor, and the list
//   itself when it clips its own content (`own`, its own radius: P13, review round 3); the visible area also
//   ∩ the window less its margins ∩ the side of the bar the window's centre is not on. A box with no area draws
//   nothing and is read again next paint (F7).
// - Which ancestors clip (`clippingChain`): those the list's containing-block chain passes through. A positioned box
//   escapes every clip below its containing block (an absolute one: the nearest positioned or containing ancestor; a
//   fixed one: the nearest containing ancestor, else the viewport), and each block it reaches passes its own position
//   on. Containing (`formsContainingBlock`): transform, filter, perspective, `contain: layout|paint|strict|content`,
//   `will-change` of one of those, and the like (review round 4 finding 3).
// - The strip pinned to the area lies inside it: a gap at each end, and the tag's clearance under it when docked at the
//   top (review round 4 finding 4). Not pinned, it sits at the list's own edge and goes away with the list.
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
  /** The phone's tools replace the chips in the strip (Q3, T1). */
  toolsOpen: boolean;
  /** A write pressed in the open tools is running: the re-dresses it causes keep the tools open (D1). */
  held: boolean;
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
  /** The strip turned compact or wide (D1): the phone's tools close. */
  | { type: "flip" }
  /** A tool was pressed and its write is starting; `toolsWritten` when it has settled, whatever it came to (D1). */
  | { type: "toolsPress" }
  | { type: "toolsWritten" }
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
  held: false,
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
  const next: StackState = { ids, current, epoch: state.epoch + 1, started: true, toolsOpen: false, held: false };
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
    case "toolsPress":
      // D1: only a press in the open tools holds them open through the write's re-dresses.
      if (!state.started || !state.toolsOpen) return { state, effects: [] };
      return { state: { ...state, held: true }, effects: [] };
    case "toolsWritten":
      if (!state.held) return { state, effects: [] };
      return { state: { ...state, held: false }, effects: [] };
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
  // D1: a re-dress keeps the phone's tools open only while a write pressed in them is held (Discard, Restore, catch-up,
  // swap and refresh close them). The write's own landing keeps whatever its re-dresses left.
  const toolsOpen = event.type === "dress" ? state.toolsOpen && state.held : state.toolsOpen;
  return result(state, { ...state, ids, current: settle(state, ids), toolsOpen });
}

// ---------- Placement ----------

export interface Clip {
  /** The clipping ancestor's padding box, in client coordinates. */
  box: Rect;
  /** The list pad as the browser resolved it. */
  pad: number;
  /** Its largest corner radius, in px. */
  radius: number;
}

/** How far inside a clip the frame is drawn: the pad, or 0.3 of the clip's radius when that is more (P13). */
export function clipInset(pad: number, radius: number): number {
  return Math.max(pad, 0.3 * radius);
}

/** A box's scale, from its rendered width over its layout width; a box with no width is unscaled (F7). */
export function scaleOf(rectWidth: number, offsetWidth: number): number {
  return rectWidth > 0 && offsetWidth > 0 ? rectWidth / offsetWidth : 1;
}

const empty = (box: Rect) => box.r - box.l <= 0 || box.b - box.t <= 0;
const meet = (a: Rect, b: Rect): Rect => ({
  l: Math.max(a.l, b.l),
  t: Math.max(a.t, b.t),
  r: Math.min(a.r, b.r),
  b: Math.min(a.b, b.b),
});

/**
 * Where the frame is drawn. `home`: the list inside every clipping ancestor (what the strip falls back to when the
 * list is mostly scrolled away). `area`: `home` inside the window, less `margin` (max(gap, safe area) per edge), and on
 * the side of the bar the window's centre is not on. Undefined when the list has no box inside its clips.
 */
export function frameArea(input: {
  list: Rect;
  /** Set when the list itself clips its content (`clipsContent`): it is a clip of its own box (P12, P13). */
  own?: { pad: number; radius: number };
  clips: readonly Clip[];
  viewport: Rect;
  margin: Rect;
  gap: number;
  bar: Rect | undefined;
}): { area: Rect; home: Rect } | undefined {
  let home = input.list;
  if (empty(home)) return undefined;
  const own: Clip[] = input.own ? [{ box: input.list, ...input.own }] : [];
  for (const clip of [...own, ...input.clips]) {
    const by = clipInset(clip.pad, clip.radius);
    home = meet(home, { l: clip.box.l + by, t: clip.box.t + by, r: clip.box.r - by, b: clip.box.b - by });
    if (empty(home)) return undefined;
  }
  const { viewport, margin, bar } = input;
  let area = meet(home, {
    l: viewport.l + margin.l,
    t: viewport.t + margin.t,
    r: viewport.r - margin.r,
    b: viewport.b - margin.b,
  });
  if (bar && !empty(bar)) {
    const centre = (viewport.t + viewport.b) / 2;
    if ((bar.t + bar.b) / 2 > centre) area = { ...area, b: Math.min(area.b, bar.t - input.gap) };
    else area = { ...area, t: Math.max(area.t, bar.b + input.gap) };
  }
  return { area: empty(area) ? home : area, home };
}

/** The styles that make an element the containing block of its fixed and absolutely positioned descendants. */
export interface ContainingStyle {
  transform: string;
  filter: string;
  perspective: string;
  contain: string;
  willChange: string;
  backdropFilter?: string;
  translate?: string;
  rotate?: string;
  scale?: string;
  containerType?: string;
}

/** Whether a style makes its element the containing block of fixed and absolute descendants (P12, finding 3). */
export function formsContainingBlock(style: ContainingStyle): boolean {
  const set = (value: string | undefined) => value !== undefined && value !== "" && value !== "none";
  if ([style.transform, style.filter, style.perspective, style.backdropFilter].some(set)) return true;
  if ([style.translate, style.rotate, style.scale].some(set)) return true;
  if (/\b(layout|paint|strict|content)\b/.test(style.contain)) return true;
  if (/\b(transform|perspective|filter|backdrop-filter|translate|rotate|scale)\b/.test(style.willChange)) return true;
  // A size or inline-size container has layout containment.
  return style.containerType !== undefined && /\b(size|inline-size)\b/.test(style.containerType);
}

/** One ancestor of the list, parent first, html excluded. */
export interface Ancestor {
  position: string;
  /** It cuts off at its own padding box (`clipsContent`). */
  clips: boolean;
  /** `formsContainingBlock`: it holds fixed and absolute descendants whatever its position. */
  containing: boolean;
}

/**
 * Which ancestors clip an element positioned `position` (P12, F7): the indices, parent first. A clip counts only once
 * the walk reaches the box's containing block: an absolute box escapes every ancestor below its nearest positioned or
 * `containing` one, a fixed box every one below its nearest `containing` one (none: the viewport, nothing counts). Each
 * ancestor the walk reaches passes its own position on, so a block that is itself absolute or fixed escapes in turn.
 */
export function clippingChain(position: string, ancestors: readonly Ancestor[]): number[] {
  const found: number[] = [];
  let escaping = position === "absolute" || position === "fixed" ? position : undefined;
  ancestors.forEach((ancestor, index) => {
    if (escaping === "fixed" && !ancestor.containing) return;
    if (escaping === "absolute" && ancestor.position === "static" && !ancestor.containing) return;
    if (ancestor.clips) found.push(index);
    escaping = ancestor.position === "absolute" || ancestor.position === "fixed" ? ancestor.position : undefined;
  });
  return found;
}

export type Dock = "bottom" | "top";

/**
 * Where the strip sits (R2, Q4, Q6): centred in the visible area, `gap` from its bottom edge (D3: its top edge, below
 * the tag's `topClear`). When the visible part is shorter than the strip it sits at the list's own edge inside its
 * clips, and goes away with the list. `maxWidth` is what the strip may take; a wider strip starts at the area's edge.
 */
export function placeStrip(input: {
  area: Rect;
  home: Rect;
  strip: { w: number; h: number };
  gap: number;
  dock: Dock;
  topClear: number;
}): { left: number; top: number; maxWidth: number; pinned: boolean } {
  const { area, home, strip, gap } = input;
  const maxWidth = Math.max(area.r - area.l - 2 * gap, 0);
  const width = Math.min(strip.w, maxWidth);
  const left = area.l + (area.r - area.l - width) / 2;
  // Docked at the top the strip starts below the tag: pinned only when the area holds that clearance too (finding 4).
  const clear = input.dock === "top" ? input.topClear : 0;
  const pinned = area.b - area.t >= strip.h + 2 * gap + clear;
  const frame = pinned ? area : home;
  const top = input.dock === "bottom" ? frame.b - gap - strip.h : frame.t + gap + input.topClear;
  return { left, top, maxWidth, pinned };
}

const overlaps = (a: Rect, b: Rect) =>
  Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;

/**
 * D3, decided once per list from every item's fields (not per item, so the strip never jumps between items): the top
 * when the strip at the bottom would cover a field and at the top it covers none. Covered at both ends keeps the
 * bottom (a documented limit). Placement only: it never changes what is dressed.
 */
export function chooseDock(bottom: Rect, top: Rect, fields: readonly Rect[]): Dock {
  const covers = (strip: Rect) => fields.some((field) => overlaps(strip, field));
  return covers(bottom) && !covers(top) ? "top" : "bottom";
}

/** The strip is compact (the phone's: chips, then tools in their place) on touch or when its full row doesn't fit. */
export function isCompact(areaWidth: number, wideWidth: number, touch: boolean): boolean {
  return touch || areaWidth < wideWidth;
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
