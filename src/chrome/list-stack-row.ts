// The slide index in the editing bar (#83, D7): one row the mount builds once, with the bar, and puts first in it. It
// holds the shown stacked list's label (B13), a chip per item, Add, Undo and the current item's tools, exactly as the
// strip inside the host list did before D7. Which list it shows is list-stack-row-core.ts's; what is current is
// list-stack-core.ts's; this file draws a view the mount hands it and calls the mount back by ids.
//
// Invariants of the area:
// - One node for the bar's lifetime (B1, B17). `update(view)` refreshes it from the live record; nothing rebuilds it.
//   Chips are kept by item id: a swap that keeps an item keeps its chip node (and its focus); Add, Undo, Close, More and
//   the four tools are built once and only shown, hidden or relabelled. `update(undefined)` empties it (chips, roving
//   stop, drag) and hides it: Done does that, and so does a row with no list to show. `destroy()` lets go of its
//   listeners; the mount removes the node with the bar.
// - One chip per item, in the list's order (F5, review round 10 finding 3): chips are keyed by item id, and a duplicate
//   id after the first gets its own chip keyed by the id and its occurrence (`slotKey`), so the chips' count and numbers
//   are the items'. Its press names the id, so it shows the first item with that id (F5: the first match wins); only
//   that first chip is `aria-current`; a drag of a duplicate moves the first item with its id.
// - Undo (B11, B15, review round 10 finding 1): shown while the list has a removal it can undo or an Undo write in
//   flight (`canUndo || undoing`); inert while undoing (`aria-disabled`, a press does nothing), so the button that
//   started the write is never taken from under focus. `rowHasButton` counts it the same way.
// - Handlers never hold a record (B16): every press names the list by id and the item by id, and the mount resolves the
//   live record when it fires. A drag in the row is cancelled by `cancelDrag` (the mount calls it when it dresses the
//   dragged list again, and says the list is busy) and by `update(undefined)`.
// - The row's state (S1 to S5): `{ compact, toolsOpen, current, canAct }` from the view, plus `roving`, the button last
//   focused. `render()` is its one writer: `data-compact`, `data-tools-open`, `data-empty`, `aria-expanded` on More,
//   each tool's `aria-disabled` and label, `hidden` on the parts not offered, every button's `tabindex`, and `hidden` on
//   the row. It writes an attribute only when its value changes.
//   * Open only on the phone's row: the core says so, the row is compact, there is a current item and the list can act.
//   * Reachable is derived from the state alone (S2), never from layout: chips, Add and Undo unless compact and open
//     (Add and Undo also only when offered); More when compact, closed, with a current item that can act; tools when a
//     current item can act and the row is wide or open; Close when compact and open.
//   * Exactly one Tab stop (S3): a `roving` button that is gone or unreachable gives way to the current chip when
//     reachable, else the first reachable button. A row with no button has none.
//   * B15: when a render leaves the focused row button unreachable (or the row hidden), focus goes to the row's Tab
//     stop, else to the bar's first action (`host.fallback`). Nothing else in the chrome moves focus for the row: a
//     pressed button keeps focus across the write's swap, inert or not (B1).
//   * Focus survives the row's own moves (review round 7 finding 3): a browser blurs a focused node it moves, so a
//     render that moves a button it keeps reachable (More into the new current chip's set, a chip reordered by
//     `syncChips`) and leaves focus on the body focuses it again, `preventScroll`. Nothing else is moved while it may
//     hold focus: Add, Undo, Close and the tools are built once in fixed places; a dragged chip is S7's; a chip set
//     removed with its item, or More removed with no current item, is B15's.
// - Keyboard (Q11): one toolbar and one Tab stop; arrows move over the reachable buttons (mirrored in RTL), Home and
//   End go to the ends; Enter or Space on a chip shows its item, Enter on the current chip focuses its first field.
//   Escape closes the phone's tools first (B22); else it asks the mount to return to where the skip button came from
//   (`host.back`), and is left alone when there is no such place.
// - D5: only a mouse drags a chip; a drag moves chips and calls `drop` on release. One drag at a time: `endDrag` is set
//   exactly while one runs and clears itself first; its document listeners go whichever way it ends. Every end that
//   leaves focus on the body gives it to the dragged item's chip (S7), once the write (if any) has settled.
// - S6: only the pointer click that follows a drag's release on its chip is swallowed; a keyboard click never is.
// - The fade (Q7, D3): `chipCues` over the chips' and the phone's tools' rows, written after each render, on their own
//   scroll, and on a window resize. The current chip is scrolled in (the previous one peeking) when the list, the
//   current item or the set of chips changed; otherwise the editor's scroll is left alone.
// - Bounds: one `scroll` listener on each of the two rows (their own nodes), one window `resize` listener, one drag's
//   four document listeners while it runs. `destroy` releases them all. Every update is O(items).
import { element, uniqueId } from "./dom.ts";
import {
  buildListTag,
  icon,
  itemName,
  type DropPlace,
  type IconName,
  type ItemAction,
  type ListRecord,
} from "./lists.ts";
import { chipCues, scrollDelta } from "./list-stack-core.ts";
import { stackId } from "./list-stack.ts";
import { format, type Strings } from "./strings.ts";

/** What the mount hands the row for the list it shows. */
export interface RowView {
  /** A live, dressed copy of the list. */
  record: ListRecord;
  /** Its items can be acted on (keyed, `actions`). */
  canAct: boolean;
  canAdd: boolean;
  /** A removal from it can still be undone. */
  canUndo: boolean;
  /** An Undo write of it is on its way: Undo stays, inert (B11, B15). */
  undoing: boolean;
  current: string | undefined;
  toolsOpen: boolean;
  compact: boolean;
}

/** What the row calls back. Lists and items by id: the mount resolves the live record when the call comes (B16). */
export interface RowHost {
  switchTo(list: string, item: string): void;
  openTools(list: string): void;
  closeTools(list: string): void;
  add(list: string): void;
  undo(list: string): void;
  act(list: string, item: string, action: ItemAction, button: HTMLButtonElement): void;
  dragStart(list: string): boolean;
  drop(list: string, item: string, place: DropPlace): Promise<boolean>;
  focusFirstField(list: string, item: string): void;
  /** Escape with no tools to close: back to where the skip button came from. False when there is nowhere (B22). */
  back(list: string): boolean;
  announce(message: string): void;
  /** B15's last resort: the bar's first action. */
  fallback(): HTMLElement | undefined;
}

export interface StackRow {
  node: HTMLElement;
  update(view: RowView | undefined): void;
  /** The list it shows, if any. */
  shows(): string | undefined;
  dragging(list: string): boolean;
  cancelDrag(): void;
  /** B4: focus the row's Tab stop (the current chip when there is one); `id`'s chip first when given and reachable. */
  focusStop(id?: string): void;
  /** Whether focus is on the row's Undo. */
  undoFocused(): boolean;
  destroy(): void;
}

/** What a row must be scrolled past an edge before that edge fades (Q7). */
const CUE_THRESHOLD = 1;
/** What a pointer must move before a press on a chip is a drag and not a click (Q5). */
const DRAG_THRESHOLD = 4;
/** The previous chip's peek when the current one is scrolled in (Q7: about 46px). */
const PEEK = 46;

export function createStackRow(strings: Strings, host: RowHost): StackRow {
  let view: RowView | undefined;
  let roving: HTMLButtonElement | undefined;
  let swallow: string | undefined;
  /** What the last reveal saw: a change of list, current item or chips scrolls the current chip in again. */
  let revealed = "";

  const label = element("span", { "data-list-label": "" });
  const chipsNode = element("div", { class: "cms-list__chips" });
  /** Chip sets by `slotKey`: an item's id, or for a duplicate id after the first, the id and its occurrence (F5). */
  const chipsets = new Map<string, HTMLElement>();
  /** `key`'s chip: an id names the first item's chip with that id. */
  const chipOf = (key: string | undefined) =>
    key === undefined ? null : (chipsets.get(key)?.querySelector<HTMLButtonElement>(".cms-list__chip") ?? null);
  /** Each chip set's key, for a drag to find its place among the items. */
  const keyOf = new WeakMap<HTMLElement, string>();
  const listId = () => view?.record.id;
  const itemOf = (id: string | undefined) => view?.record.items.find((item) => stackId(item) === id);

  const more = element(
    "button",
    { type: "button", class: "cms-btn cms-list__more", "aria-expanded": "false", tabindex: "-1" },
    [icon("more")],
  );
  more.addEventListener("click", () => {
    const id = listId();
    if (id === undefined) return;
    host.openTools(id);
    focusTool();
  });

  const toolButton = (action: ItemAction, icons: IconName, word: string): HTMLButtonElement => {
    const node = element(
      "button",
      { type: "button", class: "cms-btn cms-list__tool", "data-action": action, tabindex: "-1" },
      [icon(icons), element("span", { class: "cms-list__tool-word" }, [word])],
    );
    node.addEventListener("click", () => {
      const id = listId();
      const item = view?.current;
      if (id !== undefined && item !== undefined) host.act(id, item, action, node);
    });
    return node;
  };
  const tools = [
    toolButton("up", "earlier", strings.stackEarlier),
    toolButton("down", "later", strings.stackLater),
    toolButton("duplicate", "duplicate", strings.stackDuplicate),
    toolButton("remove", "remove", strings.stackRemove),
  ];
  const tool = (action: ItemAction) => tools.find((node) => node.dataset.action === action) as HTMLButtonElement;
  const toolsNode = element("div", { class: "cms-list__tools", role: "group" }, tools);
  const close = element(
    "button",
    { type: "button", class: "cms-btn cms-list__close", "aria-label": strings.stackCloseActions, tabindex: "-1" },
    [icon("close")],
  );
  close.addEventListener("click", () => {
    const id = listId();
    if (id !== undefined) host.closeTools(id);
    more.focus();
  });

  const tagCopy = element("span", { class: "cms-visually-hidden", id: uniqueId("cms-list-tag") });
  const reasonId = uniqueId("cms-list-reason");
  const reason = element("span", { class: "cms-visually-hidden", id: reasonId });
  const add = element("button", { type: "button", class: "cms-btn cms-list__add-button", tabindex: "-1" });
  const addText = document.createTextNode("");
  add.append(icon("add"), addText);
  add.addEventListener("click", () => {
    const id = listId();
    if (id === undefined) return;
    // At the list's max Add is inert: it says why, as an inert tool does (actOnItem).
    if (add.getAttribute("aria-disabled") === "true") host.announce(add.dataset.reason ?? "");
    else host.add(id);
  });
  const undo = element("button", { type: "button", class: "cms-btn cms-list__undo", tabindex: "-1" }, [strings.undo]);
  undo.addEventListener("click", () => {
    const id = listId();
    // Inert while its write runs (B11): the restore is already on its way.
    if (id !== undefined && undo.getAttribute("aria-disabled") !== "true") host.undo(id);
  });

  const toolbar = element(
    "div",
    { role: "toolbar" },
    // Close before the tools: it sits at the start of the open row (T1), first in Tab and arrow order.
    [label, chipsNode, add, undo, close, toolsNode, tagCopy, reason],
  );
  const node = element("div", { class: "cms-list__index", hidden: true }, [toolbar]);

  // ---------- Derived state (S2, S4, S5) ----------
  const hasItem = () => view !== undefined && view.canAct && view.current !== undefined;
  const isOpen = () => view !== undefined && view.toolsOpen && view.compact && hasItem();
  const reachable = (button: HTMLButtonElement): boolean => {
    if (!view || node.hidden || !node.contains(button)) return false;
    const open = isOpen();
    if (button === more) return view.compact && !open && hasItem();
    if (button === close) return view.compact && open;
    if (tools.includes(button)) return !button.hidden && hasItem() && (!view.compact || open);
    if (button.hidden) return false;
    return !(view.compact && open);
  };
  const buttons = () => [...node.querySelectorAll<HTMLButtonElement>("button")];
  node.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    roving = event.target;
    render();
  });

  /** `id`'s chip when reachable, else the current chip, else the first reachable button. */
  function focusChip(id: string | undefined = view?.current): void {
    const target =
      [chipOf(id), chipOf(view?.current)].find((chip) => chip !== null && reachable(chip)) ?? buttons().find(reachable);
    target?.focus();
  }
  function focusTool(): void {
    const enabled = tools.filter((button) => button.getAttribute("aria-disabled") !== "true" && reachable(button));
    const target = enabled.find((button) => button.dataset.action === "down") ?? enabled[0];
    if (target) target.focus();
    else focusChip();
  }

  toolbar.addEventListener("keydown", (event) => {
    swallow = undefined;
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || !view) return;
    if (event.key === "Escape") {
      if (isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        host.closeTools(view.record.id);
        more.focus();
      } else if (host.back(view.record.id)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const current = view.current;
    if (
      event.key === "Enter" &&
      current !== undefined &&
      target.classList.contains("cms-list__chip") &&
      target.dataset.id === current
    ) {
      event.preventDefault();
      host.focusFirstField(view.record.id, current);
      return;
    }
    const reach = buttons().filter(reachable);
    const at = reach.indexOf(target);
    const rtl = getComputedStyle(node).direction === "rtl";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    const to =
      event.key === forward
        ? Math.min(at + 1, reach.length - 1)
        : event.key === back
          ? Math.max(at - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? reach.length - 1
              : -1;
    if (to < 0 || at < 0) return;
    event.preventDefault();
    reach[to]?.focus();
  });

  // ---------- render(): the row's one writer (S1) ----------
  const write = (target: Element, name: string, value: string | undefined) => {
    if (value === undefined) {
      if (target.hasAttribute(name)) target.removeAttribute(name);
    } else if (target.getAttribute(name) !== value) target.setAttribute(name, value);
  };
  const flag = (target: Element, name: string, on: boolean) => write(target, name, on ? "" : undefined);

  /** `id`'s chip set under `key`. Its press names the id: a duplicate's shows the first item with it (F5). */
  const buildChip = (key: string, id: string): HTMLElement => {
    const chip = element("button", { type: "button", class: "cms-btn cms-list__chip", "data-id": id, tabindex: "-1" }, [
      element("span", { class: "cms-list__chip-n" }),
      element("span", { class: "cms-list__chip-name" }),
    ]);
    chip.addEventListener("click", (event) => {
      const swallowed = swallow === key && event.detail !== 0;
      swallow = undefined;
      const list = listId();
      if (!swallowed && list !== undefined) host.switchTo(list, id);
    });
    const set = element("span", { class: "cms-list__chipset", "data-id": id }, [chip]);
    chipsets.set(key, set);
    keyOf.set(set, key);
    return set;
  };

  /** Chips by key, one per item in the list's order: kept nodes stay (a focused one is focused again if a move blurred it). */
  const syncChips = (record: ListRecord) => {
    const keys = slotKeys(record);
    const wanted = new Set(keys);
    for (const [key, set] of chipsets) {
      if (wanted.has(key)) continue;
      set.remove();
      chipsets.delete(key);
    }
    const focused = document.activeElement;
    keys.forEach((key, index) => {
      const item = record.items[index];
      const set = chipsets.get(key) ?? buildChip(key, item ? stackId(item) : key);
      if (chipsNode.children[index] !== set) chipsNode.insertBefore(set, chipsNode.children[index] ?? null);
    });
    if (focused instanceof HTMLElement && chipsNode.contains(focused) && document.activeElement !== focused)
      focused.focus({ preventScroll: true });
  };

  const orderChips = () => {
    if (view) syncChips(view.record);
  };

  const renderChips = (record: ListRecord, current: string | undefined) => {
    const keys = slotKeys(record);
    record.items.forEach((item, index) => {
      const key = keys[index];
      const chip = chipOf(key);
      if (!chip) return;
      const name = itemName(record, item, strings);
      const nameNode = chip.querySelector(".cms-list__chip-name");
      if (nameNode && nameNode.textContent !== name) nameNode.textContent = name;
      const number = chip.querySelector(".cms-list__chip-n");
      if (number && number.textContent !== String(index + 1)) number.textContent = String(index + 1);
      // F5: the first chip with the current id is current; a duplicate's key is never an id.
      write(chip, "aria-current", key === current ? "true" : undefined);
    });
    // More sits by the current chip; with none current it leaves the row.
    const set = current === undefined ? undefined : chipsets.get(current);
    if (set && more.parentElement !== set) set.append(more);
    if (!set && more.isConnected) more.remove();
  };

  const renderParts = (current: RowView) => {
    const { record, canAct, canAdd, canUndo, undoing } = current;
    const { info, items } = record;
    const total = items.length;
    const full = info.max !== undefined && total >= info.max;
    const atMin = total <= info.min;
    const fullReason = format(strings.listFull, { max: info.max ?? 0, plural: info.plural });
    if (label.textContent !== info.label) label.textContent = info.label;
    write(toolbar, "aria-label", format(strings.stackStrip, { label: info.label }));
    const tagText = buildListTag(info, strings, total, false).textContent ?? "";
    if (tagCopy.textContent !== tagText) tagCopy.textContent = tagText;
    const reasonText = full && canAdd ? fullReason : "";
    if (reason.textContent !== reasonText) reason.textContent = reasonText;
    // Add and Undo, offered or not.
    flag(add, "hidden", !(canAct && canAdd));
    const addWords = format(strings.listAdd, { noun: info.noun });
    if (addText.data !== addWords) addText.data = addWords;
    write(add, "aria-disabled", full ? "true" : undefined);
    write(add, "aria-describedby", full ? `${tagCopy.id} ${reasonId}` : tagCopy.id);
    write(add, "data-reason", full ? fullReason : undefined);
    // B11, B15: Undo stays through its own write, inert, so focus on it is never taken away mid-restore.
    flag(undo, "hidden", !(canAct && (canUndo || undoing)));
    write(undo, "aria-disabled", undoing ? "true" : undefined);
    // Tools offered for this list (P2, P3).
    flag(tool("up"), "hidden", !canAct || info.order !== "manual");
    flag(tool("down"), "hidden", !canAct || info.order !== "manual");
    flag(tool("duplicate"), "hidden", !canAct || !info.duplicate);
    flag(tool("remove"), "hidden", !canAct);
    const item = itemOf(current.current);
    if (!item) return;
    const index = items.indexOf(item);
    const name = itemName(record, item, strings);
    const placement = { item: name, position: index + 1, count: total };
    write(toolsNode, "aria-label", format(strings.itemToolbar, placement));
    write(more, "aria-label", format(strings.itemActions, placement));
    const set = (button: HTMLButtonElement, text: string, inert: boolean, why: string) => {
      write(button, "aria-label", text);
      write(button, "aria-disabled", inert ? "true" : undefined);
      write(button, "data-reason", inert ? why : undefined);
    };
    set(tool("up"), strings.stackMoveEarlier, index === 0, format(strings.itemIsFirst, placement));
    set(tool("down"), strings.stackMoveLater, index === total - 1, format(strings.itemIsLast, placement));
    set(tool("duplicate"), format(strings.itemDuplicate, placement), full, fullReason);
    set(
      tool("remove"),
      format(strings.itemRemove, placement),
      atMin,
      format(strings.listAtMin, { min: info.min, noun: info.noun }),
    );
  };

  /** The row's button holding focus, if any. */
  const focusedButton = () =>
    document.activeElement instanceof HTMLButtonElement && node.contains(document.activeElement)
      ? document.activeElement
      : undefined;

  /** Focus fell to the body (or nowhere): what a browser leaves when it blurs a node that moved. */
  const blurred = () => document.activeElement === null || document.activeElement === document.body;

  /** `focused`: the row's button that held focus before this update took nodes away (B15). */
  function render(focused = focusedButton()): void {
    flag(node, "hidden", view === undefined);
    if (view) {
      const open = isOpen();
      flag(node, "data-compact", view.compact);
      flag(node, "data-tools-open", open);
      flag(node, "data-empty", view.current === undefined);
      write(more, "aria-expanded", String(open));
      flag(more, "hidden", !hasItem());
      flag(toolsNode, "hidden", !hasItem());
      flag(close, "hidden", !hasItem());
      renderParts(view);
      renderChips(view.record, view.current);
    }
    // S3: exactly one Tab stop, on a button reachable now.
    if (roving === undefined || !reachable(roving)) {
      const chip = chipOf(view?.current);
      roving = (chip && reachable(chip) ? chip : undefined) ?? buttons().find(reachable);
    }
    for (const button of buttons()) write(button, "tabindex", button === roving ? "0" : "-1");
    // B15: the focused button the render took away gives focus to the Tab stop, else to the bar's first action.
    if (focused && (!focused.isConnected || !reachable(focused))) {
      if (roving) roving.focus();
      else host.fallback()?.focus();
    } else if (focused && document.activeElement !== focused && blurred()) {
      // Review round 7 finding 3: the render moved the focused button (More into the new current chip's set) and the
      // browser blurred it; it is still reachable, so it gets focus back where it now sits.
      focused.focus({ preventScroll: true });
    }
  }

  // ---------- The chips' scroll and fade ----------
  const cue = (row: HTMLElement, rtl: boolean) => {
    const cues = chipCues({
      scrollLeft: row.scrollLeft,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      rtl,
      threshold: CUE_THRESHOLD,
    });
    flag(row, "data-cue-left", cues.left);
    flag(row, "data-cue-right", cues.right);
  };
  const cues = () => {
    if (!view) return;
    const rtl = getComputedStyle(node).direction === "rtl";
    cue(chipsNode, rtl);
    cue(toolsNode, rtl);
  };
  const reveal = () => {
    const chip = chipOf(view?.current);
    if (!chip) return;
    const rtl = getComputedStyle(node).direction === "rtl";
    const c = chip.getBoundingClientRect();
    const s = chipsNode.getBoundingClientRect();
    chipsNode.scrollLeft += scrollDelta(
      { l: c.left, t: c.top, r: c.right, b: c.bottom },
      { l: s.left, t: s.top, r: s.right, b: s.bottom },
      PEEK,
      rtl,
    );
  };
  chipsNode.addEventListener("scroll", cues, { passive: true });
  toolsNode.addEventListener("scroll", cues, { passive: true });
  window.addEventListener("resize", cues);

  // ---------- Dragging a chip (a mouse only, D5) ----------
  /** `detach`: the row is emptied (Done) or the list dressed again: the drag ends as a cancel. */
  let endDrag: ((outcome: "drop" | "cancel" | "detach") => void) | undefined;
  let dragList: string | undefined;
  chipsNode.addEventListener("pointerdown", (event) => {
    swallow = undefined;
    const set = (event.target as Element).closest(".cms-list__chip")?.closest<HTMLElement>(".cms-list__chipset");
    if (!set || !view || event.pointerType !== "mouse" || event.button !== 0 || endDrag) return;
    if (!view.canAct || view.record.info.order !== "manual") return;
    const list = view.record.id;
    const id = set.dataset.id ?? "";
    const key = keyOf.get(set) ?? id;
    const pointer = event.pointerId;
    const from = { x: event.clientX, y: event.clientY };
    let dragging = false;
    const ours = (other: PointerEvent) => other.pointerId === pointer;
    const onMove = (move: PointerEvent) => {
      if (!ours(move)) return;
      if (!dragging) {
        if (Math.hypot(move.clientX - from.x, move.clientY - from.y) < DRAG_THRESHOLD) return;
        if (!host.dragStart(list)) {
          endDrag?.("cancel");
          return;
        }
        dragging = true;
        set.setAttribute("data-dragging", "");
      }
      const rtl = getComputedStyle(node).direction === "rtl";
      const others = [...chipsNode.children].filter((child) => child !== set) as HTMLElement[];
      const before = others.find((other) => {
        const box = other.getBoundingClientRect();
        const middle = (box.left + box.right) / 2;
        return rtl ? move.clientX > middle : move.clientX < middle;
      });
      if (before) {
        if (set.nextElementSibling !== before) chipsNode.insertBefore(set, before);
      } else if (chipsNode.lastElementChild !== set) chipsNode.append(set);
    };
    const onUp = (up: PointerEvent) => {
      if (ours(up)) endDrag?.("drop");
    };
    const onCancel = (cancel: PointerEvent) => {
      if (ours(cancel)) endDrag?.("cancel");
    };
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.stopPropagation();
      endDrag?.("cancel");
    };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onCancel, true);
    document.addEventListener("keydown", onKey, true);
    dragList = list;
    endDrag = (outcome) => {
      endDrag = undefined;
      dragList = undefined;
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("keydown", onKey, true);
      set.removeAttribute("data-dragging");
      if (!dragging) return;
      // S6: the pointer click that follows this release on the chip is the drag's, not a choice.
      if (outcome === "drop") swallow = key;
      // S7: moving the pressed chip's node blurred it: focus that fell to the body goes back to its chip.
      const refocus = () => {
        const focusedNow = document.activeElement;
        if (outcome !== "detach" && (focusedNow === null || focusedNow === document.body) && view?.record.id === list)
          focusChip(key);
      };
      const order = [...chipsNode.children].map((child) => (child as HTMLElement).dataset.id ?? "");
      const to = [...chipsNode.children].indexOf(set);
      const was = view ? slotKeys(view.record).indexOf(key) : -1;
      const neighbour = to > 0 ? order[to - 1] : order[1];
      const place: DropPlace | undefined =
        neighbour === undefined ? undefined : to > 0 ? { after: neighbour } : { before: neighbour };
      if (outcome !== "drop" || to === was || !place) {
        orderChips();
        refocus();
        return;
      }
      const settle = () => {
        orderChips();
        refocus();
      };
      void host.drop(list, id, place).then(settle, settle);
    };
  });

  return {
    node,
    update(next) {
      const held = focusedButton();
      if (!next) {
        endDrag?.("detach");
        view = undefined;
        for (const set of chipsets.values()) set.remove();
        chipsets.clear();
        more.remove();
        roving = undefined;
        revealed = "";
        render(held);
        return;
      }
      if (view && view.record.id !== next.record.id) {
        endDrag?.("detach");
        for (const set of chipsets.values()) set.remove();
        chipsets.clear();
        roving = undefined;
      }
      view = next;
      // A drag holds its own order of the chips until it ends.
      if (!endDrag) syncChips(next.record);
      render(held);
      const seen = `${next.record.id} ${next.current ?? ""} ${slotKeys(next.record).join(",")} ${next.compact}`;
      if (seen !== revealed) {
        revealed = seen;
        reveal();
      }
      cues();
    },
    shows: () => view?.record.id,
    dragging: (list) => endDrag !== undefined && dragList === list,
    cancelDrag: () => endDrag?.("cancel"),
    focusStop: (id) => focusChip(id),
    undoFocused: () => document.activeElement === undo,
    destroy() {
      endDrag?.("detach");
      window.removeEventListener("resize", cues);
    },
  };
}

/**
 * Each item's chip key, in the list's order: its id, and for a duplicate id after the first, the id and its occurrence
 * (F5: the chips' count and numbers are the items'; an id names its first item's chip).
 */
export function slotKeys(record: ListRecord): string[] {
  const seen = new Map<string, number>();
  return record.items.map((item) => {
    const id = stackId(item);
    const occurrence = seen.get(id) ?? 0;
    seen.set(id, occurrence + 1);
    return occurrence === 0 ? id : `${id}\u0000${occurrence}`;
  });
}

/**
 * Whether the row would have any button for this list (B21: the skip button is rendered only then). `canUndo`: a
 * removal from it can be undone or its Undo write is on its way (review round 10 finding 1).
 */
export function rowHasButton(record: ListRecord, canAct: boolean, canAdd: boolean, canUndo: boolean): boolean {
  return record.items.length > 0 || (canAct && (canAdd || canUndo));
}
