# #68 · Reorder an array of document slugs in place: host contract (draft for Yassine)

Case: portfolio `settings.project_order: string[]` (unique project keys) and `settings.lead_project`. The projects
index renders `[lead, ...stored order without lead, ...unlisted projects newest first]` in a 3-column grid with
`grid-auto-flow: row dense`. Membership comes from the project documents, not from the list.

## D1 · How the markup names a value item (public surface)

- **A (recommended): no new path grammar.** The list opts in: `edit.list("project_order", { keyBy: "value", ... })`
  writes `data-edit-list-key-by="value"`. An item: `edit.item("project_order", slug, index)` with a string writes
  `data-edit-item="settings:project_order"` and `data-edit-item-value="projects/scout"`. The chrome finds the stored
  index by value at write time, as it does by `_key` today. Nothing in `path.ts`, the store or the wire changes.
- B (issue's sketch): a path segment `project_order[=projects/scout]`. Slugs hold `/` and may hold `.`, so the grammar
  needs bracket-aware splitting, a new `Segment` kind and changes to `getAt`/`setAt`/`applyArrayOp`, `formatPath`, the
  wire and every store. Nothing needs a field path _into_ a string, so this buys nothing A doesn't.
- Schema helper `uniqueItems(z.string())` from `@yl/editor` (new export): the store refuses a duplicate or empty value,
  with a message naming it, as `keyedItems` does for `_key`.

## D2 · Membership

A value list has **no Add, Duplicate, Remove or Undo**: membership comes from the documents. Its toolbar is the drag
handle, Move up and Move down. `min`, `max`, `duplicate`, `newItem` on a value list are ignored, with one
`console.warn` per list. `order: "data"` with `keyBy: "value"`: no toolbar at all (nothing to do), one warning.

## D3 · What a move writes: "the order you see"

One write per move (drag drop, Move up/down, arrow on the handle), on the document's write chain after the saves
queued before it, with `expectedVersion`:

- the array becomes the page's items **in their new order**;
- each stored value the page doesn't show (a pinned lead, a deleted project, items another copy shows) keeps its place:
  it is put back right after the stored value it followed (first, if it was first);
- a value on the page but not stored (a project published since the order was saved) joins the stored order where the
  page shows it. So after the first move, the stored order is what the editor saw;
- the write is one `set` of the array at the list path; conflict → `actionConflict`, nothing written, catch-up (as now).

Alternative (not recommended): an `array move` of the dragged value only, as keyed lists do. An unlisted value would
then need an `insert`, and the other unlisted values stay appended by the host, so the page after the move can differ
from what the editor dropped.

## D4 · Item names in announcements

`edit.item(path, value, index, { label: "Scout" })` writes `data-edit-item-label` (any list, keyed lists too). Without
it, "{noun} {position}" as now. `itemLabel` (a field of the item) doesn't apply: a value item has no fields of its own
document. Announcements reuse `itemMoved`. No new on-screen text.

## D5 · The pinned lead and picking it

- A card the host pins (portfolio's lead, always first) is rendered **without `edit.item`**: no toolbar, it stays put,
  and its stored value keeps its place (D3).
- Picking the lead is **not in this ticket** (the Done-when lines don't ask for it). Options for a follow-up:
  (a) a "Make lead" action in the item toolbar writing another path (new copy, design ticket); (b) `select` with
  labelled options (today a `select` shows raw values like `projects/scout`); (c) the host makes "lead" = first item.
  Recommendation: file (a) or (b) as its own `design` ticket after Yassine picks; portfolio keeps its panel for the lead
  until then.

## Host contract checklist

1. **Source of truth.** Markup: `data-edit-list-key-by="value"` on the list and `data-edit-item-value` on each item,
   read at scan, attach, list swap and refresh. Layout never decides.
2. **What the chrome adds.** Same as keyed lists: `.cms-list` (+ `--row`/`--grid`), `.cms-item`, `.cms-root` children
   (frame, tag, per-item tools/band/sep). No Add or Undo row. Done and `destroy()` restore exactly.
3. **Host CSS.** Visual order ≠ markup order (`grid-auto-flow: dense`, `order`, `*-reverse`, explicit grid placement):
   unsupported, documented (the chrome follows markup order; Move up/down and the announced position follow markup).
   Items hidden by host CSS (a filter) stay items: documented, "don't filter while editing". An item element that is
   itself interactive (`<a>`, `<button>`, `<label>`): the toolbar can't go inside it, so `console.warn` and that list
   gets no actions; put `edit.item` on a wrapper. A stretched link (portfolio's `.card__open`, an `::after` covering
   the `<article>` card): the toolbar must sit above it and take the press; to prove in a real browser before approval.
   Wrapped items (`<li>` around a card): supported, as now (page
   re-request).
4. **Interactions.** Fields inside an item belong to other documents (`projects/scout:title`): they stay cells of the
   item and save to their own document. A value list inside a keyed item, or a keyed list inside a value item: nested
   lists get no list chrome (as now). A list rendered twice (home + projects index) gets chrome on every copy; a move
   writes "the order you see" in the copy it was made in; values the copy doesn't show keep their places.
5. **Lifecycle.** As keyed lists: Edit dresses; Done/`destroy()` restore; Discard (incl. never published), Restore,
   conflict, catch-up → list swap from the page; refresh re-scans; a move in flight at Done finishes and its result
   shows on the next render; a document the store doesn't return or a locked field → no list chrome. Rename of a
   referenced document: nothing (the host repairs on read); the stale value is stored-not-shown and keeps its place.
6. **Warnings** (once per list per mount): ignored attrs on a value list (D2); `order:"data"` with `keyBy:"value"`; two
   items with the same value, or an empty value, in one copy (no actions); an interactive item element (no actions);
   an item without `data-edit-item-value` in a value list (no actions).
7. **Known limits.** Strings only (no numbers). Up to the schema's max (portfolio: 100). Visual order must follow
   markup order. No picking a featured item (D5). Stored duplicates (older content) are de-duplicated on the next move,
   first one wins. No undo for a move (keyed lists don't have one either; Move back is the undo).

## Gate: does anything finish later, or get shared?

Yes, one thing finishes later: the move write. It reuses the keyed list's mechanism (write chain, `listBusy` while a
write or swap is on its way, page reorder after the write lands). The page order is captured at the drop; the merge
with the stored array is done when the write goes out (after the queued saves). No new mechanism, no new shared
resource.

| Move write      | Edit | Done          | destroy()     | Discard / Restore     | conflict                    | list swap / refresh | another move  |
| --------------- | ---- | ------------- | ------------- | --------------------- | --------------------------- | ------------------- | ------------- |
| queued          | n/a  | still sent    | still sent    | queued after it       | n/a                         | waits (busy)        | refused, busy |
| on the wire     | n/a  | lands, no DOM | lands, no DOM | runs after it lands   | n/a                         | waits (busy)        | refused, busy |
| landed          | n/a  | page restored | restored      | swap shows the stored | n/a                         | shows stored        | allowed       |
| refused (stale) | n/a  | toast only    | nothing       | n/a                   | `actionConflict` + catch-up | catch-up swap       | allowed after |
