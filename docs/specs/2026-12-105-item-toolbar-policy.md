# #105 item toolbar: build policy (ruled 2026-12-30)

Ticket: #105 (an item's toolbar can be reached by pointer, and only one shows at a time). Approved prototype:
`docs/specs/artefacts/2026-12-105-item-toolbar.html`. Picks: path **D**, the **hovered item wins**, **Escape hides** a
toolbar hover brought up, and the page's rules as written. Code reviews take every **ruled** line as settled.

Gate question: does anything finish later, or get shared? **Yes.** Later: one 300 ms timer. Shared: the pointer's place,
the focus and one attribute, read for every dressed list of the mount.

## Shape

- `src/chrome/item-tools-core.ts`: the rules, pure, `(state, event) → { state, effects }`; ids, points and rects in, no
  DOM, timer or clock. `src/chrome/item-tools.ts`: the shell, **one per mount**. Lists hand it their cells.
- **Replaced:** `chrome.css` no longer decides who is active from `:hover` and `:focus-within`. The shell writes
  `data-cms-active` on at most one item; CSS shows its toolbar, its tint and its stacking tier (z 2) from that alone.
  `[data-cms-open]` and `.cms-item--dragging` keep tier z 3.

## Ruled

Plan review 2026-12-30: 13 items, 0 false positives, folded in below (P1 to P13).

- **T1 One.** At most one item in the mount is active. The tint, the toolbar and tier z 2 always go together. Under
  `(hover: none)` the toolbar means the open one: a focused item there has the tint and its chip (P13).
- **T2 Order.** The active item is the first that exists of: the item being dragged; the open item (only under
  `(hover: none)`); the focused item, if focus or a key came after the last pointer event that counted; the hovered item;
  the focused item. An id whose cell is no longer registered doesn't exist.
- **T3 Hovered item.** From a pointer event's target and place: (a) the dressed item the target is in, its toolbar
  included; else (b) the item whose cell (its band's rendered box) holds the point, the current one first where cells
  meet. (b) counts only when the target is inside that list or contains it, so a popover, the bar, a sheet or a host
  overlay above the list is never a cell. The Add row is not an item.
- **T4 Heading.** When the hovered item would change (to a neighbour or to none), it stays while the pointer is inside
  the hull of the point where it left the cell and the toolbar's box grown by 16 px.
  - It starts only if the previous pointer event's point is still inside the hovered item, its cell or its toolbar, as
    measured now. Otherwise the change is immediate (P1: a scroll or a Move took the item from under the pointer).
  - It ends 300 ms after the pointer last got closer to the toolbar (0.5 px or more); at once when the pointer leaves the
    hull; at once on a `pointerdown` outside the held toolbar or a `focusin` in another item (P10); on a re-dress; and at
    the next pointer event after a scroll. The item then hovered is the one the last pointer event found.
  - An item with no toolbar, or a dismissed one (T7), has no hold.
- **T5 Pointer events.** `pointermove` and `pointerover` with new coordinates (an iframe in an item gives only the
  second, P5), and `pointerdown`. One with the coordinates of the last is ignored (a scroll under a still mouse changes
  nothing). Touch: moves never count, and a touch `pointerdown` counts only where `(hover: hover)` matches. Only a
  **mouse** leaving the document clears the hovered item; a touch or pen leave is ignored (P2). Every document listener
  uses capture, so a host that stops an event doesn't blind the shell.
- **T6 Keys and focus.** The focused item is read from `document.activeElement`, never remembered (P4). `focusin`, a
  `focusout` with no `relatedTarget`, and the end of a dressing trigger the read, coalesced in one microtask (as the
  mount's `queueFocusSync`). `focusin` in an item, and any `keydown` while focus is in an item, put focus first until the
  next pointer event that counts.
- **T7 Escape.** Hides the toolbar when the hovered item is active and focus isn't inside it.
  - Read once, in capture on `window`, before any other handler, from the state at that moment, and before T6: an Escape
    that dismisses isn't also a T6 key (P7). It never prevents the event's default or stops it.
  - It does nothing here while something else uses it: an open field or widget, a sheet, a list or chip drag, an open
    chip, or focus in the bar's row. The mount answers that (`escapeTaken`).
  - The item is dismissed until the pointer is outside both its cell and its toolbar's box. It never stops a neighbour
    from being hovered (P8). A focused item, if any, is active meanwhile. During a hold, the item last found is dismissed
    and the hold ends.
- **T8 Drag.** The list reports the start after `startDrag`'s guards pass and the end from `endDrag`, never the shell's
  own reading of a press (P9). Between them the dragged item is active and pointer events only update the last point.
  After it the dragged item is the hovered one until the next pointer event that counts; after a drag by touch where
  `(hover: hover)` doesn't match, there is no hovered item (P3).
- **T9 Touch.** Chips as today. Opening one closes any other open one in the mount: each list registers a `closeOpen()`
  that resets `data-cms-open` and `aria-expanded`, and the shell calls it. The open item's CSS (its tint, buttons and
  tier) and T2's open tier apply only under `(hover: none)`, so when hover starts to match nothing needs closing: the
  shell only re-evaluates. Focus on a chip that then hides moves to that toolbar's Tab stop (P13).
- **T10 Clicks.** The chrome takes no press in a cell or a gap: bands keep `pointer-events: none`.

- **T11 A press must begin in the toolbar** (code review round 1). A toolbar button acts on a pointer's click only when
  that pointer's `pointerdown` landed in the same toolbar. A tap or a hoverless pen that makes the item active never also
  presses a button it brought up. A click with no pointer press before it (Enter, Space, assistive technology,
  `click()`) always acts. The press is forgotten once its click has come. The shell answers; the list's button handler
  asks. No event is stopped or prevented.
- **T12 Without hover** (`(hover: none)`) the hovered item is never the active one: a mouse or pen there gives no tint, as
  before #105 (code review round 1).

## What it adds to host markup

`data-cms-active` on one item. The shell is its only writer. It comes off when that item's list is undressed, on Done and
on `destroy()`. While not editing there is no attribute and no event is acted on. It is **internal**, like `cms-item`
(P12): no new public surface; `docs/chrome.md` lists it as internal.

## Lifecycle

| Event                                                                | Hovered                                                                                                                                                                                                                                                                             | Hold and timer             | Dismissed             | Active after             |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------- | ------------------------ |
| Edit                                                                 | none                                                                                                                                                                                                                                                                                | none                       | none                  | the focused item, if any |
| Done, `destroy()`                                                    | cleared                                                                                                                                                                                                                                                                             | cleared                    | cleared               | none; the attribute gone |
| Re-dress on the same elements (Move, drop, Remove, access)           | kept by element                                                                                                                                                                                                                                                                     | cleared                    | kept by element       | T2 on the new cells      |
| `refresh()`: undressed until the load ends (P6)                      | while no cell is registered, a pointer event finds no item, and the last one is resolved once dressed; which came last, the pointer or focus and keys, is recorded as at any time (code review round 3); lists dressed during the load (Done then Edit, a swap) work as at any time | cleared                    | kept by element       | T2 once dressed          |
| Swap (Add, Duplicate, Discard, Restore, catch-up): elements replaced | none until a pointer event counts                                                                                                                                                                                                                                                   | cleared                    | cleared               | the focused item, if any |
| The active item is removed                                           | none                                                                                                                                                                                                                                                                                | cleared                    | cleared               | the focused item, if any |
| Discard of a never-published document (list undressed)               | gone with its cells                                                                                                                                                                                                                                                                 | cleared if it was its item | cleared               | T2                       |
| Drag starts                                                          | the dragged item                                                                                                                                                                                                                                                                    | cleared                    | cleared for that item | the dragged item         |
| Field widget, popover or sheet opens                                 | none once the pointer is on it                                                                                                                                                                                                                                                      | as T4                      | unchanged             | T2                       |
| Save lands, Publish, a locked field                                  | unchanged                                                                                                                                                                                                                                                                           | unchanged                  | unchanged             | unchanged                |
| A cleared timer's callback                                           | no effect                                                                                                                                                                                                                                                                           | no effect                  | no effect             | unchanged                |

The attribute is written before a list's first paint (which reads layout), so a re-dress never fades the toolbar in again
(P6).

Ownership: the shell alone holds the state, the timer, the attribute and its listeners. A list owns its cells: it
registers them at attach and releases them at detach, in this order: drag end, then cells. The shell's own teardown runs
after every list's detach; later calls do nothing (P9). Elements are held only while registered (ids come from a
`WeakMap`).

Bounds: one timer. One pass over the cells of the lists related to the target per pointer event, and only when the target
is in no item. No layout read when no cell is registered.

## Host CSS and warnings

No new warning. A host rule on `.cms-item:hover` still matches, but no longer says who shows a toolbar.

## Tests and docs the change touches (P11)

`e2e/list-tag.spec.ts` (its `ACTIVE` selector, and "one item focused, the next hovered", which expects two toolbars),
`src/chrome/lists.test.ts` (calls `attachList` directly: the shell argument is optional), `docs/chrome.md` (Lists: how it
behaves, the z-index paragraph, Internal), the stacking comment in `chrome.css`.

## Known limits (reviews must not re-raise)

- A list its page clips can cut the toolbar off, as today.
- With less than the documented gap the toolbar covers part of the item above.
- About 4% of long, shallow or curved paths in a wide column still lose the toolbar (measured on the prototype).
- One toolbar per mount: two mounts on one page can show one each.
- Toolbars cross-fade for 120 ms.
- Stacked lists are untouched: their tools live in the editing bar.
- The overlap warning the ticket asks for has shipped since v0.6.0 (`createOutlineWatch`).
