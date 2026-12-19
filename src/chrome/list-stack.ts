// A stacked keyed list's chrome (#83): one frame on the list's box, one strip (a chip per item, Add, Undo, the current
// item's tools) and the host's items shown one at a time. The rules are list-stack-core.ts's; this file reads the page's
// boxes, draws what the core says and takes it all back out. It borrows the host's elements as lists.ts does: classes
// and `.cms-root` children only, positions only through custom properties (CSP-safe), `detach` gives every one back.
//
// Invariants of the area:
// - What is dressed is decided from the markup (`data-edit-list-layout="stack"`), never from layout. Layout decides only
//   where the frame and the strip are drawn (`frameArea`, `placeStrip`, D3's `chooseDock`).
// - Host markup. On the list: `cms-list cms-list--stack`; on each item: `cms-item`, and `cms-item--current` on the
//   current one. `aria-current` goes on the chip, never on host markup (F1). Children added: the frame (with the tag and a
//   probe) and the strip, appended last. No per-item tools, bands or separators. All of it comes off in `detach`, through
//   `addHostClass`/`removeHostClass`.
// - Geometry is read from rendered boxes only: padding boxes through `clientLeft`/`clientWidth`, scale divided out
//   (`scaleOf`), lengths a custom property would leave unresolved (the pad, the gap, the safe area) from a probe element
//   whose real properties the browser resolves. A box with no area draws nothing (`data-undrawn`), read again next paint.
// - Clips are the list's ancestors that cut off at their own padding box (`clipsContent`): never html, and never body
//   while its overflow is the viewport's (html's is `visible`). Only the ones its containing-block chain passes through count
//   (`clippingChain`): a fixed or absolute list escapes those below its block, and transform, filter, perspective,
//   `contain` and `will-change` make a block as position does. The list itself is one when it clips (`own`, with its
//   own radius, P13): the frame and its halo are drawn inside it like inside any clip. The viewport is cut to once, in
//   `frameArea`. All are read again each paint: nothing about a clip is cached.
// - Paint order: the frame, its halo and its tag above every item whatever the host's z-index, the strip above them
//   (chrome.css, stacked lists). Neither takes a host element's place in hit testing: the frame takes no pointer.
// - The fade (Q7) is `chipCues` over a row's numbers as read, in either direction (RTL's scrollLeft runs 0..-max), on
//   the chips and on the phone's open tools (D3), written each paint.
// - What survives a rebuild (D1): only what the core holds, the current item and the tools held open by a write pressed
//   in them. Nothing of the view is kept: no scroll offset. Each paint, once it has sized the strip, scrolls the current
//   chip in (the previous one peeking, Q7) when the chips' row has a new size since the last time it did; this
//   dressing's first paint always does. `chipsSize` is that one string, per dressing. A paint whose `compact` differs
//   from this dressing's last drawn paint is a flip and tells the core (`host.flip`), which closes the tools; the first
//   drawn paint (`painted` unset) has nothing to differ from. Only a drawn paint measures a layout: one that draws
//   nothing (`data-undrawn`) keeps the last `compact` (before any drawn paint, the touch guess) and never flips.
// - One paint per animation frame (`schedule`). Bounds, per list: one ResizeObserver (the list, the strip and the
//   list's clipping ancestors), one capture scroll listener on the document, one window resize listener, one subscription to the bar's
//   box (the mount owns the bar and reads it once, F8). `detach` releases all four, the frame request, a chip drag and
//   every node and class, and runs at most once per attach.
// - Every button the strip shows lies inside it: a row that doesn't fit scrolls in itself (the chips, the phone's open
//   tools), never past the strip, where a tap or a focus would scroll the host's clip and the frame with it (T1).
// - The strip's state (policy S1 to S7). Its view state is `{ compact, toolsOpen, currentId, canAct }`, plus `roving`,
//   the button last focused. `render()` is its one writer: `data-compact`, `data-tools-open`, `data-empty`,
//   `aria-expanded` on the more button, each tool's `aria-disabled` and label, `hidden` on the parts not offered, and
//   every button's `tabindex`. It runs after each input that changes the state: attach, a switch (`show`), the tools
//   opened or closed (`setToolsOpen`), a focus in the strip, Undo offered or withdrawn (`refreshNames`), and every paint
//   (which may flip `compact`). It writes an attribute only when its value changes.
//   * Open is derived, never stored apart: the tools are open only when the core says so, the strip is compact (D1: the
//     wide row has no open state, even while a copy's phone row holds it), there is a current item and the list can act
//     (S4, S5). The more button's `aria-expanded` is that same value, and Escape is taken only while it is true.
//   * Reachable is derived from the state alone (S2), never from layout. Chips, Add and Undo: unless compact with the
//     tools open (Add and Undo also only when offered). More: compact, closed, a current item and `canAct`. Tools: a
//     current item, `canAct`, and wide or open. Close: compact and open.
//   * Exactly one Tab stop (S3): after each render, a `roving` button that is gone or unreachable gives way to the
//     current chip when reachable, else the first reachable button. A strip with no button at all (an empty list that
//     can't act) has none.
// - Keyboard (Q11): the strip is one toolbar and one Tab stop; arrows move over the reachable buttons (mirrored in RTL),
//   Home and End go to the ends; Enter or Space on a chip shows its item, Enter on the current chip focuses its first
//   field. Focus after a re-dress (`focusStrip`, S7) goes to the same control: the same tool, the opposite one at an
//   end, the dragged item's chip after a chip drag (the strip has no grip), else the current chip. A chip drag (mouse and pen only, Q5) moves chips, and calls `drop` on release. Only a press on a chip
//   (`.cms-list__chip`) may start one: never the more button that shares its chipset.
// - Pen and finger on the chips (Q5, review round 5 finding 2): `data-pen` on the chips' row (chips `touch-action:
//   pan-y`) is on from a pen's hover or press until a finger's press or, for a pen seen hovering, until it leaves the
//   row. Off, a finger scrolls the row both ways. Mouse never changes it. Only rows that can drag (manual, `canAct`).
// - The strip handed to the host list is a plain `li`/`div` with no role, like the plain list's Add row, so a `ul`/`ol`
//   holds only list items (axe `list`, review round 5 finding 1); its one child is the toolbar, which carries the role,
//   the name and the arrow keys and holds every button.
// - One drag per strip: `endDrag` is set exactly while one runs and clears itself first; its document listeners are
//   removed whichever way it ends (up, cancel, Escape, detach).
// - Click after a drag (S6): `swallow` names the chip a drag released on with a pointerup. Only that chip's next pointer
//   click (`detail > 0`) is swallowed; a keyboard activation (`detail === 0`) never is. It is cleared by that click, any
//   other chip click, any keydown in the strip and the next press on the chips. No timer.
import { addHostClass, element, removeHostClass, uniqueId } from "./dom.ts";
import { clipsContent } from "./groups.ts";
import {
  buildListTag,
  computedPixels,
  FRAME_PAD,
  icon,
  itemName,
  type DropPlace,
  type IconName,
  type ItemAction,
  type ItemRecord,
  type ListHandlers,
  type ListRecord,
} from "./lists.ts";
import {
  chipCues,
  chooseDock,
  clippingChain,
  formsContainingBlock,
  frameArea,
  isCompact,
  placeStrip,
  scaleOf,
  scrollDelta,
  type Clip,
  type Dock,
  type Rect,
} from "./list-stack-core.ts";
import { format, type Strings } from "./strings.ts";

/** What names an item in the stack: its `_key`, or its path when it has none (F5). */
export const stackId = (item: ItemRecord): string => item.itemKey ?? item.path;

/** What the mount hands the shell for one stacked list. */
export interface StackHost {
  /** Where the core stands at attach: the current item, and the phone's tools when a write pressed in them is held. */
  current: string | undefined;
  toolsOpen: boolean;
  /** The editor chose a chip. The mount steps the core and calls back `record.stack.show`. */
  switchTo(id: string): void;
  openTools(): void;
  closeTools(): void;
  /** The strip turned compact or wide since this dressing's last paint: the core closes the tools (D1). */
  flip(): void;
  /** Enter on the current chip: the item's first field takes focus. */
  focusFirstField(item: ItemRecord): void;
  /** The bar's box, read once by the mount; `subscribe` returns what releases the subscription. */
  bar: { box(): Rect | undefined; subscribe(callback: () => void): () => void };
  /** A console warning, once per kind per list per mount (the mount decides). */
  warn(kind: string, message: string): void;
}

/** What a row must be scrolled past an edge before that edge fades (Q7; the chips and the phone's tools, D3). */
const CUE_THRESHOLD = 1;
/** What a pointer must move before a press on a chip is a drag and not a click (Q5). */
const DRAG_THRESHOLD = 4;
/** The previous chip's peek when the current one is scrolled in (Q7: about 46px). */
const PEEK = 46;
/** What a strip's full row needs, in rem, when the probe can't be read (an engine without layout). */
const WIDE_FALLBACK = 704;

function paddingRect(node: HTMLElement): { box: Rect; scale: number } {
  const rect = node.getBoundingClientRect();
  const scale = scaleOf(rect.width, node.offsetWidth);
  if (node.clientWidth === 0 && node.clientHeight === 0)
    return { box: { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom }, scale };
  const l = rect.left + node.clientLeft * scale;
  const t = rect.top + node.clientTop * scale;
  return { box: { l, t, r: l + node.clientWidth * scale, b: t + node.clientHeight * scale }, scale };
}

/** A clip's largest corner radius in px: 0 where the engine gives none; a percentage is of the smaller side. */
function radiusOf(node: HTMLElement, box: Rect): number {
  const style = getComputedStyle(node);
  let largest = 0;
  for (const corner of ["top-left", "top-right", "bottom-right", "bottom-left"]) {
    const value = style.getPropertyValue(`border-${corner}-radius`).trim().split(/\s+/)[0] ?? "";
    const parsed = Number.parseFloat(value);
    if (!Number.isFinite(parsed)) continue;
    largest = Math.max(largest, value.endsWith("%") ? (parsed / 100) * Math.min(box.r - box.l, box.b - box.t) : parsed);
  }
  return largest;
}

/**
 * The ancestors that clip the list (P12, F7): every one whose computed style clips, counted only once the list's
 * containing-block chain reaches it (`clippingChain`). Html is never one: its overflow is the viewport's.
 */
function clippingAncestors(host: HTMLElement): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  for (let node = host.parentElement; node && node !== document.documentElement; node = node.parentElement)
    nodes.push(node);
  const chain = nodes.map((node) => {
    const style = getComputedStyle(node);
    return {
      position: style.position,
      clips: clipsContent(node),
      containing: formsContainingBlock({
        transform: style.transform,
        filter: style.filter,
        perspective: style.perspective,
        contain: style.contain,
        willChange: style.willChange,
        backdropFilter: style.backdropFilter,
        translate: style.translate,
        rotate: style.rotate,
        scale: style.scale,
        containerType: style.containerType,
      }),
    };
  });
  return clippingChain(getComputedStyle(host).position, chain).flatMap((index) => nodes[index] ?? []);
}

export function attachStack(record: ListRecord, strings: Strings, handlers: ListHandlers, host: StackHost): void {
  record.detach?.();
  const list = record.element;
  const { info, items } = record;
  const childTag = list.tagName === "UL" || list.tagName === "OL" ? "li" : "div";
  const total = items.length;
  const canAct = handlers.actions;
  const ids = items.map(stackId);
  const full = info.max !== undefined && total >= info.max;
  const atMin = total <= info.min;
  const fullReason = format(strings.listFull, { max: info.max ?? 0, plural: info.plural });
  const touch = () => typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
  // The strip's view state (S1). `compact` is a guess until the first paint, which runs before attach returns; that
  // paint is this dressing's first layout, so it is no flip (`painted`).
  let currentId = host.current !== undefined && ids.includes(host.current) ? host.current : undefined;
  let toolsOpen = host.toolsOpen;
  let compact = touch();
  let painted = false;
  /** The chips' row size at the last paint that scrolled the current chip in (D1): a new size scrolls it in again. */
  let chipsSize: string | undefined;
  let roving: HTMLButtonElement | undefined;
  let swallow: string | undefined;
  const dressed: HTMLElement[] = [];
  const added: Element[] = [];
  const itemOf = (id: string | undefined) => items.find((item) => stackId(item) === id);

  addHostClass(list, "cms-list", "cms-list--stack");
  for (const item of items) {
    addHostClass(item.element, "cms-item");
    dressed.push(item.element);
  }

  // The frame, with the tag (inside, at its top inline end, P15) and the probe that resolves the lengths tokens hold.
  const tag = buildListTag(info, strings, total, false);
  const probe = element("span", { class: "cms-root cms-list__probe", "aria-hidden": "true" });
  const frame = element(childTag, { class: "cms-root cms-list__frame", "aria-hidden": "true", "data-undrawn": "" }, [
    tag,
    probe,
  ]);

  // ---------- The strip ----------
  const tagCopy = element("span", { class: "cms-visually-hidden", id: uniqueId("cms-list-tag") }, [
    tag.textContent ?? "",
  ]);
  const reasonId = uniqueId("cms-list-reason");
  const reason = element("span", { class: "cms-visually-hidden", id: reasonId }, [
    full && handlers.canAdd ? fullReason : "",
  ]);
  const chipsNode = element("div", { class: "cms-list__chips" });
  const chipsets = new Map<string, HTMLElement>();
  const chipOf = (id: string) => chipsets.get(id)?.querySelector<HTMLButtonElement>(".cms-list__chip") ?? null;
  const more = element(
    "button",
    { type: "button", class: "cms-btn cms-list__more", "aria-expanded": "false", tabindex: "-1" },
    [icon("more")],
  );
  more.addEventListener("click", () => {
    host.openTools();
    focusTool(undefined);
  });

  const buildChip = (item: ItemRecord, index: number): HTMLElement => {
    const id = stackId(item);
    const chip = element("button", { type: "button", class: "cms-btn cms-list__chip", "data-id": id, tabindex: "-1" }, [
      element("span", { class: "cms-list__chip-n" }, [String(index + 1)]),
      element("span", { class: "cms-list__chip-name" }, [itemName(record, item, strings)]),
    ]);
    chip.addEventListener("click", (event) => {
      const swallowed = swallow === id && event.detail !== 0;
      swallow = undefined;
      if (!swallowed) host.switchTo(id);
    });
    const set = element("span", { class: "cms-list__chipset", "data-id": id }, [chip]);
    chipsets.set(id, set);
    return set;
  };
  items.forEach((item, index) => chipsNode.append(buildChip(item, index)));

  const toolButton = (action: ItemAction, icons: IconName, word: string): HTMLButtonElement => {
    const node = element(
      "button",
      { type: "button", class: "cms-btn cms-list__tool", "data-action": action, tabindex: "-1" },
      [icon(icons), element("span", { class: "cms-list__tool-word" }, [word])],
    );
    node.addEventListener("click", () => {
      const item = itemOf(currentId);
      if (item) handlers.act(item, action, node);
    });
    return node;
  };
  const tools: HTMLButtonElement[] = [];
  if (canAct) {
    if (info.order === "manual") {
      tools.push(toolButton("up", "earlier", strings.stackEarlier), toolButton("down", "later", strings.stackLater));
    }
    if (info.duplicate) tools.push(toolButton("duplicate", "duplicate", strings.stackDuplicate));
    tools.push(toolButton("remove", "remove", strings.stackRemove));
  }
  const toolsNode = element("div", { class: "cms-list__tools", role: "group" }, tools);
  const close = element(
    "button",
    {
      type: "button",
      class: "cms-btn cms-list__close",
      "aria-label": strings.stackCloseActions,
      tabindex: "-1",
    },
    [icon("close")],
  );
  close.addEventListener("click", () => {
    host.closeTools();
    more.focus();
  });

  record.addButton = undefined;
  record.undoButton = undefined;
  let add: HTMLButtonElement | undefined;
  let undo: HTMLButtonElement | undefined;
  if (canAct && handlers.canAdd) {
    add = element("button", {
      type: "button",
      class: "cms-btn cms-list__add-button",
      "aria-disabled": full ? "true" : undefined,
      "aria-describedby": full ? `${tagCopy.id} ${reasonId}` : tagCopy.id,
      "data-reason": full ? fullReason : undefined,
      tabindex: "-1",
    });
    add.append(icon("add"), format(strings.listAdd, { noun: info.noun }));
    add.addEventListener("click", () => handlers.add());
    record.addButton = add;
  }
  if (canAct) {
    undo = element(
      "button",
      { type: "button", class: "cms-btn cms-list__undo", hidden: !handlers.canUndo, tabindex: "-1" },
      [strings.undo],
    );
    undo.addEventListener("click", () => handlers.undo());
    record.undoButton = undo;
  }

  // The strip is a plain, role-less child of the host list (an `li` in a `ul`/`ol`, like the plain list's Add row), so the
  // list keeps only list items (axe `list`, review round 5 finding 1). The toolbar, its name and its keys are inside it.
  const toolbar = element(
    "div",
    { role: "toolbar", "aria-label": format(strings.stackStrip, { label: info.label }) },
    // Close before the tools: it sits at the start of the open row (T1), first in Tab and arrow order.
    [chipsNode, add, undo, close, toolsNode, tagCopy, reason],
  );
  const strip: HTMLElement = element(childTag, { class: "cms-root cms-list__index", "data-undrawn": "" }, [toolbar]);
  list.append(frame, strip);
  added.push(frame, strip);

  // ---------- The strip's state, derived (S2, S4, S5) ----------
  const hasItem = () => canAct && currentId !== undefined;
  // Open only on the phone's row (D1): a wide strip has no open state, whatever the core holds for another copy.
  const isOpen = () => toolsOpen && compact && hasItem();
  // A button a Tab stop or an arrow key may reach now, from the state alone, never from layout: the phone hides the tools
  // until the more button opens them, and shows the more button only there. Undo's `hidden` is the mount's (offered).
  const reachable = (node: HTMLButtonElement): boolean => {
    if (!strip.contains(node)) return false;
    const open = isOpen();
    if (node === more) return compact && !open && hasItem();
    if (node === close) return compact && open;
    if (tools.includes(node)) return hasItem() && (!compact || open);
    if (node.hidden) return false;
    // The chips, Add and Undo: the chip row, which the open tools replace.
    return !(compact && open);
  };
  const buttons = () => [...strip.querySelectorAll<HTMLButtonElement>("button")];
  strip.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    roving = event.target;
    render();
  });

  /** `id`'s chip (the current one by default) when reachable, else the current chip, else the first reachable button. */
  function focusChip(id: string | undefined = currentId): void {
    const wanted = id === undefined ? null : chipOf(id);
    const current = currentId === undefined ? null : chipOf(currentId);
    const target = [wanted, current].find((node) => node !== null && reachable(node)) ?? buttons().find(reachable);
    target?.focus();
  }

  function focusTool(preferred: ItemAction | undefined): void {
    const enabled = [...toolsNode.querySelectorAll<HTMLButtonElement>("button[data-action]")].filter(
      (node) => node.getAttribute("aria-disabled") !== "true" && reachable(node),
    );
    const opposite = preferred === "up" ? "down" : preferred === "down" ? "up" : undefined;
    const target =
      enabled.find((node) => node.dataset.action === preferred) ??
      enabled.find((node) => node.dataset.action === opposite) ??
      enabled[0];
    if (target) target.focus();
    else focusChip();
  }

  toolbar.addEventListener("keydown", (event) => {
    // S6: a key pressed in the strip means the next click is the keyboard's, never a drag's.
    swallow = undefined;
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) return;
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      host.closeTools();
      more.focus();
      return;
    }
    if (event.key === "Enter" && target.classList.contains("cms-list__chip") && target.dataset.id === currentId) {
      const item = itemOf(currentId);
      if (item) {
        event.preventDefault();
        host.focusFirstField(item);
      }
      return;
    }
    const reach = buttons().filter(reachable);
    const at = reach.indexOf(target);
    const rtl = getComputedStyle(strip).direction === "rtl";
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

  // ---------- render(): the strip's one writer (S1) ----------
  const write = (node: Element, name: string, value: string | undefined) => {
    if (value === undefined) {
      if (node.hasAttribute(name)) node.removeAttribute(name);
    } else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  };
  const flag = (node: Element, name: string, on: boolean) => write(node, name, on ? "" : undefined);
  const renderChips = () => {
    items.forEach((item, index) => {
      const id = stackId(item);
      const chip = chipOf(id);
      if (!chip) return;
      const name = itemName(record, item, strings);
      const nameNode = chip.querySelector(".cms-list__chip-name");
      if (nameNode && nameNode.textContent !== name) nameNode.textContent = name;
      const number = chip.querySelector(".cms-list__chip-n");
      if (number && number.textContent !== String(index + 1)) number.textContent = String(index + 1);
      write(chip, "aria-current", id === currentId ? "true" : undefined);
    });
    // The more button sits by the current chip; with none current it leaves the strip.
    const set = currentId === undefined ? undefined : chipsets.get(currentId);
    if (set && more.parentElement !== set) set.append(more);
    if (!set && more.isConnected) more.remove();
  };
  const renderTools = () => {
    const item = itemOf(currentId);
    if (!item) return;
    const index = items.indexOf(item);
    const name = itemName(record, item, strings);
    const placement = { item: name, position: index + 1, count: total };
    write(toolsNode, "aria-label", format(strings.itemToolbar, placement));
    write(more, "aria-label", format(strings.itemActions, placement));
    const set = (node: HTMLButtonElement | undefined, label: string, inert: boolean, why?: string) => {
      if (!node) return;
      write(node, "aria-label", label);
      write(node, "aria-disabled", inert ? "true" : undefined);
      write(node, "data-reason", inert ? (why ?? "") : undefined);
    };
    const tool = (action: ItemAction) => tools.find((node) => node.dataset.action === action);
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
  function render(): void {
    const open = isOpen();
    flag(strip, "data-compact", compact);
    flag(strip, "data-tools-open", open);
    flag(strip, "data-empty", currentId === undefined);
    write(more, "aria-expanded", String(open));
    // Parts not offered (S4, S5): no more button, tools or Close without a current item on a list that can act.
    flag(more, "hidden", !hasItem());
    flag(toolsNode, "hidden", !hasItem());
    flag(close, "hidden", !hasItem());
    renderChips();
    renderTools();
    // S3: exactly one Tab stop, on a button reachable now.
    if (roving === undefined || !reachable(roving)) {
      const chip = currentId === undefined ? null : chipOf(currentId);
      roving = (chip && reachable(chip) ? chip : undefined) ?? buttons().find(reachable);
    }
    for (const node of buttons()) write(node, "tabindex", node === roving ? "0" : "-1");
  }

  // ---------- Showing an item ----------
  const hostHides = (item: ItemRecord) => {
    const style = getComputedStyle(item.element);
    const hidden =
      style.visibility === "hidden" ||
      Number.parseFloat(style.opacity) === 0 ||
      style.pointerEvents === "none" ||
      item.element.closest("[inert], [aria-hidden='true']") !== null;
    if (hidden)
      host.warn(
        "host-hides",
        `${record.id}: the current item is hidden by the host (visibility, opacity, pointer-events, inert or aria-hidden). While editing, render every item paintable and not inert; the chrome hides the ones that aren't current. See docs/chrome.md → Lists.`,
      );
  };
  const revealChip = (always: boolean) => {
    const chip = currentId === undefined ? undefined : chipOf(currentId);
    if (!chip) return;
    const rtl = getComputedStyle(strip).direction === "rtl";
    const c = chip.getBoundingClientRect();
    const s = chipsNode.getBoundingClientRect();
    const chipBox = { l: c.left, t: c.top, r: c.right, b: c.bottom };
    const scrollerBox = { l: s.left, t: s.top, r: s.right, b: s.bottom };
    const outside = rtl
      ? chipBox.r > scrollerBox.r - PEEK || chipBox.l < scrollerBox.l
      : chipBox.l < scrollerBox.l + PEEK || chipBox.r > scrollerBox.r;
    if (always || outside) chipsNode.scrollLeft += scrollDelta(chipBox, scrollerBox, PEEK, rtl);
  };
  const show = (id: string | undefined) => {
    currentId = id !== undefined && ids.includes(id) ? id : undefined;
    for (const item of items) {
      if (stackId(item) === currentId) addHostClass(item.element, "cms-item--current");
      else removeHostClass(item.element, "cms-item--current");
    }
    render();
    revealChip(false);
    const item = itemOf(currentId);
    if (item) hostHides(item);
    schedule();
  };

  // ---------- The painter ----------
  const fieldBoxes = (): Rect[] =>
    [...list.querySelectorAll<HTMLElement>("[data-edit-field]")]
      .filter((node) => node.closest(".cms-item") !== null && !node.closest(".cms-root"))
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => ({ l: box.left, t: box.top, r: box.right, b: box.bottom }));
  const px = (value: number) => `${Math.round(value * 100) / 100}px`;
  /** The layout this paint found. A change since this dressing's last paint is a flip: the core closes the tools (D1). */
  const layout = (next: boolean) => {
    const flipped = painted && next !== compact;
    compact = next;
    painted = true;
    if (flipped) host.flip();
    render();
  };
  /** Which edges of a row that scrolls have its fade (Q7): the chips, and the phone's open tools (D3). */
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
  // Every paint ends in `render()` (names re-read, F9; `compact` may have flipped, S1), before the strip's size is read.
  const paint = () => {
    const origin = paddingRect(list);
    const k = origin.scale;
    const style = getComputedStyle(probe);
    const pad = computedPixels(style, "left", FRAME_PAD) * k;
    const gap = computedPixels(style, "height", FRAME_PAD) * k;
    const side = (name: string) => Math.max(computedPixels(style, `padding-${name}`, 0) * k, gap);
    const clips: Clip[] = clippingAncestors(list).map((node) => {
      const { box } = paddingRect(node);
      return { box, pad, radius: radiusOf(node, box) * k };
    });
    const bar = host.bar.box();
    const placed = frameArea({
      list: origin.box,
      // A list that clips (`overflow: hidden; border-radius` on the `ul`) cuts the frame's halo like an ancestor would.
      own: clipsContent(list) ? { pad, radius: radiusOf(list, origin.box) * k } : undefined,
      clips,
      viewport: { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight },
      margin: { l: side("left"), t: side("top"), r: side("right"), b: side("bottom") },
      gap,
      bar,
    });
    if (!placed) {
      // Nothing drawn, nothing measured: the last layout stands, so this is never a flip (D1, review round 4 finding 2).
      render();
      frame.setAttribute("data-undrawn", "");
      strip.setAttribute("data-undrawn", "");
      return;
    }
    frame.removeAttribute("data-undrawn");
    strip.removeAttribute("data-undrawn");
    const { area, home } = placed;
    const local = (value: number, from: number) => px((value - from) / k);
    frame.style.setProperty("--cms-stack-left", local(area.l, origin.box.l));
    frame.style.setProperty("--cms-stack-top", local(area.t, origin.box.t));
    frame.style.setProperty("--cms-stack-width", px((area.r - area.l) / k));
    frame.style.setProperty("--cms-stack-height", px((area.b - area.t) / k));
    const wide = computedPixels(style, "min-width", WIDE_FALLBACK) * k;
    layout(isCompact(area.r - area.l, wide, touch()));
    strip.style.setProperty("--cms-strip-max", px(Math.max(area.r - area.l - 2 * gap, 0) / k));
    const size = strip.getBoundingClientRect();
    const tagHeight = tag.getBoundingClientRect().height;
    const at = (dock: Dock) =>
      placeStrip({ area, home, strip: { w: size.width, h: size.height }, gap, dock, topClear: tagHeight });
    const bottom = at("bottom");
    const top = at("top");
    const box = (placement: typeof bottom): Rect => ({
      l: placement.left,
      t: placement.top,
      r: placement.left + size.width,
      b: placement.top + size.height,
    });
    const dock = chooseDock(box(bottom), box(top), fieldBoxes());
    const place = dock === "top" ? top : bottom;
    strip.style.setProperty("--cms-strip-left", local(place.left, origin.box.l));
    strip.style.setProperty("--cms-strip-top", local(place.top, origin.box.t));
    strip.setAttribute("data-dock", dock);
    // D1, Q7: once this paint has sized the strip, a chips' row of a new size (this dressing's first paint, the more
    // button moved, a name changed) scrolls the current chip in, the previous one peeking. One of the same size keeps
    // the editor's own scroll.
    const rowSize = `${chipsNode.clientWidth} ${chipsNode.scrollWidth}`;
    if (rowSize !== chipsSize) {
      chipsSize = rowSize;
      revealChip(true);
    }
    // The fade shows only at an edge that is scrolled (Q7), in physical terms: the gradient is.
    const rtl = getComputedStyle(strip).direction === "rtl";
    cue(chipsNode, rtl);
    cue(toolsNode, rtl);
  };
  let frameRequest: number | undefined;
  const schedule = () => {
    if (frameRequest !== undefined) return;
    frameRequest = requestAnimationFrame(() => {
      frameRequest = undefined;
      paint();
    });
  };
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
  observer?.observe(list);
  // The strip's own width changes with its contents (the tools open or closed, Undo shown, a name): it is centred
  // again. A paint writes no length the strip's size depends on (only where it sits, and a max-width read from the
  // frame), so this settles after one extra paint.
  observer?.observe(strip);
  for (const node of clippingAncestors(list)) observer?.observe(node);
  // Any scroll in the document moves the window's view of the list (P14); the chips' own scroll is one of them.
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  const releaseBar = host.bar.subscribe(schedule);

  // ---------- Dragging a chip (mouse and pen, Q5) ----------
  let endDrag: ((outcome: "drop" | "cancel") => void) | undefined;
  const orderChips = () => {
    for (const item of items) {
      const set = chipsets.get(stackId(item));
      if (set) chipsNode.append(set);
    }
  };
  if (canAct && info.order === "manual") {
    // Q5, review round 5 finding 2: a browser settles a press's pan when the press begins, before any listener runs,
    // so a pen's chips lose their sideways pan (`data-pen`, chrome.css) ahead of its press: from its hover, or for a
    // pen that doesn't hover, from its first press on (that first stroke may still pan). A pen seen hovering gives the
    // pan back when it leaves the row; a finger's press gives it back at once (it has no chip drag, so it scrolls the
    // row). Bound: one attribute and one boolean on the chips' row, no timer; they go with the strip.
    let penHovers = false;
    const pen = (event: PointerEvent) => {
      if (event.pointerType === "pen") {
        if (event.type === "pointerover") penHovers = event.buttons === 0;
        flag(chipsNode, "data-pen", true);
      } else if (event.pointerType === "touch") {
        penHovers = false;
        flag(chipsNode, "data-pen", false);
      }
    };
    chipsNode.addEventListener("pointerover", pen);
    chipsNode.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "pen" && penHovers) flag(chipsNode, "data-pen", false);
    });
    chipsNode.addEventListener("pointerdown", (event) => {
      pen(event);
      swallow = undefined;
      // Only a press on the chip itself: the chipset also holds the current chip's more button (Q5).
      const chip = (event.target as Element).closest(".cms-list__chip")?.closest<HTMLElement>(".cms-list__chipset");
      if (!chip || event.pointerType === "touch" || event.button !== 0 || endDrag) return;
      const item = itemOf(chip.dataset.id);
      if (!item) return;
      const pointer = event.pointerId;
      const from = { x: event.clientX, y: event.clientY };
      let dragging = false;
      const ours = (other: PointerEvent) => other.pointerId === pointer;
      const onMove = (move: PointerEvent) => {
        if (!ours(move)) return;
        if (!dragging) {
          if (Math.hypot(move.clientX - from.x, move.clientY - from.y) < DRAG_THRESHOLD) return;
          if (!handlers.dragStart()) {
            endDrag?.("cancel");
            return;
          }
          dragging = true;
          chip.setAttribute("data-dragging", "");
        }
        const rtl = getComputedStyle(strip).direction === "rtl";
        const others = [...chipsNode.children].filter((node) => node !== chip) as HTMLElement[];
        const before = others.find((node) => {
          const box = node.getBoundingClientRect();
          const middle = (box.left + box.right) / 2;
          return rtl ? move.clientX > middle : move.clientX < middle;
        });
        if (before) {
          if (chip.nextElementSibling !== before) chipsNode.insertBefore(chip, before);
        } else if (chipsNode.lastElementChild !== chip) chipsNode.append(chip);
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
      endDrag = (outcome) => {
        endDrag = undefined;
        document.removeEventListener("pointermove", onMove, true);
        document.removeEventListener("pointerup", onUp, true);
        document.removeEventListener("pointercancel", onCancel, true);
        document.removeEventListener("keydown", onKey, true);
        chip.removeAttribute("data-dragging");
        if (!dragging) return;
        // S6: the pointer click that follows this release on the chip is the drag's, not a choice. Escape and a
        // pointercancel end the drag with no release of it, so they swallow nothing.
        if (outcome === "drop") swallow = stackId(item);
        const order = [...chipsNode.children].map((node) => (node as HTMLElement).dataset.id ?? "");
        const to = order.indexOf(stackId(item));
        const was = ids.indexOf(stackId(item));
        const neighbour = to > 0 ? order[to - 1] : order[1];
        const place: DropPlace | undefined =
          neighbour === undefined ? undefined : to > 0 ? { after: neighbour } : { before: neighbour };
        if (outcome === "cancel" || to === was || !place || !list.isConnected) {
          orderChips();
          return;
        }
        // Nothing of the host's moves in a stack drag: there is nothing to put back.
        const restore = () => {
          if (list.isConnected) orderChips();
        };
        void handlers
          .drop(item, place, () => true)
          .then((written) => {
            if (!written) restore();
          }, restore);
      };
    });
  }

  record.paint = paint;
  record.dragging = () => endDrag !== undefined;
  record.stack = {
    show,
    setToolsOpen: (open) => {
      toolsOpen = open;
      render();
    },
    // Names, and what the strip offers (the mount shows or hides Undo), are read again.
    refreshNames: render,
    // `preferred`'s tool, the opposite at an end, else (and with no preference) the current chip, else the first
    // reachable button (StackLive, F3, S7). A `preferred` the strip has no tool for (the grip, after a chip drag) is the
    // same control: `chip`'s own chip, when reachable.
    focusStrip: (preferred, chip) => {
      if (preferred !== undefined && tools.some((node) => node.dataset.action === preferred)) focusTool(preferred);
      else if (preferred !== undefined && chip !== undefined) focusChip(chip);
      else focusChip();
    },
  };

  show(currentId);
  // The first paint sizes the strip, then scrolls the current chip in (D1: no scroll offset is kept across a rebuild).
  paint();

  record.detach = () => {
    endDrag?.("cancel");
    observer?.disconnect();
    document.removeEventListener("scroll", schedule, { capture: true });
    window.removeEventListener("resize", schedule);
    releaseBar();
    if (frameRequest !== undefined) cancelAnimationFrame(frameRequest);
    for (const node of added) node.remove();
    for (const node of dressed) removeHostClass(node, "cms-item", "cms-item--current");
    removeHostClass(list, "cms-list", "cms-list--stack");
    record.detach = undefined;
    record.addButton = undefined;
    record.undoButton = undefined;
    record.stack = undefined;
    record.paint = () => undefined;
    record.dragging = () => false;
  };
}
