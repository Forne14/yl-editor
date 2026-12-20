// A stacked keyed list's chrome in the host list (#83, D7): one frame on the list's box with its tag, the skip button
// (B4, B21), and the host's items shown one at a time. The slide index (chips, Add, tools) is a row in the editing
// bar (list-stack-row.ts), never a node of the host list. The rules are list-stack-core.ts's; this file reads the list's
// radius, hands it to the frame, and takes it all back out. It borrows the host's elements as lists.ts does: classes and
// `.cms-root` children only, lengths only through custom properties (CSP-safe), `detach` gives every one back.
//
// Invariants of the area:
// - What is dressed is decided from the markup (`data-edit-list-layout="stack"`), never from layout. Layout decides
//   nothing here: the frame's place is CSS over the list's own box. The mount attaches one copy per `docKey:path`, the
//   first in markup order (D9); another copy never reaches this file.
// - Host markup. On the list: `cms-list cms-list--stack`; on each item: `cms-item cms-item--stacked`, and
//   `cms-item--current` on the current one: the first item whose id is current, and only it (F5, review round 10
//   finding 3). A later item with the same `_key` is never current: no choice can name it apart, so it stays hidden. `cms-item--stacked` is the one hook chrome.css's stack rules select items
//   by (review round 8 finding 1): a list nested in a slide is matched by its own rules only, never through a
//   descendant combinator from the stack. A list item's field rules skip a stacked item's fields with plain
//   zero-specificity selectors (`.cms-item:not(.cms-item--stacked) .cms-field`, F2), no @scope (review round 9
//   finding 1). Children added, appended last: the frame (with the tag, `aria-hidden`), then the skip button's plain
//   role-less `li`/`div` while the row would have a button (`skip(on)`, B21). It is the list's last child: a host
//   `:last-child` rule on items no longer matches the last item while editing (as with the frame). The frame carries
//   `data-chosen` (the ring, B2) while the bar's row shows this list. All of it comes off in `detach`, through
//   `addHostClass`/`removeHostClass` and `remove()`.
// - B10: the frame is the list's own padding box inset by max(--cms-list-pad, 0.3 × the list's own largest radius),
//   absolutely positioned in the list by CSS (chrome.css, stacked lists), so it scrolls with the page: nothing reads the
//   window, the safe area, the bar or any ancestor, and nothing listens to scroll. The one number written is
//   `--cms-stack-round` (`roundInset` of the list's computed corners, in the list's own px: no scale to divide out), on
//   the frame and the skip button, which CSS places at the frame's top inline start (`inset-inline-start`, so in RTL
//   it never sits on the tag at the inline end), inside its box (B21).
// - A frame with no area (the list smaller than twice its inset, or no box) draws nothing (`data-undrawn` on the frame
//   and the skip button), read from the frame's own client box after the property is written; read again when the
//   list resizes.
// - Paint order: the frame, its halo and its tag above every item whatever the host's z-index (chrome.css, stacked
//   lists). The frame takes no pointer.
// - E2, E6 (host-shows): at each show after the first, and at `detach` (Done, before the classes come off), the items
//   that were hidden at the previous event and still are, and not yet read clean, are read for a descendant whose
//   computed visibility is `visible` (host CSS such as Tailwind's `visible`). Reading one event late lets a host's
//   fade finish: no promise, timer or animation is waited on. The first show reads nothing. Reads only: nothing is
//   written to host markup for it. One warning per list per mount: after it (`host.warned`, which outlives this
//   attach), nothing is read. Claim: `hiddenBefore` holds the items hidden at the last event; `clean` the items read
//   clean and hidden since. Release: an item leaves `clean` when it is current again; both go with `detach`. Bound:
//   each item's descendants are read at most once per stretch it stays hidden, one computed style each. Chrome nodes
//   (`.cms-root`) are skipped. Known limit: a switch or Done within a fade's duration can miss the warning, or warn
//   about a descendant still fading (console only).
// - B4, B22: the skip button remembers the field focus came from (`relatedTarget` of its focus, when inside the list)
//   and hands it to the mount on Enter, which holds it as the row's return target.
// - Bounds, per list: one ResizeObserver on the list (a percentage radius follows its box; a host radius that changes
//   with a breakpoint comes with a resize), painting in its callback, no frame request. `detach` releases it and every
//   node and class, and runs at most once per attach.
import { addHostClass, element, removeHostClass } from "./dom.ts";
import { buildListTag, type ItemRecord, type ListHandlers, type ListRecord } from "./lists.ts";
import { roundInset } from "./list-stack-core.ts";
import { format, type Strings } from "./strings.ts";

/** What names an item in the stack: its `_key`, or its path when it has none (F5). */
export const stackId = (item: ItemRecord): string => item.itemKey ?? item.path;

/** What the mount hands the shell for one stacked list. */
export interface StackHost {
  /** Where the core stands at attach: the current item. */
  current: string | undefined;
  /** B4: Enter on the skip button. `from`: the element focus came to it from, inside the list. */
  toRow(from: HTMLElement | undefined): void;
  /** A console warning, once per kind per list per mount (the mount decides). */
  warn(kind: string, message: string): void;
  /** Whether a warning of this kind was already given for this list in this mount. */
  warned(kind: string): boolean;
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
    addHostClass(item.element, "cms-item", "cms-item--stacked");
    dressed.push(item.element);
  }

  // The frame, with the tag inside, at its top inline end (P15).
  const tag = buildListTag(info, strings, items.length, false);
  const frame = element(childTag, { class: "cms-root cms-list__frame", "aria-hidden": "true", "data-undrawn": "" }, [
    tag,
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
  // E2: a descendant of a hidden item with its own `visibility: visible` paints over the current item. Read only, never
  // fixed (no `inert`, no `content-visibility`). E6: read one event late, so a host's fade has had time to end.
  let hiddenBefore = new Set<ItemRecord>();
  const clean = new Set<ItemRecord>();
  /** Reads the items hidden at the last event and still hidden (`current` isn't one), then remembers what is hidden now. */
  const hostShows = (current: ItemRecord | undefined) => {
    if (current) clean.delete(current);
    const hidden = new Set(items.filter((each) => each !== current));
    for (const each of hiddenBefore) {
      if (host.warned("host-shows")) break;
      if (!hidden.has(each) || clean.has(each)) continue;
      // Still fading (or not hidden by the chrome's rule): read at a later event.
      if (getComputedStyle(each.element).visibility !== "hidden") continue;
      const shows = [...each.element.querySelectorAll("*")].some(
        (node) => !node.closest(".cms-root") && getComputedStyle(node).visibility === "visible",
      );
      if (!shows) {
        clean.add(each);
        continue;
      }
      host.warn(
        "host-shows",
        `${record.id}: an item that isn't current has a descendant with visibility: visible, which paints over the current item and takes clicks and focus. While editing, don't force visibility on an item's descendants. See docs/chrome.md → Lists.`,
      );
    }
    hiddenBefore = hidden;
  };
  const show = (id: string | undefined) => {
    currentId = id !== undefined && ids.includes(id) ? id : undefined;
    // F5: the first item with the id, only: a duplicate `_key` after it stays hidden.
    const item = itemOf(currentId);
    for (const each of items) {
      if (each === item) addHostClass(each.element, "cms-item--current");
      else removeHostClass(each.element, "cms-item--current");
    }
    if (item) hostHides(item);
    hostShows(item);
  };

  // ---------- The painter (B10: the radius share of the inset; CSS does the rest) ----------
  const paint = () => {
    const style = getComputedStyle(list);
    const corners = ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) =>
      style.getPropertyValue(`border-${corner}-radius`),
    );
    const round = `${Math.round(roundInset(corners, list.offsetWidth, list.offsetHeight) * 100) / 100}px`;
    for (const node of [frame, skip]) node.style.setProperty("--cms-stack-round", round);
    const drawn = frame.clientWidth > 0 && frame.clientHeight > 0;
    for (const node of [frame, skip]) {
      if (drawn) node.removeAttribute("data-undrawn");
      else node.setAttribute("data-undrawn", "");
    }
  };
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => paint());
  observer?.observe(list);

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
    // E6: Done reads the items hidden at the last show, before the classes that hide them come off.
    hostShows(itemOf(currentId));
    hiddenBefore.clear();
    clean.clear();
    observer?.disconnect();
    frame.remove();
    skip.remove();
    for (const node of dressed) removeHostClass(node, "cms-item", "cms-item--stacked", "cms-item--current");
    removeHostClass(list, "cms-list", "cms-list--stack");
    record.detach = undefined;
    record.stack = undefined;
    record.paint = () => undefined;
    record.dragging = () => false;
  };
}
