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

- **T1 One.** At most one item in the mount is active. The tint, the toolbar and tier z 2 always go together.
- **T2 Order.** The active item is the first that exists of: the item being dragged; the open item (touch); the focused
  item, if focus or a key came after the last pointer move; the hovered item; the focused item. An id whose cell is no
  longer registered doesn't exist.
- **T3 Hovered item.** From a pointer event's target and place: (a) the dressed item the target is in, its toolbar
  included; else (b) the item whose cell (its band's rendered box) holds the point, the current one first where cells
  meet. (b) counts only when the target is inside that list or contains it, so a popover, the bar, a sheet or a host
  overlay above the list is never a cell. The Add row is not an item.
- **T4 Heading.** When the hovered item would change (to a neighbour or to none), it stays while the pointer is inside
  the hull of the point where it left the cell and the toolbar's box grown by 16 px. The hold ends 300 ms after the
  pointer last got closer to the toolbar (0.5 px or more), and at once when the pointer leaves the hull. The item then
  hovered is the one the last pointer event found. An item with no toolbar has no hold.
- **T5 Pointer events.** `pointermove` with new coordinates, and `pointerdown`. A move with the coordinates of the last
  one is ignored (a scroll under a still mouse changes nothing). Touch: moves never count, and a touch `pointerdown`
  counts only where `(hover: hover)` matches. The pointer leaving the document: no hovered item, at once.
- **T6 Keys.** `focusin` in an item, and any `keydown` while focus is in an item, put focus first until the next pointer
  event that counts.
- **T7 Escape.** Hides the toolbar when the hovered item is active and focus isn't inside it. The item is dismissed until
  the pointer leaves it (T3; its hidden toolbar's box still counts as the item). A focused item, if any, is active then.
  During a hold the item last found is the one dismissed. Escape does nothing here while something else uses it: an open
  field or widget, a sheet, a list or chip drag, an open chip, the phone row's tools or way back. It never prevents the
  event's default or stops it.
- **T8 Drag.** From the press on the handle to the drop or cancel the dragged item is active and pointer events are
  ignored. After it, the dragged item is the hovered one until the next pointer event.
- **T9 Touch.** Chips as today. Opening one closes any other open one in the mount. When `(hover: hover)` starts to match,
  the open one closes (its chip is hidden there).
- **T10 Clicks.** The chrome takes no press in a cell or a gap: bands keep `pointer-events: none`.

## What it adds to host markup

`data-cms-active` on one item. The shell is its only writer. It comes off when that item's list is undressed, on Done and
on `destroy()`. While not editing there is no listener and no attribute.

## Lifecycle

| Event                                                                | Hovered                        | Hold and timer             | Active after                                |
| -------------------------------------------------------------------- | ------------------------------ | -------------------------- | ------------------------------------------- |
| Edit                                                                 | none                           | none                       | the focused item, if any                    |
| Done, `destroy()`                                                    | cleared                        | cleared                    | none; every listener and the attribute gone |
| Re-dress on the same elements (Move, drop, Remove, refresh, access)  | kept by element                | cleared                    | T2 on the new cells                         |
| Swap (Add, Duplicate, Discard, Restore, catch-up): elements replaced | none until the pointer moves   | cleared                    | the focused item, if any                    |
| The active item is removed                                           | none                           | cleared                    | the focused item, if any                    |
| Discard of a never-published document (list undressed)               | as its cells: gone             | cleared if it was its item | T2                                          |
| Field widget, popover or sheet opens                                 | none once the pointer is on it | as T4                      | T2                                          |
| Save lands, Publish, a locked field                                  | unchanged                      | unchanged                  | unchanged                                   |
| Timer fires after any of these                                       | —                              | a cleared timer never acts | —                                           |

Ownership: the shell alone holds the state, the timer, the attribute and the document's pointer, focus and Escape
listeners. A list owns its cells: it registers them at attach and releases them at detach. Elements are held only
while registered (ids come from a `WeakMap`).

Bounds: one timer. One pass over the cells of the lists related to the target per pointer event, and only when the target
is in no item. No layout read when no cell is registered.

## Host CSS and warnings

No new warning. A host rule on `.cms-item:hover` still matches, but no longer matches who shows a toolbar: use
`[data-cms-active]`.

## Known limits (reviews must not re-raise)

- A list its page clips can cut the toolbar off, as today.
- With less than the documented gap the toolbar covers part of the item above.
- About 4% of long, shallow or curved paths in a wide column still lose the toolbar (measured on the prototype).
- One toolbar per mount: two mounts on one page can show one each.
- Toolbars cross-fade for 120 ms.
- Stacked lists are untouched: their tools live in the editing bar.
- The overlap warning the ticket asks for has shipped since v0.6.0 (`createOutlineWatch`).
