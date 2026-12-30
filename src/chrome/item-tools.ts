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
//   `destroy()`; while not editing they do nothing.
// - Focus is read from `document.activeElement` at each step. `focusin`, a `focusout` to nowhere and a dressing queue
//   one read per microtask.
// - Bounds. One timer. Per pointer event that counts: at most one pass over the cells of the lists that hold the target
//   or are inside it, only when the target is in no item; then the boxes of the hovered item when it would change, and
//   of the dismissed ones. No layout is read while no cell is registered, or for an event the core ignores.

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

export function createItemTools(_host: ItemToolsHost): ItemTools {
  throw new Error("not implemented");
}
