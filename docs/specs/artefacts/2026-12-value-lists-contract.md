# #68 · Reorder an array of document slugs in place: host contract (v2, RULED 2026-12-06: every recommendation approved; lead picking → #72)

Case: portfolio `settings.project_order: string[]` (unique project keys) and `settings.lead_project`. The projects
index renders `[lead, ...stored order without lead, ...unlisted projects newest first]` in a 3-column grid with
`grid-auto-flow: row dense`, a `?format=` filter (`data-out` + `inert`, `display: none` on a phone) and per-card
listeners (`cards.ts`). `/projects/[slug]` renders 3 other projects with `lead={null}`. Membership comes from the
project documents, not from the list.

v2 folds in the plan review (17 findings, 0 false positives). v1's D3 ("a move stores the order you see") is withdrawn:
it made the page the source of truth, so any stale page (a Discard or Restore ahead on the chain, `refresh()` after
another editor's write, Keep mine / Take theirs, a failed swap) silently overwrote the whole order, and it needed a
merge rule, a stale-page check, an implicit Add and a dedupe. The design below needs none of them.

## D1 · How the markup names a value item (public surface)

- **A (recommended): no new path grammar.** The list opts in: `edit.list("project_order", { keyBy: "value", ... })`
  writes `data-edit-list-key-by="value"`. `edit.item("project_order", slug, index, { label })` keeps today's
  `data-edit-item="settings:project_order.2"` and adds `data-edit-item-value="projects/scout"` (and
  `data-edit-item-label`, D4). Existing string lists (`tags`) keep their markup and behaviour: not Breaking. A
  `data-edit-item-value` in a list without `keyBy` is ignored with a warning.
- B (issue's sketch): a path segment `project_order[=projects/scout]`. Slugs hold `/` and may hold `.`: bracket-aware
  splitting, a new `Segment` kind, changes to `getAt`/`setAt`/`applyArrayOp`, `formatPath`, the wire and every store.
  Nothing needs a field path into a string.
- Schema: `uniqueItems(z.string())` from `@yl/editor` (new export), optional. With it, the store refuses a duplicate or
  empty value with a message naming it, and a draft read of stored duplicates fails until `migrate` fixes them, as with
  `keyedItems`. The chrome works without it (duplicates resolve to the first match).

## D2 · Membership

No Add, Duplicate, Remove or Undo: membership comes from the documents. The toolbar is the drag handle, Move up and
Move down. `min`, `max`, `duplicate`, `newItem` on a value list are ignored, with one warning per list.
`order: "data"` with `keyBy: "value"`: no toolbar, one warning. An empty value list shows the outline and the tag
("Projects · 0") only; one item shows its toolbar with both moves inert, with their reasons.

## D3 · What a move writes: one `move` on the stored array (revised)

The stored array is the base; the page only names the moved value and its new shown neighbour, by value, exactly as a
keyed drop names a neighbour's `_key` today:

- drop or arrow key: "after the shown item it now follows" (or "before the shown item it now precedes" when first);
- Move up: before the previous shown item; Move down: after the next shown item;
- "shown item" means an item the chrome orders (on the page, stored, not `inert`): unstored and inert items are
  skipped as neighbours, so Move down on the last orderable item is inert (`itemIsLast`), not a write that resolves to
  nothing; the tag count and "position N of M" count orderable items only;
- the write is one `array` `move` (from, to) resolved by value on the stored array when it goes out (after the saves
  queued before it), through the list write chain with `expectedVersion`, never `session.save`.

Values the page doesn't show (a pinned lead, a deleted project, items another copy doesn't render) keep their places
and their relative order: they are never touched. **The chrome orders only what is stored** (issue point 3): an item
whose value isn't in the stored array gets no toolbar, and the host is responsible for storing new values (portfolio:
add the project's key to `project_order` when it is published). If the moved value or its neighbour is gone from the
stored array when the write goes out, nothing is written and the editor hears why (D6). A path that holds no array, or
a stored entry that isn't a string: nothing written, one warning.

Rejected alternative (v1): one `set` of "the order you see". See the note at the top.

## D4 · Item names in announcements

`edit.item(..., { label: "Scout" })` writes `data-edit-item-label`, read on value lists only (keyed lists keep
`itemLabel`). Without it: "{noun} {position}". It is the host's text at render time; a name edited in place updates it
at the next render.

## D5 · The pinned lead and picking it

A card the host pins (portfolio's lead, always first) is rendered without `edit.item`: no toolbar, stays put, its
stored value keeps its place. It still sits inside the list element, so the outline encloses it. Picking the lead is
not in this ticket. Options for a follow-up `design` ticket: (a) a "Make lead" action in the toolbar; (b) `select` with
labelled options; (c) the host makes lead = first item.

## D6 · Outcomes that write nothing say so (new text)

Today a move that resolves to nothing announces nothing. New `defaultStrings` key, polite live region:
`itemMoveGone`: "{item} couldn't move: the saved order has changed. The page now shows the latest version." followed by
a catch-up, as a conflict does. A drag cancelled by a swap announces `listBusy`.

## Host contract checklist

1. **Source of truth.** Markup: `data-edit-list-key-by`, `data-edit-item-value`, `inert`, read at scan, attach, list
   swap and refresh. Layout never decides.
2. **What the chrome adds.** As keyed lists: `.cms-list` (+ `--row`/`--grid`), `.cms-item`, `.cms-root` children
   (frame, tag, per-item tools/band/sep). No Add or Undo row. Done and `destroy()` restore exactly.
3. **Host CSS and markup.**
   - Visual order different from markup order (`grid-auto-flow: dense`, `order`, `*-reverse`, explicit placement):
     unsupported; the host turns it off in edit mode (portfolio: `.cms-list.grid { grid-auto-flow: row; }`).
   - Filtered items: an `inert` item gets no toolbar (markup decides), one warning. Items hidden by CSS only: the host
     lifts the filter in edit mode; documented.
   - Item element that is itself interactive (`<a>`, `<button>`, `<label>`): no actions, warning; put `edit.item` on a
     wrapper. Interactive content inside the item (portfolio's `.card__open` button): fine, the toolbar comes first.
   - Wrapped items (`<li>` around a card): supported; after a move the page is re-requested (swap).
4. **Arrange after a move** (value arrange): the shown, stored items' elements go in stored order among themselves;
   stored-not-shown values are skipped; shown-not-stored items stay where they are; markup between items stays.
   Falls back to a swap only when items don't share one parent.
5. **Swaps** (conflict, Discard, Restore, wrapped items, `itemMoveGone`): they replace the whole list element. The host
   binds card listeners by delegation (or re-binds on a swap event: question 6). Another list of the same document
   (portfolio `settings.ticker`) swaps this one too. A swap that brings a card for a document the session hasn't loaded
   loads it before dressing its fields (today they come in locked).
6. **Interactions.** Fields inside an item belong to other documents and save there; they stay cells of the item. A
   field on the list path itself (a `tags` field on `settings:project_order`) is a second writer: no actions, warning.
   Nested lists: no list chrome (as now). A list rendered twice gets chrome on every copy; a move in one copy moves
   only by its shown neighbour, so the other copy's hidden values are untouched.
7. **Lifecycle** (table below).
8. **Warnings** (once per list per mount): ignored attrs (D2); `order:"data"` + `keyBy`; two items with the same value
   or an empty value in one copy (no actions); an item without `data-edit-item-value` (no actions); an interactive item
   element (no actions); a field on the list path (no actions); `data-edit-item-value` without `keyBy`; an `inert` item
   (no toolbar on it); at write time, no array at the path or a non-string entry.
9. **Known limits.** Strings only. No featured pick (D5). No undo for a move (Move back is the undo; the issue's Done-
   when line to be amended). Visual order must follow markup order. Stale values (renamed or deleted documents) stay
   stored until the host prunes them; they never block a move. In a grid, an open toolbar on the second row sits in the row gap: at portfolio's 44px it is flush with the last line of the card above, and a smaller gap overlaps it, as for keyed lists.

### Ruled in review round 1

These close gaps in the lines above; where they differ, they win.

- **A. Outline (revised in round 2).** A value list's outline is drawn around the list element's own padding box, with
  the outline's pad above and below, as at the ends of any list. Every child of the list, however deeply nested (the
  pinned lead, a card rendered without `edit.item` in a wrapper of the host's, D5, an unstored or inert card), is then
  inside it, with no walking of children. The lines, the axis (`cms-list--row`/`--grid`), bands, separators and
  toolbars come from the orderable items' boxes only, so no other card can merge two lines or flip the axis. An empty
  or all-unstored list is outlined around its own box. Keyed lists are unchanged. (Round 1 laid out every host child
  holding no item; that missed a lead nested in a wrapper, and a lead spanning two grid rows merged them into one
  line.)
- **A2. Bands stop at cards the chrome doesn't order (round 2). Replaced by option B** (ruled after review round 3,
  last section): kept here as the record of what was ruled then. A non-orderable box is an element sibling of an
  orderable item (same parent) that is not itself orderable: an unstored or inert item, or host markup with no
  `edit.item` such as a pinned lead. When one overlaps a line vertically (a lead spanning two rows overlaps both), the
  neighbouring cell's band and toolbar end halfway across the gap to it, as between two cells, and a box on the cell's
  left gives that edge a line, as in the prototype's row with the pinned Atlas. These boxes never join lines, never set
  the axis and get no band. Known limit: a row of only non-orderable cards between two rows of orderable ones doesn't
  stop the bands above and below it.
- **B. Swap load.** Loading the documents a swap brings in (item 5) is bounded by the swap's own `SWAP_TIMEOUT_MS`,
  shared with its page request. On timeout or failure their fields dress exactly as they did before #68 (locked), the
  session takes nothing from a late answer, and the lock is released.
- **C. After `destroy()`.** A move that lands after `destroy()` arranges the items in the stored order. That is a
  content write, so no chrome is added; Done does the same. The page must never show an order that is neither the
  stored one nor the one the editor dropped. After `destroy()` no page is requested, so a drop's element is not put
  back first: a copy that can't be arranged (wrapped items) keeps the dropped order. Open for Yassine: Move up or
  down on wrapped items that lands after `destroy()` still leaves the order from before the press, because only the
  page could show the new one and the existing rule is that no page lands in host markup after `destroy()`.
- **D. Session cache.** When the session drops a document's state, it drops that document's cached read too, so a
  later `document(key)` fetches afresh.
- **E. One warning per list.** A list without `keyBy` whose items carry `data-edit-item-value` logs only the existing
  unkeyed warning, extended with a hint to add `keyBy: "value"` for a list of unique strings. The separate
  "`data-edit-item-value` without `keyBy`" warning (D1, item 8) is removed.

## Gate: does anything finish later, or get shared?

Yes: the move write lands after the press. It reuses the keyed list's write chain and `listBusy`; what it shares (the
document's write chain, the swap queue) keeps its current owners. Mechanisms needed: none new. The move is resolved by
value when the write goes out, so a queued Discard, Restore or another editor's write can only make it resolve to
nothing (D6), never overwrite.

| Move write             | Done                                  | destroy()                 | Discard / Restore                    | Publish            | conflict (stale)            | refresh()       | access lost                  | another move  |
| ---------------------- | ------------------------------------- | ------------------------- | ------------------------------------ | ------------------ | --------------------------- | --------------- | ---------------------------- | ------------- |
| dragging, none written | drag cancelled, element put back      | cancelled, put back       | n/a (buttons inert while dragging)   | n/a                | n/a                         | drag cancelled  | n/a                          | n/a           |
| queued / on the wire   | lands; items arranged (content write) | lands; no chrome re-added | runs after it; swap shows the result | publishes after it | `actionConflict` + catch-up | rescans at once | `actionFailed`, chrome stays | refused, busy |
| landed                 | n/a                                   | n/a                       | swap (never-published: detach)       | n/a                | n/a                         | rescans         | n/a                          | allowed       |
| resolved to nothing    | nothing                               | nothing                   | n/a                                  | n/a                | `itemMoveGone` + catch-up   | n/a             | n/a                          | allowed after |

Pre-existing bug in this area, fixed in the same PR: `destroy()` with a list write on the wire re-dresses the list
when it lands (`rescanWithin` has no destroyed guard).

## Testing (one layer per claim)

- Pure core `resolveValueMove(stored, shown, moved, place) → { from, to } | nothing-and-why`: table-driven rows (move
  up/down, drop first/last, neighbour gone, moved gone, hidden values, duplicates, non-strings) plus a property test:
  no stored value lost or added, hidden values keep relative order.
- happy-dom shell: markup scan and warnings, value arrange, restore on Done/`destroy()`, the D6 announcement.
- Contract suite: an `array` `move` on a string array, and with a stale `expectedVersion` (store behaviour unchanged).
- e2e: drag and keyboard on a value grid in the demo, focus, axe.

## Questions for Yassine

1. D3: the stored array as the base, one `move` by shown neighbour (recommended), or v1's "order you see"?
2. Unlisted values: the chrome orders only what is stored and the host stores new keys on publish (recommended, as the
   issue says), or the chrome joins them?
3. Filtered cards: `inert` item gets no toolbar plus the host lifts CSS-only filters in edit mode (recommended)?
4. Dense grids: the host turns `dense` off in edit mode, documented (recommended)?
5. `uniqueItems` optional, no dedupe helper for now (recommended)?
6. Host scripts after a swap: document event delegation (recommended, no new public surface) or add a swap event?
7. The new announcement `itemMoveGone` (D6): wording as above?
8. Counts: the tag and "position N of M" count only the items the chrome orders (recommended), not every card shown?
9. D5: keep picking the lead out of #68 (recommended), and which option for the follow-up?

## Ruled after review round 3 (Yassine, 2026-12-06): geometry option B

In a value list, each orderable item's band is its own border box plus the outline's pad, with no dashed lines between
items, and its toolbar sits at the band's top-left. The outline is the list element's own padding box plus the pad.
The value-list chrome reads no midpoints, stops or axis, and adds no observers beyond the list element and its items.
This replaces rule A2 and the value-list part of the midpoint layout. Keyed lists are unchanged. Known limit: with a
row or column gap under twice the pad, neighbouring bands touch or overlap (documented, not guarded). Decision record:
`2026-12-value-list-geometry.html`.

## Known limits added in review round 5

- An inline item that wraps onto two lines, or resizes on its own, is not supported (pre-existing for every list); items
  should be `block` or `inline-block` in edit mode.
- A drag reads the list's direction once, when it starts; a reflow during the drag is not followed.
