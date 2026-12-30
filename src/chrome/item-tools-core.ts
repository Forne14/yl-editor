// Which list item shows its toolbar (#105, an item's toolbar can be reached by pointer, and only one shows at a time):
// the rules, pure. The policy is docs/specs/2026-12-105-item-toolbar-policy.md (T1 to T10 and the lifecycle table). No
// DOM, timer or clock here: ids, points and boxes come in, effects go out, and item-tools.ts carries them out.
//
// Invariants of the area:
// - One (T1). `active` is one id or none, always a registered cell, and none while not editing. It is worked out in one
//   place (`activeOf`, T2) after every event, so no event can leave a stale one.
// - An id whose cell isn't registered doesn't exist (T2). A list releases its cells and registers them again in one
//   task when it is dressed again, so `hovered` and `dismissed` outlive a release until `settle`, which drops the ids
//   that didn't come back (the item was removed, or its element replaced). A refresh leaves its lists undressed for
//   longer: `refreshing` holds `settle` off until `dressed`.
// - Focus is never remembered (P4): each event comes with what holds it now (`Now`). Only `focusFirst`, whether focus
//   or a key came after the last pointer event that counted, is state.
// - The hold (T4). Claim: only `pointer` starts one, for the hovered item, when that item has a toolbar, isn't dismissed
//   and still holds the previous point. Release: back in the item, a press, the pointer leaving the hull, the first
//   pointer event after a scroll, focus entering another item, a dressing, the held cell's release, a drag, a mouse
//   leaving the document, Escape, Done, or its timer. The item then hovered is the one the last pointer event found.
// - Bound: at most one timer, and it runs exactly while a hold does (`finish` derives it from the hold's token). It is
//   started again only when the pointer got CLOSER (0.5 px) or more to the toolbar than ever in this hold, so a hold
//   can't be renewed without end. Each start has a token of its own: a callback with another token does nothing.
// - The open item is held here so that opening one closes another list's, but counts only without hover (T9). It goes
//   with its cell: a list that is undressed takes `data-cms-open` off.

/** One per dressed element, for the element's life (the shell's `WeakMap`). */
export type ItemId = number;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  l: number;
  r: number;
  t: number;
  b: number;
}

/** An item's rendered boxes, read at the event: its element, its cell (the band) and its toolbar, when it has one. */
export interface ItemBoxes {
  item: Rect;
  cell: Rect;
  tools: Rect | undefined;
}

/** How long a toolbar waits for a pointer that stopped getting closer to it (T4). */
export const HOLD_MS = 300;
/** How far around the toolbar still counts as heading for it, px (T4). */
export const HULL_MARGIN = 16;
/** What counts as closer to the toolbar, px (T4). */
export const CLOSER = 0.5;

/** Read by the shell at each event, never remembered. */
export interface Now {
  /** The item holding `document.activeElement`, if any. */
  focused: ItemId | undefined;
  /** `(hover: hover)`. */
  hoverable: boolean;
}

export interface Hold {
  /** The last point inside the item: where the pointer left it. */
  from: Point;
  /** The item the last pointer event found: hovered once the hold ends. */
  found: ItemId | undefined;
  /** The closest the pointer has been to the toolbar in this hold, px. */
  near: number;
  /** Names the timer that ends this hold. */
  token: number;
  /** The page scrolled since: the next pointer event ends the hold. */
  scrolled: boolean;
}

export interface ToolsState {
  editing: boolean;
  /** Between a refresh's undressing and its dressing. */
  refreshing: boolean;
  cells: ReadonlySet<ItemId>;
  /** The hovered item; during a hold, the held one. */
  hovered: ItemId | undefined;
  hold: Hold | undefined;
  /** Hidden by Escape until the pointer is outside their cell and toolbar. */
  dismissed: readonly ItemId[];
  /** Focus or a key came after the last pointer event that counted. */
  focusFirst: boolean;
  dragging: ItemId | undefined;
  open: ItemId | undefined;
  /** The point of the last pointer event that counted, or of any during a drag. */
  last: Point | undefined;
  active: ItemId | undefined;
  /** The last timer token given out. */
  token: number;
}

export interface PointerInput {
  press: boolean;
  touch: boolean;
  point: Point;
}

export type ToolsEvent =
  | { type: "edit" }
  | { type: "done" }
  /** A refresh is about to undress every list. */
  | { type: "undress" }
  /** The refresh has dressed them. `found`: the item at the last pointer event's target and point, now. */
  | { type: "dressed"; found: ItemId | undefined }
  /** A list was dressed. `inside`: the item the last pointer event's target is in, now. */
  | { type: "register"; ids: readonly ItemId[]; inside: ItemId | undefined }
  | { type: "release"; ids: readonly ItemId[] }
  /** The task that released cells is over: what was to come back has. */
  | { type: "settle" }
  /**
   * `found`: the item at the point (T3), needed only when `needsItem` says so. `boxes`: of the items `measures` names.
   * `inTools`: the target is inside the hovered item's toolbar.
   */
  | (PointerInput & {
      type: "pointer";
      found: ItemId | undefined;
      boxes: ReadonlyMap<ItemId, ItemBoxes>;
      inTools: boolean;
    })
  /** A mouse left the document. */
  | { type: "leave" }
  | { type: "scroll" }
  /** Focus may have changed. `entered`: a `focusin` came, not only a `focusout` or a dressing. */
  | { type: "focus"; entered: boolean }
  /** `taken`: something else uses Escape at this moment (T7). */
  | { type: "key"; escape: boolean; taken: boolean }
  | { type: "expire"; token: number }
  | { type: "dragStart"; id: ItemId }
  | { type: "dragEnd"; touch: boolean }
  | { type: "open"; id: ItemId }
  | { type: "close"; id: ItemId }
  /** `(hover: hover)` changed. `chip`: the item whose chip holds focus. */
  | { type: "hover"; chip: ItemId | undefined };

export type ToolsEffect =
  /** The attribute goes on this item and off any other. */
  | { type: "active"; id: ItemId | undefined }
  /** Replaces the running timer, if any. */
  | { type: "startTimer"; token: number; ms: number }
  | { type: "clearTimer" }
  /** The list holding this item closes its open toolbar. */
  | { type: "closeOpen"; id: ItemId }
  /** Focus goes to this toolbar's Tab stop. */
  | { type: "focusStop"; id: ItemId };

export const initialTools: ToolsState = {
  editing: false,
  refreshing: false,
  cells: new Set(),
  hovered: undefined,
  hold: undefined,
  dismissed: [],
  focusFirst: false,
  dragging: undefined,
  open: undefined,
  last: undefined,
  active: undefined,
  token: 0,
};

/** Whether the point is in the convex hull of `from` and the toolbar's box grown by HULL_MARGIN. */
export function inHull(_point: Point, _from: Point, _tools: Rect): boolean {
  throw new Error("not implemented");
}

/** T3 (b): the item whose cell holds the point, the current one first where cells meet. */
export function cellAt(
  _point: Point,
  _cells: readonly { id: ItemId; cell: Rect }[],
  _current: ItemId | undefined,
): ItemId | undefined {
  throw new Error("not implemented");
}

/** Whether a pointer event needs the item at its point: false for one that is ignored or only moves the last point. */
export function needsItem(_state: ToolsState, _input: PointerInput, _now: Now): boolean {
  throw new Error("not implemented");
}

/** The items whose boxes a pointer event that found `found` is judged by. */
export function measures(_state: ToolsState, _found: ItemId | undefined): ItemId[] {
  throw new Error("not implemented");
}

export function toolsStep(
  _state: ToolsState,
  _event: ToolsEvent,
  _now: Now,
): { state: ToolsState; effects: ToolsEffect[] } {
  throw new Error("not implemented");
}
