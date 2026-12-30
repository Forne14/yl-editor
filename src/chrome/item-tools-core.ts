// Which list item shows its toolbar (#105, an item's toolbar can be reached by pointer, and only one shows at a time):
// the rules, pure. The policy is docs/specs/2026-12-105-item-toolbar-policy.md (T1 to T12 and the lifecycle table). No
// DOM, timer or clock here: ids, points and boxes come in, effects go out, and item-tools.ts carries them out.
//
// Invariants of the area:
// - One (T1). `active` is one id or none, always a registered cell, and none while not editing. It is worked out in one
//   place (`activeOf`, T2) after every event, so no event can leave a stale one.
// - An id whose cell isn't registered doesn't exist (T2). A list releases its cells and registers them again in one
//   task when it is dressed again, so `hovered` and `dismissed` outlive a release until `settle`, which drops the ids
//   that didn't come back (the item was removed, or its element replaced). A refresh leaves its lists undressed for
//   longer: `awaited` is the cells it took, and `settle` spares those. Claim: `undress` sets it. Release: each id as its
//   cell registers again, the rest at `dressed`. A list dressed before that (Done then Edit, a swap) is out of it, so
//   every event treats it as at any time. While no cell is registered nothing special holds either: a pointer event finds
//   no item, and `dressed` resolves the last one. Bound: the cells registered when the refresh began.
// - Focus is never remembered (P4): each event comes with what holds it now (`Now`). Only `focusFirst`, whether focus
//   or a key came after the last pointer event that counted, is state. It is recorded wherever focus is, with no
//   registered item too (a list may be undressed while it loads): `activeOf` alone asks whether an item holds focus.
// - The hold (T4). Claim: only `pointer` starts one, for the hovered item, when that item has a toolbar, isn't dismissed
//   and still holds the previous point. Release: back in the item, a press, the pointer leaving the hull, the first
//   pointer event after a scroll, focus entering another item, a dressing, the held cell's release, a drag, a mouse
//   leaving the document, Escape, Done, or its timer. The item then hovered is the one the last pointer event found.
// - Bound: at most one timer, and it runs exactly while a hold does (`toolsStep` derives it from the hold's token). It is
//   started again only when the pointer got CLOSER (0.5 px) or more to the toolbar than ever in this hold, so a hold
//   can't be renewed without end. Each start has a token of its own: a callback with another token does nothing.
// - Without hover the hovered item is tracked but never active (T12), so hover starting to match only re-evaluates.
// - The presses (T11) are a state of their own (`pressStep`), as a click's answer changes nothing else here. Claim: a
//   main button's `press` (another button's click is an `auxclick` or a menu). Release: its click, its cancel, any key (a
//   press whose click never came can't judge a later one), a newer press of the same pointer, a primary press of the
//   same pointer type (no other contact of that type is down then), or Done. A click that is no pointer's (a key,
//   assistive technology, `click()`) always acts and releases nothing. Bound: one press per pointer id, and per pointer
//   type only those since its last primary press.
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
  /** Between a refresh's undressing and its dressing: the cells it took that haven't registered again. */
  awaited: ReadonlySet<ItemId> | undefined;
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
  awaited: undefined,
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

/** Inclusive. A box with no area (not rendered) holds nothing. */
const contains = (box: Rect, { x, y }: Point): boolean =>
  box.r > box.l && box.b > box.t && x >= box.l && x <= box.r && y >= box.t && y <= box.b;

const inCellOrTools = (boxes: ItemBoxes, point: Point): boolean =>
  contains(boxes.cell, point) || (boxes.tools !== undefined && contains(boxes.tools, point));

/** 0 inside the box. */
const distance = ({ x, y }: Point, box: Rect): number =>
  Math.hypot(Math.max(box.l - x, 0, x - box.r), Math.max(box.t - y, 0, y - box.b));

/** Which side of the line from `a` to `b` the point is on: the sign; 0 is on it. */
const side = (a: Point, b: Point, p: Point): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  // Flat: its points are on an edge of the triangle beside it.
  if (side(a, b, c) === 0) return false;
  const sides = [side(a, b, p), side(b, c, p), side(c, a, p)];
  return sides.every((value) => value >= 0) || sides.every((value) => value <= 0);
}

/**
 * Whether the point is in the convex hull of `from` and the toolbar's box grown by HULL_MARGIN: in the box, or in one of
 * the triangles from `from` to its edges.
 */
export function inHull(point: Point, from: Point, tools: Rect): boolean {
  const l = tools.l - HULL_MARGIN;
  const r = tools.r + HULL_MARGIN;
  const t = tools.t - HULL_MARGIN;
  const b = tools.b + HULL_MARGIN;
  if (contains({ l, r, t, b }, point)) return true;
  const corners: [Point, Point, Point, Point] = [
    { x: l, y: t },
    { x: r, y: t },
    { x: r, y: b },
    { x: l, y: b },
  ];
  return corners.some((corner, index) => inTriangle(point, from, corner, corners[(index + 1) % 4] as Point));
}

/** T3 (b): the item whose cell holds the point, the current one first where cells meet. */
export function cellAt(
  point: Point,
  cells: readonly { id: ItemId; cell: Rect }[],
  current: ItemId | undefined,
): ItemId | undefined {
  const holding = cells.filter(({ cell }) => contains(cell, point));
  return (holding.find(({ id }) => id === current) ?? holding[0])?.id;
}

/**
 * T5: whether a pointer event counts. A press always does, at the last coordinates too (a mouse presses where it last
 * moved, and T4 has that press end a hold); a move only with new ones. By touch only a press, and only with hover.
 */
function counts(state: ToolsState, { press, touch, point }: PointerInput, now: Now): boolean {
  if (press) return !touch || now.hoverable;
  return !touch && (state.last === undefined || state.last.x !== point.x || state.last.y !== point.y);
}

/** Whether a pointer event needs the item at its point: false for one that is ignored or only moves the last point. */
export function needsItem(state: ToolsState, input: PointerInput, now: Now): boolean {
  return state.editing && state.dragging === undefined && counts(state, input, now);
}

/** The items whose boxes a pointer event that found `found` is judged by. */
export function measures(state: ToolsState, found: ItemId | undefined): ItemId[] {
  const ids = new Set(state.dismissed);
  if (state.hovered !== undefined && state.hovered !== found) ids.add(state.hovered);
  return [...ids];
}

/** A pointer's press, until its click has come. */
export interface Press {
  pointer: number;
  /** The pointer type: `mouse`, `touch`, `pen`. */
  kind: string;
  /** The item whose toolbar it landed in, if any. */
  tools: ItemId | undefined;
}

/** The presses whose click hasn't come, the latest last. */
export type Presses = readonly Press[];

export type PressEvent =
  | (Press & { type: "press"; button: number; primary: boolean })
  /** `byPointer`: not a key's or `click()`'s. `pointer`: the id it carries, if any. */
  | { type: "click"; byPointer: boolean; pointer: number | undefined }
  | { type: "cancel"; pointer: number }
  | { type: "key" }
  | { type: "done" };

/**
 * The press a click came from: its own pointer's, or the last one where it carries no usable id (a plain MouseEvent, or
 * an event's default 0; 0 is also Firefox's mouse, whose press is then there under it).
 */
function pressBehind(presses: Presses, pointer: number | undefined): Press | undefined {
  const own = presses.find((press) => press.pointer === pointer);
  return own ?? (pointer !== undefined && pointer > 0 ? undefined : presses.at(-1));
}

/** T11: what each event does to the presses. `judge`: the press a click is judged by, for `clickActs`. */
export function pressStep(presses: Presses, event: PressEvent): { presses: Presses; judge: Press | undefined } {
  const without = (gone: (press: Press) => boolean) => presses.filter((press) => !gone(press));
  switch (event.type) {
    case "press": {
      const { pointer, kind, tools, button, primary } = event;
      if (button !== 0) return { presses, judge: undefined };
      const kept = without((press) => press.pointer === pointer || (primary && press.kind === kind));
      return { presses: [...kept, { pointer, kind, tools }], judge: undefined };
    }
    case "click": {
      const judge = event.byPointer ? pressBehind(presses, event.pointer) : undefined;
      return { presses: without((press) => press === judge), judge };
    }
    case "cancel":
      return { presses: without((press) => press.pointer === event.pointer), judge: undefined };
    case "key":
    case "done":
      return { presses: [], judge: undefined };
  }
}

/** T11: whether a click on a button in `item`'s toolbar acts, from the press it is judged by. */
export function clickActs(byPointer: boolean, press: Pick<Press, "tools"> | undefined, item: ItemId): boolean {
  return !byPointer || press === undefined || press.tools === item;
}

/** T2: the one active item. An id whose cell isn't registered doesn't exist. */
function activeOf(state: ToolsState, now: Now): ItemId | undefined {
  if (!state.editing) return undefined;
  const exists = (id: ItemId | undefined) => (id !== undefined && state.cells.has(id) ? id : undefined);
  const focused = exists(now.focused);
  // T12: only where the device hovers.
  const hovered = now.hoverable ? exists(state.hovered) : undefined;
  return (
    exists(state.dragging) ??
    (now.hoverable ? undefined : exists(state.open)) ??
    (state.focusFirst ? focused : undefined) ??
    (hovered !== undefined && !state.dismissed.includes(hovered) ? hovered : undefined) ??
    focused
  );
}

/** Ends a hold: the item then hovered is the one the last pointer event found. */
const endHold = (state: ToolsState): ToolsState =>
  state.hold ? { ...state, hovered: state.hold.found, hold: undefined } : state;

/** A pointer event that counts (T3's `found`, T4). */
function point(state: ToolsState, event: Extract<ToolsEvent, { type: "pointer" }>): ToolsState {
  const { found, boxes } = event;
  const at = event.point;
  const next: ToolsState = {
    ...state,
    last: at,
    focusFirst: false,
    // T7: until the pointer is outside both the cell and the toolbar's box.
    dismissed: state.dismissed.filter((id) => {
      const box = boxes.get(id);
      return box === undefined || inCellOrTools(box, at);
    }),
  };
  const over: ToolsState = { ...next, hovered: found, hold: undefined };
  const { hovered, hold, last } = state;
  if (event.press || hovered === undefined || hovered === found || state.dismissed.includes(hovered)) return over;
  const box = boxes.get(hovered);
  if (!box?.tools || !contains(box.tools, { x: box.tools.l, y: box.tools.t })) return over;
  const near = distance(at, box.tools);
  if (hold) {
    if (hold.scrolled || !inHull(at, hold.from, box.tools)) return over;
    if (near > hold.near - CLOSER) return { ...next, hold: { ...hold, found } };
    const token = state.token + 1;
    return { ...next, token, hold: { ...hold, found, near, token } };
  }
  // P1: a scroll or a Move took the item from under the pointer, so the pointer isn't on its way out of it.
  if (!last || !(contains(box.item, last) || inCellOrTools(box, last)) || !inHull(at, last, box.tools)) return over;
  const token = state.token + 1;
  return { ...next, token, hold: { from: last, found, near, token, scrolled: false } };
}

/** What an event does to the state, before `active` is worked out again. */
function reduce(state: ToolsState, event: ToolsEvent, now: Now, effects: ToolsEffect[]): ToolsState {
  // What the mount and the lists report counts whether or not the editor is editing; anything else only while editing.
  switch (event.type) {
    case "edit":
      return { ...state, editing: true };
    case "done":
      return { ...initialTools, cells: state.cells, awaited: state.awaited, token: state.token };
    case "undress":
      return { ...endHold(state), awaited: new Set([...(state.awaited ?? []), ...state.cells]) };
    case "dressed":
      return {
        ...state,
        awaited: undefined,
        hovered: state.editing ? event.found : undefined,
        hold: undefined,
        dismissed: state.dismissed.filter((id) => state.cells.has(id)),
      };
    case "register": {
      const { awaited } = state;
      const next = {
        ...endHold(state),
        cells: new Set([...state.cells, ...event.ids]),
        awaited: awaited && new Set([...awaited].filter((id) => !event.ids.includes(id))),
      };
      // Back from a refresh: active before its list's first paint when the last target is in it (P6).
      const back = event.inside !== undefined && event.ids.includes(event.inside) && awaited?.has(event.inside);
      return state.editing && back ? { ...next, hovered: event.inside } : next;
    }
    case "release": {
      const gone = new Set(event.ids);
      const has = (id: ItemId | undefined) => id !== undefined && gone.has(id);
      return {
        ...(has(state.hovered) ? endHold(state) : state),
        cells: new Set([...state.cells].filter((id) => !gone.has(id))),
        open: has(state.open) ? undefined : state.open,
        dragging: has(state.dragging) ? undefined : state.dragging,
      };
    }
    case "settle": {
      const stays = (id: ItemId) => state.cells.has(id) || state.awaited?.has(id) === true;
      const kept = (id: ItemId | undefined) => (id !== undefined && stays(id) ? id : undefined);
      return {
        ...state,
        hovered: kept(state.hovered),
        hold: state.hold && { ...state.hold, found: kept(state.hold.found) },
        dismissed: state.dismissed.filter(stays),
      };
    }
  }
  if (!state.editing) return state;
  switch (event.type) {
    case "pointer":
      if (state.dragging !== undefined) return { ...state, last: event.point };
      if (!counts(state, event, now)) return event.press && !event.inTools ? endHold(state) : state;
      return point(state, event);
    case "leave":
      if (state.dragging !== undefined) return state;
      return { ...state, hovered: undefined, hold: undefined, dismissed: [] };
    case "scroll":
      return state.hold ? { ...state, hold: { ...state.hold, scrolled: true } } : state;
    case "focus": {
      if (!event.entered) return state;
      const stays = now.focused === undefined || now.focused === state.hovered;
      return { ...(stays ? state : endHold(state)), focusFirst: true };
    }
    case "key": {
      // Dismissing needs the hovered item active and focus outside it, so not through focus, a drag or an open chip.
      const uses = event.taken || state.dragging !== undefined || (!now.hoverable && state.open !== undefined);
      const { hovered } = state;
      if (
        event.escape &&
        !uses &&
        hovered !== undefined &&
        now.focused !== hovered &&
        activeOf(state, now) === hovered
      ) {
        const next = endHold(state);
        return next.hovered === undefined ? next : { ...next, dismissed: [...next.dismissed, next.hovered] };
      }
      return { ...state, focusFirst: true };
    }
    case "expire":
      return state.hold?.token === event.token ? endHold(state) : state;
    case "dragStart":
      if (!state.cells.has(event.id)) return state;
      return {
        ...state,
        dragging: event.id,
        hovered: event.id,
        hold: undefined,
        dismissed: state.dismissed.filter((id) => id !== event.id),
      };
    case "dragEnd":
      if (state.dragging === undefined) return state;
      return {
        ...state,
        dragging: undefined,
        hovered: event.touch && !now.hoverable ? undefined : state.dragging,
      };
    case "open":
      if (!state.cells.has(event.id)) return state;
      if (state.open !== undefined && state.open !== event.id) effects.push({ type: "closeOpen", id: state.open });
      return { ...state, open: event.id };
    case "close":
      return state.open === event.id ? { ...state, open: undefined } : state;
    case "hover":
      if (now.hoverable && event.chip !== undefined && state.cells.has(event.chip))
        effects.push({ type: "focusStop", id: event.chip });
      return state;
  }
}

export function toolsStep(
  before: ToolsState,
  event: ToolsEvent,
  now: Now,
): { state: ToolsState; effects: ToolsEffect[] } {
  const effects: ToolsEffect[] = [];
  const reduced = reduce(before, event, now, effects);
  const active = activeOf(reduced, now);
  const state = active === reduced.active ? reduced : { ...reduced, active };
  if (active !== before.active) effects.unshift({ type: "active", id: active });
  if (state.hold?.token !== before.hold?.token) {
    effects.push(state.hold ? { type: "startTimer", token: state.hold.token, ms: HOLD_MS } : { type: "clearTimer" });
  }
  return { state, effects };
}
