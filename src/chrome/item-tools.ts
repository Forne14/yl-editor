// The shell of the item toolbars (#105): one per mount. It reads the browser (pointer, focus, keys, boxes), steps the
// core (item-tools-core.ts, where the rules are) and carries out its effects. The policy is
// docs/specs/2026-12-105-item-toolbar-policy.md.
//
// Invariants of the area:
// - One writer. Only this file writes `data-cms-active`, on at most one item, and only from the core's `active` effect;
//   chrome.css shows that item's toolbar, tint and stacking tier from the attribute alone. It comes off when the
//   item's list releases its cells, on Done and on `destroy()`. No other host markup is touched.
// - Ownership. The shell alone holds the state, the one timer, the attribute and its listeners. A list owns its cells:
//   `register` at attach, before its first paint (which reads layout, so a re-dress never fades the toolbar in again),
//   and the returned release at detach, after its drag has ended. `destroy()` runs after every list's detach; any later
//   call, and any callback still queued, does nothing.
// - Elements are held only while registered. An element keeps its id through a `WeakMap`, so a list dressed again on the
//   same elements names the same items; the last pointer event's target is a `WeakRef`.
// - Listeners: all in capture on the document, or on the window for keys (Escape is judged before any other handler),
//   so a host that stops an event doesn't blind the shell. It never prevents or stops an event. Added once, removed by
//   `destroy()`; while not editing they do nothing. The scroll listener is there only while a hold runs (`step`), which
//   is all a scroll can end.
// - Focus is read from `document.activeElement` at each step. `focusin`, a `focusout` to nowhere and a dressing queue
//   one read per microtask.
// - The presses (T11), by pointer id. Claim: a `pointerdown` of the main button while editing (another button's click is
//   an `auxclick` or a menu). Release: its click (forgotten in capture, before any handler, with the press kept for that
//   event in a `WeakMap`), its `pointercancel`, any key (a press whose click never came can't judge a later one), a
//   newer press of the same id, a primary press of the same pointer type (no other contact of that type is down then),
//   or Done. A click with `detail` 0 (a key, assistive technology, `click()`) is no pointer's: it always acts and
//   releases nothing. A press names its item by id, so it holds no element. Bound: one press per contact of each
//   pointer type since that type's last primary press.
// - What a refresh removed (P6). The last target can be a node the refresh took away (a toolbar button), or that is
//   collected since: `dressed` then asks the document what is at the last point. Bound: one hit test per refresh, and
//   none once a mouse has left the document (`lastTarget` is cleared) or with no cell registered.
// - Bounds. One timer. Per pointer event that counts: at most one pass over the cells of the lists that hold the target
//   or are inside it, only when the target is in no item; then the boxes of the hovered item when it would change, and
//   of the dismissed ones. No layout is read while no cell is registered, or for an event the core ignores.
import {
  cellAt,
  clickActs,
  initialTools,
  measures,
  needsItem,
  toolsStep,
  type ItemBoxes,
  type ItemId,
  type Now,
  type Point,
  type Press,
  type Rect,
  type ToolsEffect,
  type ToolsEvent,
} from "./item-tools-core.ts";

export interface ItemCell {
  element: HTMLElement;
  /** The item's band: its rendered box is the cell. */
  band: HTMLElement;
  /** Absent in a list with no actions: the item is tinted, and has nothing to head for. */
  tools: HTMLElement | undefined;
}

export interface ItemToolsList {
  element: HTMLElement;
  cells: readonly ItemCell[];
  /** Closes the list's open toolbar (`data-cms-open`, `aria-expanded`), if one is. */
  closeOpen(): void;
}

export interface ItemTools {
  /** A list is dressed: its cells. Returns their release, for the list's detach. */
  register(list: ItemToolsList): () => void;
  /** A drag has started: after the list's own guards, never from the shell's reading of a press. */
  dragStart(item: HTMLElement): void;
  dragEnd(pointerType: string): void;
  /** The item's chip opened its toolbar: any other list's open one closes. */
  opened(item: HTMLElement): void;
  closed(item: HTMLElement): void;
  /** Whether a click on a button of the item's toolbar acts: a pointer's only when its press began there (T11). */
  mayPress(click: MouseEvent, item: HTMLElement): boolean;
  edit(): void;
  /** Before the lists' detach. */
  done(): void;
  /** A refresh is about to undress every list. */
  undress(): void;
  /** The refresh has dressed them. */
  dressed(): void;
  /** After every list's detach. */
  destroy(): void;
}

export interface ItemToolsHost {
  /** Whether something else uses Escape now: an open field or widget, a sheet, a drag, or focus in the bar's row (T7). */
  escapeTaken(): boolean;
}

const ACTIVE = "data-cms-active";

const rectOf = (node: Element): Rect => {
  const { left, right, top, bottom } = node.getBoundingClientRect();
  return { l: left, r: right, t: top, b: bottom };
};

interface Registered extends ItemCell {
  id: ItemId;
  list: ItemToolsList;
}

export function createItemTools(host: ItemToolsHost): ItemTools {
  let state = initialTools;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What the last pointer event that moved `state.last` was on: a refresh resolves the hovered item from the two. */
  let lastTarget: WeakRef<Node> | undefined;

  /** Each pointer's press whose click hasn't come, the latest last. */
  const presses = new Map<number, Press & { type: string }>();
  /** The press each pointer's click came from, for the button's own handler to ask about. */
  const pressOf = new WeakMap<Event, Press>();

  const ids = new WeakMap<Element, ItemId>();
  let given = 0;
  const idFor = (node: Element): ItemId => {
    const known = ids.get(node);
    if (known !== undefined) return known;
    given += 1;
    ids.set(node, given);
    return given;
  };
  const lists = new Set<ItemToolsList>();
  const cells = new Map<ItemId, Registered>();
  /** Where the attribute is. */
  let marked: HTMLElement | undefined;

  const hoverQuery = typeof matchMedia === "function" ? matchMedia("(hover: hover)") : undefined;

  /** The dressed item `node` is in, its toolbar included. */
  const itemOf = (node: Node | null | undefined): ItemId | undefined => {
    if (cells.size === 0) return undefined;
    for (let at = node; at; at = at.parentNode) {
      const id = at instanceof Element ? ids.get(at) : undefined;
      if (id !== undefined && cells.has(id)) return id;
    }
    return undefined;
  };
  /** T3: the item the target is in, else the one whose cell holds the point, in the lists around or inside the target. */
  const itemAt = (target: Node | undefined, point: Point): ItemId | undefined => {
    const inside = itemOf(target);
    if (inside !== undefined || !target) return inside;
    const near = [...lists].filter((list) => list.element.contains(target) || target.contains(list.element));
    const boxes = near.flatMap((list) =>
      list.cells.map((cell) => ({ id: idFor(cell.element), cell: rectOf(cell.band) })),
    );
    return cellAt(point, boxes, state.hovered);
  };
  const boxesOf = (wanted: readonly ItemId[]): ReadonlyMap<ItemId, ItemBoxes> =>
    new Map(
      wanted.flatMap((id) => {
        const cell = cells.get(id);
        if (!cell) return [];
        const tools = cell.tools && rectOf(cell.tools);
        return [[id, { item: rectOf(cell.element), cell: rectOf(cell.band), tools }] as const];
      }),
    );
  const now = (): Now => ({
    focused: itemOf(document.activeElement),
    // Without matchMedia (an engine without layout) every device hovers.
    hoverable: hoverQuery?.matches ?? true,
  });

  function carryOut(effect: ToolsEffect): void {
    switch (effect.type) {
      case "active":
        marked?.removeAttribute(ACTIVE);
        marked = effect.id === undefined ? undefined : cells.get(effect.id)?.element;
        marked?.setAttribute(ACTIVE, "");
        return;
      case "startTimer":
        clearTimeout(timer);
        timer = setTimeout(() => step({ type: "expire", token: effect.token }), effect.ms);
        return;
      case "clearTimer":
        clearTimeout(timer);
        timer = undefined;
        return;
      case "closeOpen":
        cells.get(effect.id)?.list.closeOpen();
        return;
      case "focusStop":
        cells.get(effect.id)?.tools?.querySelector<HTMLElement>('button[tabindex="0"]:not(.cms-item__chip)')?.focus();
        return;
    }
  }
  function step(event: ToolsEvent, at: Now = now()): void {
    if (destroyed) return;
    const next = toolsStep(state, event, at);
    if (next.state.hold && !state.hold) document.addEventListener("scroll", onScroll, true);
    if (!next.state.hold && state.hold) document.removeEventListener("scroll", onScroll, true);
    state = next.state;
    for (const effect of next.effects) carryOut(effect);
  }

  // One settle and one focus read per microtask, whatever asked for them.
  let settleQueued = false;
  const queueSettle = () => {
    if (settleQueued) return;
    settleQueued = true;
    queueMicrotask(() => {
      settleQueued = false;
      step({ type: "settle" });
    });
  };
  let focusQueued = false;
  let entered = false;
  const queueFocus = () => {
    if (focusQueued) return;
    focusQueued = true;
    queueMicrotask(() => {
      const came = entered;
      focusQueued = false;
      entered = false;
      step({ type: "focus", entered: came });
    });
  };

  const recordPress = ({ pointerId, pointerType: type, isPrimary }: PointerEvent, target: Node) => {
    if (isPrimary) for (const [id, press] of presses) if (press.type === type) presses.delete(id);
    const item = itemOf(target);
    const own = item !== undefined && cells.get(item)?.tools?.contains(target) === true;
    // Deleted first, so that the latest press is the last entry.
    presses.delete(pointerId);
    presses.set(pointerId, { type, tools: own ? item : undefined });
  };
  /**
   * The pointer whose press a click came from: its own, or the last to press where the click carries no usable id (a
   * plain MouseEvent, or an event's default 0; 0 is also Firefox's mouse, whose press is then there under it).
   */
  const presserOf = (event: MouseEvent): number | undefined => {
    const id = (event as Partial<PointerEvent>).pointerId;
    return id !== undefined && (id > 0 || presses.has(id)) ? id : [...presses.keys()].at(-1);
  };

  const onPointer = (event: PointerEvent) => {
    if (!state.editing || !(event.target instanceof Node)) return;
    const { target } = event;
    const point: Point = { x: event.clientX, y: event.clientY };
    const input = { press: event.type === "pointerdown", touch: event.pointerType === "touch", point };
    if (input.press && event.button === 0) recordPress(event, target);
    const at = now();
    const needed = needsItem(state, input, at);
    const found = needed ? itemAt(target, point) : undefined;
    const boxes = boxesOf(needed ? measures(state, found) : []);
    const held = state.hovered === undefined ? undefined : cells.get(state.hovered)?.tools;
    step({ type: "pointer", ...input, found, boxes, inTools: held?.contains(target) === true }, at);
    if (state.last === point) lastTarget = new WeakRef(target);
  };
  const onOut = (event: PointerEvent) => {
    // To nowhere: out of the document. A finger or a pen lifted leaves it too, and stays where it pressed (P2).
    if (!state.editing || event.pointerType !== "mouse" || event.relatedTarget !== null) return;
    lastTarget = undefined;
    step({ type: "leave" });
  };
  const onCancel = (event: PointerEvent) => void presses.delete(event.pointerId);
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    const pointer = presserOf(event);
    const press = pointer === undefined ? undefined : presses.get(pointer);
    if (pointer === undefined || !press) return;
    pressOf.set(event, press);
    presses.delete(pointer);
  };
  const onScroll = () => step({ type: "scroll" });
  const onFocusIn = () => {
    if (!state.editing) return;
    entered = true;
    queueFocus();
  };
  // A focusout naming where focus goes leaves the read to that focusin.
  const onFocusOut = (event: FocusEvent) => {
    if (state.editing && event.relatedTarget === null) queueFocus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (!state.editing) return;
    presses.clear();
    const escape = event.key === "Escape";
    step({ type: "key", escape, taken: escape && host.escapeTaken() });
  };
  const onHover = () => {
    const focused = document.activeElement;
    step({ type: "hover", chip: focused?.matches(".cms-item__chip") ? itemOf(focused) : undefined });
  };

  document.addEventListener("pointermove", onPointer, true);
  document.addEventListener("pointerover", onPointer, true);
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("pointerout", onOut, true);
  document.addEventListener("pointercancel", onCancel, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("keydown", onKey, true);
  hoverQuery?.addEventListener("change", onHover);

  return {
    register(list) {
      if (destroyed) return () => undefined;
      const registered = list.cells.map((cell): Registered => ({ ...cell, id: idFor(cell.element), list }));
      lists.add(list);
      for (const cell of registered) cells.set(cell.id, cell);
      const own = registered.map((cell) => cell.id);
      step({ type: "register", ids: own, inside: itemOf(lastTarget?.deref()) });
      queueFocus();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        // The step first: the attribute comes off an element that is still registered.
        step({ type: "release", ids: own });
        lists.delete(list);
        for (const id of own) cells.delete(id);
        queueSettle();
      };
    },
    dragStart: (item) => step({ type: "dragStart", id: idFor(item) }),
    dragEnd: (pointerType) => step({ type: "dragEnd", touch: pointerType === "touch" }),
    opened: (item) => step({ type: "open", id: idFor(item) }),
    closed: (item) => step({ type: "close", id: idFor(item) }),
    mayPress: (click, item) => clickActs(click.detail !== 0, pressOf.get(click), idFor(item)),
    edit: () => step({ type: "edit" }),
    done() {
      step({ type: "done" });
      lastTarget = undefined;
      presses.clear();
    },
    undress: () => step({ type: "undress" }),
    dressed() {
      const { last } = state;
      let found: ItemId | undefined;
      if (state.editing && last && lastTarget && cells.size > 0) {
        const target = lastTarget.deref();
        // Gone with what the refresh undressed (a toolbar button): what is there now.
        found = itemAt(target?.isConnected ? target : (document.elementFromPoint(last.x, last.y) ?? undefined), last);
      }
      step({ type: "dressed", found });
    },
    destroy() {
      if (destroyed) return;
      step({ type: "done" });
      destroyed = true;
      lastTarget = undefined;
      presses.clear();
      lists.clear();
      cells.clear();
      document.removeEventListener("pointermove", onPointer, true);
      document.removeEventListener("pointerover", onPointer, true);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("keydown", onKey, true);
      hoverQuery?.removeEventListener("change", onHover);
    },
  };
}
