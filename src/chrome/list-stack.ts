// A stacked keyed list's chrome in the host list (#83, D7): one frame on the list's box with its tag, the skip button
// (B4, B21), and the host's items shown one at a time. The slide index (chips, Add, Undo, tools) is a row in the editing
// bar (list-stack-row.ts), never a node of the host list. The rules are list-stack-core.ts's; this file reads the page's
// boxes, draws the frame, and takes it all back out. It borrows the host's elements as lists.ts does: classes and
// `.cms-root` children only, positions only through custom properties (CSP-safe), `detach` gives every one back.
//
// Invariants of the area:
// - What is dressed is decided from the markup (`data-edit-list-layout="stack"`), never from layout. Layout decides only
//   where the frame (and the skip button inside its box) is drawn (`frameArea`).
// - Host markup. On the list: `cms-list cms-list--stack`; on each item: `cms-item`, and `cms-item--current` on the
//   current one. Children added, appended last: the frame (with the tag and a probe, `aria-hidden`), then the skip
//   button's plain role-less `li`/`div` while the row would have a button (`skip(on)`, B21). It is the list's last
//   child: a host `:last-child` rule on items no longer matches the last item while editing (as with the frame).
//   The frame carries `data-chosen` (the ring, B2) while the bar's row shows this list. All of it comes off in
//   `detach`, through `addHostClass`/`removeHostClass` and `remove()`.
// - Geometry is read from rendered boxes only, the list's and the window's (its client box,
//   `documentElement.clientWidth`/`clientHeight`, which a classic scrollbar is not part of; `innerWidth`/`innerHeight`
//   only where the engine gives the root no box, review round 6 finding 2): the list's padding box through
//   `clientLeft`/`clientWidth`, its own scale divided out (`scaleOf`), its own radius, and lengths a custom property
//   would leave unresolved (the pad, the gap, the safe area) from a probe element whose real properties the browser
//   resolves. A box with no area draws nothing (`data-undrawn`), read again next paint.
// - D4: the frame is drawn inside the list's own box (`frameArea`), whatever its ancestors clip: no ancestor is read or
//   observed. The window less its safe area and the bar is cut to once, in `frameArea`. All is read again each paint.
//   The skip button takes the frame's top-left from the same paint (B21: inside the frame's box, never in flow).
// - Paint order: the frame, its halo and its tag above every item whatever the host's z-index (chrome.css, stacked
//   lists). The frame takes no pointer.
// - B4, B22: the skip button remembers the field focus came from (`relatedTarget` of its focus, when inside the list)
//   and hands it to the mount on Enter, which holds it as the row's return target.
// - One paint per animation frame (`schedule`). Bounds, per list: one ResizeObserver (the list, D4: no ancestor), one
//   capture scroll listener on the document, one window resize listener, one subscription to the bar's box (the mount
//   owns the bar and reads it once, F8). `detach` releases all four, the frame request and every node and class, and
//   runs at most once per attach.
import { addHostClass, element, removeHostClass } from "./dom.ts";
import {
  buildListTag,
  computedPixels,
  FRAME_PAD,
  type ItemRecord,
  type ListHandlers,
  type ListRecord,
} from "./lists.ts";
import { frameArea, scaleOf, type Rect } from "./list-stack-core.ts";
import { format, type Strings } from "./strings.ts";

/** What names an item in the stack: its `_key`, or its path when it has none (F5). */
export const stackId = (item: ItemRecord): string => item.itemKey ?? item.path;

/** What the mount hands the shell for one stacked list. */
export interface StackHost {
  /** Where the core stands at attach: the current item. */
  current: string | undefined;
  /** B4: Enter on the skip button. `from`: the element focus came to it from, inside the list. */
  toRow(from: HTMLElement | undefined): void;
  /** The bar's box, read once by the mount; `subscribe` returns what releases the subscription. */
  bar: { box(): Rect | undefined; subscribe(callback: () => void): () => void };
  /** A console warning, once per kind per list per mount (the mount decides). */
  warn(kind: string, message: string): void;
}

function paddingRect(node: HTMLElement): { box: Rect; scale: number } {
  const rect = node.getBoundingClientRect();
  const scale = scaleOf(rect.width, node.offsetWidth);
  if (node.clientWidth === 0 && node.clientHeight === 0)
    return { box: { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom }, scale };
  const l = rect.left + node.clientLeft * scale;
  const t = rect.top + node.clientTop * scale;
  return { box: { l, t, r: l + node.clientWidth * scale, b: t + node.clientHeight * scale }, scale };
}

/** The list's largest corner radius in px (P13, D4): 0 where the engine gives none; a percentage is of the smaller side. */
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

export function attachStack(record: ListRecord, strings: Strings, handlers: ListHandlers, host: StackHost): void {
  record.detach?.();
  const list = record.element;
  const { info, items } = record;
  const childTag = list.tagName === "UL" || list.tagName === "OL" ? "li" : "div";
  const ids = items.map(stackId);
  let currentId = host.current !== undefined && ids.includes(host.current) ? host.current : undefined;
  const dressed: HTMLElement[] = [];
  const itemOf = (id: string | undefined) => items.find((item) => stackId(item) === id);

  addHostClass(list, "cms-list", "cms-list--stack");
  for (const item of items) {
    addHostClass(item.element, "cms-item");
    dressed.push(item.element);
  }

  // The frame, with the tag (inside, at its top inline end, P15) and the probe that resolves the lengths tokens hold.
  const tag = buildListTag(info, strings, items.length, false);
  const probe = element("span", { class: "cms-root cms-list__probe", "aria-hidden": "true" });
  const frame = element(childTag, { class: "cms-root cms-list__frame", "aria-hidden": "true", "data-undrawn": "" }, [
    tag,
    probe,
  ]);
  list.append(frame);

  // ---------- The skip button (B4, B21, B22) ----------
  // A plain, role-less child of the host list, like the frame, so a `ul`/`ol` holds only list items (axe `list`).
  const skipButton = element("button", { type: "button", class: "cms-btn" }, [
    format(strings.stackSkip, { noun: info.noun }),
  ]);
  const skip = element(childTag, { class: "cms-root", "data-skip": "", "data-undrawn": "" }, [skipButton]);
  let cameFrom: HTMLElement | undefined;
  skipButton.addEventListener("focus", (event) => {
    const from = (event as FocusEvent).relatedTarget;
    cameFrom = from instanceof HTMLElement && list.contains(from) && !skip.contains(from) ? from : undefined;
  });
  skipButton.addEventListener("click", () => host.toRow(cameFrom));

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
  const show = (id: string | undefined) => {
    currentId = id !== undefined && ids.includes(id) ? id : undefined;
    for (const item of items) {
      if (stackId(item) === currentId) addHostClass(item.element, "cms-item--current");
      else removeHostClass(item.element, "cms-item--current");
    }
    const item = itemOf(currentId);
    if (item) hostHides(item);
    schedule();
  };

  // ---------- The painter (the frame, and the skip button inside its box) ----------
  const px = (value: number) => `${Math.round(value * 100) / 100}px`;
  const paint = () => {
    const origin = paddingRect(list);
    const k = origin.scale;
    const style = getComputedStyle(probe);
    const pad = computedPixels(style, "left", FRAME_PAD) * k;
    const gap = computedPixels(style, "height", FRAME_PAD) * k;
    const side = (name: string) => Math.max(computedPixels(style, `padding-${name}`, 0) * k, gap);
    const placed = frameArea({
      list: origin.box,
      pad,
      radius: radiusOf(list, origin.box) * k,
      // The window's client box: a classic scrollbar is not part of it (innerWidth/innerHeight count it). An engine
      // that gives the root no box (0) falls back to the inner size.
      viewport: {
        l: 0,
        t: 0,
        r: document.documentElement.clientWidth || window.innerWidth,
        b: document.documentElement.clientHeight || window.innerHeight,
      },
      margin: { l: side("left"), t: side("top"), r: side("right"), b: side("bottom") },
      gap,
      bar: host.bar.box(),
    });
    if (!placed) {
      frame.setAttribute("data-undrawn", "");
      skip.setAttribute("data-undrawn", "");
      return;
    }
    frame.removeAttribute("data-undrawn");
    skip.removeAttribute("data-undrawn");
    const { area } = placed;
    const local = (value: number, from: number) => px((value - from) / k);
    for (const node of [frame, skip]) {
      node.style.setProperty("--cms-stack-left", local(area.l, origin.box.l));
      node.style.setProperty("--cms-stack-top", local(area.t, origin.box.t));
    }
    frame.style.setProperty("--cms-stack-width", px((area.r - area.l) / k));
    frame.style.setProperty("--cms-stack-height", px((area.b - area.t) / k));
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
  // Any scroll in the document moves the window's view of the list (P14).
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  const releaseBar = host.bar.subscribe(schedule);

  record.paint = paint;
  // A chip drag runs in the bar's row; the mount asks the row (B16).
  record.dragging = () => false;
  record.addButton = undefined;
  record.undoButton = undefined;
  record.stack = {
    show,
    ring: (on) => {
      if (on) frame.setAttribute("data-chosen", "");
      else frame.removeAttribute("data-chosen");
    },
    skip: (on) => {
      if (on && !skip.isConnected) list.append(skip);
      else if (!on && skip.isConnected) skip.remove();
    },
    canAct: handlers.actions,
    canAdd: handlers.canAdd,
  };

  show(currentId);
  paint();

  record.detach = () => {
    observer?.disconnect();
    document.removeEventListener("scroll", schedule, { capture: true });
    window.removeEventListener("resize", schedule);
    releaseBar();
    if (frameRequest !== undefined) cancelAnimationFrame(frameRequest);
    frame.remove();
    skip.remove();
    for (const node of dressed) removeHostClass(node, "cms-item", "cms-item--current");
    removeHostClass(list, "cms-list", "cms-list--stack");
    record.detach = undefined;
    record.stack = undefined;
    record.paint = () => undefined;
    record.dragging = () => false;
  };
}
