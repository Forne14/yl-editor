# The editor chrome: `@yl/editor/chrome`

The in-place editor that signed-in editors see on top of a server-rendered page: dashed outlines on every editable
field with a badge naming it, a widget that opens on click or Enter, drafts that save as you go, and a bottom bar
with Done, Discard and Publish. It is a framework-free TypeScript island plus one stylesheet. It knows nothing about
your database or your brand: it talks to the server through the HTTP contract below, and every colour, size and
radius comes from `--cms-*` custom properties a host overrides from one CSS file.

## Mounting it

Three rules keep visitors' pages clean and cheap:

1. **Render `data-edit-*` only for signed-in editors.** `editable(docKey)` returns the attributes; pass `undefined`
   for everyone else and it returns `{}`, so anonymous HTML carries no editor markup at all.
2. **Load the island only for them.** The script and the stylesheet are never part of the public bundle.
3. **Call `mountEditor()`** once the page has rendered.

```astro
---
import { editable } from "@yl/editor";
const editor = Astro.locals.editor; // however your app knows the visitor may edit
const field = editable(editor ? `pages/${page.slug}` : undefined);
---
<h1 {...field("title", "text", { label: "Heading" })}>{page.payload.title}</h1>
<p {...field("lede", "richtext", { label: "Lede" })} set:html={page.payload.lede} />
<span {...field("status", "select", { label: "Status", options: ["draft", "live", "archived"] })}>
  {page.payload.status}
</span>

{editor && (
  <script>
    import "@yl/editor/chrome/chrome.css";
    import { mountEditor } from "@yl/editor/chrome";
    mountEditor({ actorLabel: document.body.dataset.actorLabel });
  </script>
)}
```

Any other server-rendered stack works the same way: emit the attributes from `editable()` for editors only, and
include a bundled module that imports the stylesheet and calls `mountEditor`. Nothing else is required in the
markup. Non-text widgets start from the stored value, whatever the page renders (see Behaviour). A field may also
carry `data-edit-value` (JSON), which is used only when the stored value is missing or not yet known.

### `editable(docKey)(path, type, attrs?)`

| Attribute             | Source                 | Meaning                                                              |
| --------------------- | ---------------------- | -------------------------------------------------------------------- |
| `data-edit-field`     | `"<docKey>:<path>"`    | Which document and which dotted payload path                         |
| `data-edit-type`      | `type`                 | One of the `EditFieldType` union                                     |
| `data-edit-options`   | `attrs.options` (JSON) | Choices for a `select`                                               |
| `data-edit-label`     | `attrs.label`          | Human name shown in the badge                                        |
| `data-edit-headings`  | `attrs.headings`       | Heading levels a `richtext` field allows (`"2 3"`); omitted for none |
| `data-edit-accept`    | `attrs.accept`         | `media`: types it takes, comma-joined (`image/*,.heic`); a hint      |
| `data-edit-max-bytes` | `attrs.maxBytes`       | `media`: largest file in bytes; a hint. A RangeError unless > 0      |

`EditFieldType` is `"text" | "richtext" | "media" | "select" | "number" | "url" | "date" | "tags" | "toggle"`.

### Options

```ts
mountEditor({
  base: "/api/content", // where the wire contract lives
  root: document.body, // element scanned for [data-edit-field]
  widgets: { richtext: myRichWidget },
  panels: [myPanel],
  actorLabel: "Editing as Maya (Editor)",
  strings: { publish: "Make live" }, // any visible text, see src/chrome/strings.ts
  scheduling: false, // show "Publish at" in the publish sheet; see "Scheduling" below before turning it on
  lists: { "artist/list:artists": { newItem: () => ({ name: "New artist" }) } }, // see "Lists" below
  onExit: () => location.reload(), // called once Done has finished
});
```

It returns `{ api, ready, destroy }`. `ready` resolves when the first load has finished. `destroy()` removes every
node, class, attribute and listener the chrome added and leaves the host's markup as it found it. A write still on its
way then only writes content (see Lists for a list write): a Publish, Discard, Restore, Unpublish or list write that
fails after `destroy()` shows no toast, because the chrome is gone; its promise still rejects, so a host calling `api`
sees the error.

## Behaviour

- On mount the chrome scans `root` for `[data-edit-field]`, groups the fields by document key, and makes one
  `GET documents` request for all the keys. It keeps each document's `version` and `access`. A later load (`api.refresh`)
  waits for the writes queued for those documents first, and a summary older than what the session already holds, because
  a write landed during the read, changes only `access`. The version never moves backwards.
- Every field gets the highlight. A field whose document lacks `access.edit` is still outlined, in the muted
  colour, and its badge and accessible description give the reason. Clicking it shows the reason as a toast.
- The first time a non-text field opens, the chrome fetches its document with `GET document` and reads the value at
  the field's path, so a toggle rendered as "Live" or a date shown as "14 Nov" still opens on the stored value. There
  is one fetch per document per session; every write returns the document, which replaces the cached copy, and so does
  opening the Publish sheet. A stored `null` counts as a stored value.
- `text` and `richtext` open at once, without a fetch. Their widget starts from the stored value if the document's
  payload is already known, else the field's `data-edit-value` (parsed the same way as below), else the element's text.
  So a host's rich text widget can receive markup the element's text would lose. The default text widget edits the
  element in place whatever the starting value, and leaving it with its text unchanged writes nothing, unless its last
  save failed (see below).
- Any widget starts from the newest value the editor has committed for its path, ahead of the cached document: a value
  queued or in flight, or one that failed to save. Reopening a popover straight after a change shows that change, and
  changing it back is saved after it (a queued value is replaced, an in-flight one is followed).
- Reopening a field whose save failed and leaving it resends the value, for text and popover widgets alike; Esc leaves it
  failed. A host widget that commits the same value resends too, and can read `ctx.unsaved`. A field whose last save
  didn't fail writes nothing when left untouched. Discard and Restore replace the content, so they drop failed values.
- When the path is missing from the document, or the fetch fails, a non-text widget starts from the field's
  `data-edit-value`, parsed as JSON or taken as written when it is not valid JSON. The element's rendered text is never
  read. If the fetch failed, a toast says the field started from the page's value; with no `data-edit-value` the widget
  stays closed and a toast says why. A failed fetch is not cached, so the next opening tries again. Leaving the widget
  untouched writes nothing, wherever the starting value came from.
- Discard, Restore, a conflict catch-up or Take theirs can remove a field's value. A field of plain text is emptied, and
  until the next value arrives the chrome ignores the `data-edit-value` it had at that moment, so the widget doesn't
  reopen on the value just removed. The attribute itself stays as the host wrote it, and a different one the host writes
  later counts, even if the value is removed again. A `richtext` field is emptied too, whatever elements it holds. A
  field the chrome doesn't empty (any other with child elements, or a toggle) still shows its content, so its
  `data-edit-value` counts as before.
- Click or Enter opens the widget registered for the field's type. Text commits on blur or Enter; select and toggle
  commit on change; number, date and url commit on Enter, not on change (arrow keys and date segments fire change at
  every step), except that a date picked from the browser's date picker commits at once, however soon after the key
  that opened the picker. Only the keys that type or step a segment (digits, arrows without Alt, Backspace, Delete,
  Home, End, Page Up and Page Down) hold a date's `change` back until Enter; Space, Enter, Alt+ArrowDown and F4 don't.
  Tags commit on Enter in an empty input or Done. Esc and Cancel back out and write nothing. Every popover also commits
  when it is left: a primary click outside it and its field, a completed tap there, or focus moving out of it. A
  Ctrl+click is a click on Windows and Linux and commits. A press that opens a context menu (a right-click, or a Mac's
  Ctrl+click, which the browser reports with `contextmenu` before the press completes), a middle-click, a press on the
  page's scrollbar and a touch that becomes a scroll aren't leaving: the popover stays open. If such a press moved focus
  to nowhere, focus goes back to the control; if it focused something, such as a host input right-clicked for its Paste,
  focus stays there. That covers only the press's own focus change: focus moved later by a script or assistive
  technology is leaving. A press inside the popover off its controls keeps it open and focus where it was, so Esc and
  Enter go on working. A popover edit still open when another field is opened, a sheet or panel is opened, the page is
  refreshed, or the editor is exited or destroyed is committed, not dropped. Text is too. Paste goes in through the
  browser's own text insertion when it allows it. Focus returns to the field when the widget closes.
- Enter or leaving with nothing changed writes nothing, for every popover input (a failed save still resends).
- A half-typed date or an invalid number (`validity.badInput`) reads as empty, but it isn't the editor emptying the
  field. Enter keeps the popover open and shows why on a line under the input (the `invalidValue` string, in
  `.cms-diff` > `.cms-error`), marks the input `aria-invalid="true"`, and scrolls Cancel back into view if the taller
  popover pushed it out of the window or the bottom sheet. Like the Publish sheet's note, the line's `.cms-diff` is
  under the input from the start and named in its `aria-describedby`, hidden and empty, so it describes nothing until
  it shows. Each refused Enter also announces it through the live region; a second one adds no second line. The line
  and `aria-invalid` go as soon as the value is readable or empty again, and with the popover. Leaving, or the chrome
  closing the popover, cancels, keeps the stored value and says so in an info toast (`invalidValueKept`) that hides
  itself; while an error toast is showing (a failed save's Retry, a conflict's choice) it stays, and the message is
  only announced. A host widget that wraps a default one with a spread context (`{ ...ctx, commit }`) keeps that
  toast. Esc cancels silently, as always. An input emptied on purpose still commits empty. Url and the other widgets
  are unaffected.
- A text edit normalises only what it changed. Firefox types a space next to another space, or at the end, as a no-break
  space, and those are stored as plain spaces. A no-break space outside the changed stretch, the part between what is
  the same at the start and at the end of the text, stays: "10\u00a0km" keeps it when the edit is elsewhere. The stored
  value says which spaces are deliberate, so one the page renders as a plain space survives too: stored "10\u00a0km",
  shown "10 km", "s" typed at the end saves "10\u00a0kms". An edit on both sides of it makes the whole stretch between
  them changed, so that one is normalised too.
- A popover still waiting on its fetch is cancelled by opening any sheet, panel or the revisions drawer and by starting
  any lifecycle action, and it doesn't open on a document deleted during the wait.
- Commits go through a save queue. Each field moves idle → saving → saved, or → failed with a Retry button in the
  toast. Writes to one document are serialised, each sends `expectedVersion`, and the returned `version` is
  stored for the next write. Values committed while a save is in flight coalesce: only the latest is sent.
- A `conflict` shows a non-blocking choice: **Keep mine (overwrite)** resends against the server's version;
  **Take theirs (reload field)** repaints the field from the server's copy.
- The bar shows the actor label, the number of changes and documents changed this session (kept in session storage,
  so a reload does not forget), and Revisions, Done, Discard and Publish. A change is a field, or one for a document
  changed with no field to name: Unpublish, or a Restore that left the draft as it was. Both leave the document in the
  Publish sheet, so it can go live again. Publish and Discard commit an open edit first, then list the touched
  documents the editor may act on before acting: `access.publish` for Publish, `access.edit` for Discard (the server
  gates discard by edit access, and by publish access too when it would delete a document with history). The endpoint is called once per document, after that document's pending field writes
  finish. Touched documents they may not act on are counted, not acted on.
- A document whose first save this session is still queued or on the wire is listed too, with the count it has so far.
  Each row's count updates as its writes settle. A row listed only for such a save, which settles without changing the
  document (it failed), drops out: the sheet then says "Left out, with no saved change from this session: <keys>" and
  the live region announces each such document once. Such a document may hold another editor's draft, so it is never
  published or discarded on this session's behalf. Confirm pressed while those saves are on their way waits for them,
  checks the rows again and acts only on what is left; if nothing is left, the sheet says so and nothing is sent. The
  count of documents the editor may not act on follows the same saves.
- Discarding a document with nothing live deletes it, whether it was never published or was unpublished, so its fields
  stop being editable until the page is reloaded. Its revisions go with it and can't be recovered through the chrome or
  the HTTP API. The Discard sheet says so on each such document, and they stay listed because discarding is still valid.
  If a document loses its published version while the sheet is open, the warning appears and that Confirm does nothing,
  so it can be read first. Deleting a document that has revisions (it was unpublished, or retired and restored) is a
  publisher's call: the server asks `canPublish` as well (see [Gating](http.md#gating)). An editor without publish
  rights still sees such a document listed, because the sheet lists by `access.edit`, and Confirm gets the server's
  `403` refusal: the document stays in the sheet with the verdict's reason, like any failed document.
  `api.discard` asks nothing and warns about nothing: a panel that calls it does its own asking.
- One document failing doesn't stop or misreport the others. Those that worked leave the sheet; those that failed stay in
  it with the reason, a toast counts both, and Confirm tries the failed ones again.
- While a run is going, Confirm and "Publish at" are disabled and focus moves to Cancel. Cancel, Close, Esc or anything
  else that closes the sheet stops the documents not yet started. The one in flight finishes, on its reviewed version if
  it had one, even if it is still waiting behind that document's queued saves. A toast then says how many finished and
  names the rest, and stays until dismissed. Those documents stay touched, so they can be published or discarded later.
- The Publish sheet shows what will change for each document: path and short before and after, from `diffPayloads`.
  A document with nothing live says so. Each opening makes one fresh `GET document` per listed document,
  after that document's pending writes finish, and compares the `published` payload it returns with its draft, so
  another editor's change shows. The two always come from one response: if a write this session takes lands during the
  read, the read is repeated, up to three times in all. Only the newest read of a row can render or become its reviewed
  version. The response replaces the session's cached copy of the document but not its `version`: a later write from this
  session still conflicts with a change the page has not repainted. If the fetch fails, the
  sheet says the changes could not be loaded for that document, and Publish stays available. A draft failing its schema
  is one such failure (`GET document` answers `422`); its `publish-check` answers not ready with the schema's
  messages, so the row shows them and Publish all holds it back (see Publish readiness). Reads that keep
  being overtaken are another, and so is an unreadable published version: `published` in state `unreadable` (the
  stored text of an unparseable column, or the stored payload when its `migrate` throws), or `none` with `publishedAt` set. That shows no diff and is never a first
  publish. A published JSON `null` is state `ok` and compares like any payload.
- **Publish never overwrites a change the editor hasn't seen.** It sends as `expectedVersion` the version whose diff the
  sheet showed, per document. The editor's own writes after that move it forward, by this rule: a write sent with the
  reviewed version and accepted proves nothing else landed in between, so the reviewed version becomes that write's
  result. A write from any other version leaves it behind, so the publish conflicts. With no diff on screen at Confirm
  (still loading, or the fetch failed) it sends the session's known version, which is also what **Publish now** and
  `api.publish` send.
- On a publish conflict nothing is published and there is no overwrite. The sheet stays open and says so, and that
  document's diff reloads so the editor can review and confirm again. **Publish now** opens the sheet on that document;
  `api.publish` rejects and its toast has a **Review changes** button.
- Unpublish, Restore and Discard send the session's known version. On a conflict a toast says the document changed, the
  session takes the server's copy and repaints the fields from it, and nothing else happens. A field with a save on its
  way or an open widget keeps what the editor has. A widget left open through that catch-up sends nothing afterwards: when the editor leaves it
  with a changed value, or a list swap replaces it, the value is held as a field `conflict` (failed outline, **Keep mine
  (overwrite)** / **Take theirs (reload field)**), because sent on the copy just taken it would overwrite the other
  editor's change unseen. Esc, or leaving it unchanged, shows their value. The chrome doesn't check which field they
  changed, so the choice can come up for a field they didn't touch (the store will decide that: #51). A held field sends
  only through Keep mine: reopening it, Retry or `destroy()` never send it. `destroy()` drops a widget left open this way
  without sending it. Any other open widget is still committed by `destroy()`, but the page is no longer repainted from its save.
- A conflict on Publish, Unpublish, Restore, Discard or a list write that comes without `current` (the server sends it
  only to a caller `canEdit` allows, so a caller who may publish but not edit gets none) makes one `GET documents` read
  of that key: if the summary says the caller may not edit, the session takes its version, `isDraft`, `publishedAt`
  and access, repaints nothing, and the next try is sent on that version. A failed read, a missing key or a caller who
  may edit leaves the session as it was; the action still rejects with the conflict and shows its usual toast.
- `api.publish(key, { at })` schedules whatever `scheduling` says, and refuses nothing: a host panel checks its own time.
- An existing `scheduledAt` always shows in the bar as "<key> scheduled for <time>" with **Publish now**, which
  publishes the draft immediately and clears the schedule, by the rule above.
- **Any draft edit cancels a schedule, silently.** There is no Cancel control, but the store clears `scheduledAt` on
  every draft write (a field save, a list change, a Restore), because a schedule approves the draft as it was: an
  edited draft goes live only through a new Publish or schedule. Discard and Publish now clear it too. The chrome does
  not yet say a schedule was cancelled (#79, tell the editor when the store's lifecycle rules apply). The bar learns `scheduledAt` when the document is
  fetched or written, because the `documents` summary does not carry it, so a schedule set in an earlier session shows
  only after the document has been opened in a non-text widget or the Publish sheet.
- Revisions opens a drawer with the history of one document on the page: action, actor and time.
  - With `access.edit`, each row has **Restore** with a confirm step, because it replaces the current draft and draft
    edits are not revisions. The prompt says so; Cancel writes nothing. Confirm copies that revision into the draft
    after the document's pending writes finish, repaints the page's fields and says so in a toast. The published
    version is untouched until Publish. `api.restoreRevision` asks nothing: a panel that calls it does its own asking.
  - With `access.publish`, on a published document, the drawer has **Unpublish** with a confirm step. The content
    stays as a draft.
- After a non-text field saves, the chrome replaces the element's text only when it holds no child elements, and
  always dispatches a bubbling `cms:change` event (`detail: { key, path, value }`) so a host can re-render richer
  markup itself. Discard, Restore, a conflict catch-up and Take theirs repaint the same way; when the new content lacks
  the field's path, the text is emptied (same child-element rule, and never a toggle's) and `detail.value` is
  `undefined`.
- Those four also repaint a `richtext` field, child elements or not, since its value is HTML the chrome can render
  safely: a string value is run through `sanitizeRichText` with the field's `data-edit-headings`, parsed in an inert
  document and its nodes imported, so the page never sees `innerHTML`. A missing path empties the field, and so does a
  value that isn't a string, as for plain text. Take theirs first closes a widget reopened on the field, without
  committing it. A save doesn't repaint it: the widget already shows what it committed.
- When the page's documents fail to load, a toast offers Retry. A later load that succeeds hides it, unless another
  toast has replaced it.

### Lists

A keyed array (a roster, a list of events) can be edited as a list: add, remove, move up and down, and duplicate. Mark
the list element with `edit.list(path, attrs)`, each item with `edit.item(path, item, index)`, and the item's fields
with `edit.itemFields(path, item, index)`, which addresses them through the item (`artists[_key=i3].name`), so an
edit stays with its item after an add, remove or move.

```astro
---
import { editable } from "@yl/editor";
const edit = editable(editor ? "artist/list" : undefined);
---
<ul {...edit.list("artists", { label: "Artists", noun: "artist", plural: "artists", min: 1, max: 6, itemLabel: "name" })}>
  {artists.map((artist, index) => (
    <li {...edit.item("artists", artist, index)}>
      <h3 {...edit.itemFields("artists", artist, index)("name", "text", { label: "Name" })}>{artist.name}</h3>
    </li>
  ))}
</ul>
```

| Attribute                   | Source              | Meaning                                                                                       |
| --------------------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| `data-edit-list`            | `"<docKey>:<path>"` | The array, same grammar as `data-edit-field`                                                  |
| `data-edit-list-label`      | `attrs.label`       | Shown in the tag on the outline; default the path's last name                                 |
| `data-edit-list-noun`       | `attrs.noun`        | "Add {noun}"; default `item`                                                                  |
| `data-edit-list-plural`     | `attrs.plural`      | Messages like "No {plural} yet"; default the noun plus "s"                                    |
| `data-edit-list-min`        | `attrs.min`         | Remove is inert, with its reason, at this many items; default 0                               |
| `data-edit-list-max`        | `attrs.max`         | Add and Duplicate are inert, with their reason, at this many; default none                    |
| `data-edit-list-order`      | `attrs.order`       | `manual` (default) shows Move up and Move down; `data` (you sort, e.g. by date) shows neither |
| `data-edit-list-duplicate`  | `attrs.duplicate`   | Present: each item offers Duplicate (default off)                                             |
| `data-edit-list-item-label` | `attrs.itemLabel`   | The field name whose text names an item in labels and messages; else "{noun} {position}"      |
| `data-edit-list-key-by`     | `attrs.keyBy`       | `value`: a value list, ordered by `data-edit-item-value` (see Value lists below)              |
| `data-edit-item`            | `edit.item(...)`    | One item's full address, `artists[_key=a1]` or `artists.3`                                    |
| `data-edit-item-value`      | `edit.item(...)`    | A string item's value; read in a value list only (elsewhere ignored)                          |
| `data-edit-item-label`      | `attrs.label`       | `edit.item(..., { label })`: names a value list's item; else "{noun} {position}"              |

`edit.list` throws a `RangeError` for a `min` or `max` that isn't a whole number of 0 or more, or a `min` above `max`.

Add needs the item's starting value, which the page can't carry, so it comes from `mountEditor`:

```ts
mountEditor({
  lists: {
    "artist/list:artists": {
      newItem: () => ({ name: "New artist", line: "", visible: true }),
      focusField: "name", // default: the item's first field
    },
  },
});
```

**How a list is dressed** (rulings on #28, edit lists: add, remove and reorder keyed array items):

- **Keyed items, with fields addressed by key** (`itemFields`) get the full list chrome. A field addressed by position
  inside a keyed item (`artists.2.name`) would name another item after an add, remove or move, so that list keeps the
  one outline and grid with every field editable but no toolbar, Add or Undo, and `console.warn` names the field. The
  chrome never rewrites an address.
- **Keys are the content's.** The chrome never invents a key for a stored item; only an item it adds gets one.
  Require them in the schema with `keyedItems(itemSchema)` from `@yl/editor`: the store then refuses an item
  without a usable, unique `_key`, with an error that says a key must be provided. Key existing content once with
  `addListKeys(payload, paths)` in the registry entry's `migrate` (bump its `version`): it is pure, keying by place
  (`k0`, `k1`, …), so every read sees the same keys until the next save stores them.

  ```ts
  const entry: RegistryEntry = {
    type: "page",
    collection: "pages",
    version: 2,
    schema: z.object({ artists: keyedItems(z.object({ name: z.string() })) }),
    migrate: (from, payload) => (from < 2 ? addListKeys(payload, ["artists"]) : payload),
  };
  ```

  A list with an item rendered without a key keeps the one outline and grid, every field editable, but no toolbar,
  Add or Undo, and `console.warn` tells the site's developer to give each item a `_key`.

- **A list inside another list's item** gets no list chrome of its own: its fields are cells of the outer item's row.
- **A list rendered more than once** gets list chrome on every copy. A change in one is one write, and every copy shows
  it. Add and Duplicate match the page's copies to these in page order.

A list with no `newItem` offers no Add but can still move, duplicate and remove. When `newItem` returns no `_key`, the
chrome adds one (10 characters of `[a-z0-9]`), and Duplicate gives the copy a new one. These are the only items the
chrome creates (see docs/paths.md).

**How it behaves.**

- In edit mode the list gets one dashed outline, with a tag on its bottom edge at the end of the line ("Artists · 3 of
  6"; the right, or the left in a right-to-left page). Toolbars, chips and field badges sit on top lines and above
  fields, so they rarely meet it, and where they do (a small `--cms-list-pad`, a very short last line) the control
  paints over the tag, never under it; an item at rest (a card's shadow, a small pad) paints under it, except on a touch screen, where every item sits above
  it (#74). A tag wider than the list cuts its label with an ellipsis and keeps its
  count. A thin dashed line
  separates each item from the next, and each field from the next inside an item; fields in a list lose their own
  outline. Nothing nests or crosses. A field's hover, editing and focus states are solid and drawn inside it. A field
  that is saving, failed, ready to save or missing something is outlined in that state's colour, thin at rest and thicker
  with focus or while it is edited, so the width says which field you are on (#116). The lines
  are placed from the boxes on the page, through custom properties, and redrawn when the list or a field resizes.
- The axis is read from the items' boxes too. In a column the lines between items are horizontal. In a row they are
  vertical. In a wrapping grid they run both ways, still inside one outline. The toolbar sits on the item's top line:
  at its right in a column, as before, and at its top left in a row or grid. The chrome adds `cms-list--row` or `cms-list--grid` to the list (a column gets
  neither). In a row or grid, give the Add row a line of its own (`.my-list > .cms-list__add { flex-basis: 100%; }` or
  `grid-column: 1 / -1`); otherwise it is laid out as a cell of the last line.
- Drag to reorder: press the handle (`.cms-item__grip`) with a pointer and move. The item follows the pointer on the
  page and nothing is written until you let go. The drop is one `move` write, like Move up and Move down, placed next
  to the item it now sits after (by `_key`), so items stored but not shown keep their places. Markup of yours between
  items ends up where Move up and Move down would leave it. Only the pointer that started the drag moves it or ends
  it. Dropping it where it started writes nothing. Escape, a cancelled pointer or a failed write puts it back. Move up and Move down
  stay as the single-pointer alternative (WCAG 2.5.7). With focus on the handle, Arrow Up and Arrow Down move the item
  one place. While the list is updating, a drag is refused with `listBusy`.
- Each item has a toolbar on its top line: the drag handle and Move up and Move down (in a `manual` list), Duplicate
  (when on) and Remove, 44px each. One item at a time shows its toolbar, with a tint on the item, across all the lists
  of the page (#105): the item you point at, else the one holding focus. Focus or a key press brings it back to the
  focused item until the pointer moves again. An item counts as pointed at anywhere in its cell (the area that gets the
  tint), so there is no gap to cross on the way to its toolbar, and it keeps the toolbar while the pointer heads for
  it across a neighbour's corner. The pointer turning away, stopping for 300ms or pressing hands over to the item under
  it. A tap that brings a toolbar up never also presses the button that appears under it: a button acts on a pointer
  only when the press began in its toolbar. A scroll under a still mouse changes nothing until the mouse moves. While an item is dragged, its toolbar is the
  one that shows. Escape hides a toolbar that pointing brought up, until the pointer leaves the item and its toolbar;
  it does nothing here while a field, a sheet or a drag uses it, or with focus inside that item. It is one Tab stop (`role="toolbar"`), with Left,
  Right, Home and End between its buttons, and it comes before the item's fields in Tab order. On a device without
  hover (`@media (hover: none)`) each item shows a chip ("⋯ 2 of 3") on its line instead, and pointing at an item shows nothing; tapping the chip opens the toolbar
  and closes any other open one on the page, and Escape closes it. Known limits: a list its page clips can cut a
  toolbar off; a long, shallow path across a wide column can still lose it; two mounts on one page can show one each.
- The Add button is the list's last row, in the empty state too ("No artists yet."). Add puts the new item last and
  opens its first field with the text selected. Duplicate puts the copy straight after the original and opens it the
  same way.
- An inert button (the first item's Move up, Add at `max`, Remove at `min`) stays focusable with
  `aria-disabled="true"` and announces why when pressed. Add's reason is also on screen beside it.
- Remove takes effect at once. Each removal can be undone for its own 15 seconds: a toast offers Undo, and so does a
  button in the list's last row, right after the items, so Tab from the list reaches it (`.cms-list__undo`). In that
  time Ctrl+Z or ⌘Z with focus in the list (not in a field being edited) undoes that list's last removal. Nothing
  pauses or extends another removal's window. Undo inserts the same item, `_key` and all, where it was, and puts its
  own element back in every copy. If another editor changed the document meanwhile, Undo writes nothing, the removal
  is dropped and a toast says the item can no longer be put back (`undoConflict`). Discard and Restore forget the
  removals of their document. A value that failed to save, or was still queued, inside the removed item has nowhere
  left to go: it is dropped, and the toast says so (`removedDroppedToast`).
- Focus after each operation: a move keeps it on the same button of the moved item, or its other move button once
  that one is inert; a drop or an arrow key on the handle keeps it on the handle; Remove moves it to the item now in that place, else the one before, else Add; Undo to the
  restored item's toolbar. Each one is announced in the polite live region (`itemMoved`, `itemAdded`,
  `itemDuplicated`, `itemRemoved`, `itemRestored`).
- In an `order="data"` list you sort the items. Once a field save inside one of its items has settled, the chrome
  reloads the list's markup from the page in the background. Several saves give one reload, and the reload never makes
  the list busy. It never replaces markup that holds focus or a pressed pointer, except the saved field itself. So if
  focus is still on the saved field (Enter in a date), the item moves at once, focus follows the field, and the new
  place is announced (`itemSorted`: "Winter Warehouse is now at position 3 of 4."). If the editor has moved on inside
  that document's lists (another field, Add, an item's toolbar), the reload waits until focus and pointer have left
  them. It then swaps without moving focus, and announces. A reload that fails or times out is dropped without a
  message. The order on screen then catches up at the next save or page load.
- Every operation is an `array` write (`insert`, `move` or `remove`) on the document's write chain, after the saves
  queued before it, with `expectedVersion`. Its index is read from the stored array at that moment, by `_key` when the
  item has one. A conflict writes nothing, shows `actionConflict` and catches the page up, as Discard does.
- **Move, Remove and Undo use the page's own markup**: after the write the chrome puts the items' elements in the stored
  order (and takes a removed one out), with no request to the page. When the items don't share one parent (each is
  wrapped in markup of yours, an `<li>` around a card), or an item has no element, the chrome asks the page instead,
  as for Add.
- **Add and Duplicate need markup the page hasn't rendered**, so after the write the chrome requests the page again
  (`GET location.href`, same-origin credentials, `cache: "no-store"`, given up after 15 seconds), finds every element
  with the same `data-edit-list` as the document's lists and swaps them in. It does the same when Discard, Restore or a
  conflict replaces the document's content. Only the lists are swapped (a list nested in another comes with it); every
  other field keeps its state and any open editor, and swaps run one at a time. A field value still saving or failed,
  and its state, are put back on the new markup. Your page must therefore render the draft for an editor, as it already
  does on a reload. If the response has no such list, or doesn't come, a toast (`listReload`) offers Reload.
- While a swap is on its way, nothing inside the document's lists (nested lists included) acts or opens; a press
  announces `listBusy` ("Updating the list…"). Focus moves after an operation only if the editor hasn't opened
  something else meanwhile.
- A list whose document the editor can't edit gets no list chrome; its fields show as locked.
- The chrome adds `.cms-list` to the list and `.cms-item` to each item, and its own `.cms-root` children:
  `.cms-list__frame` (the outline and `.cms-list__tag`), `.cms-list__add`, and in each item `.cms-item__tools`,
  `.cms-item__band` and `.cms-item__sep`. While editing, the list is its own stacking context (`isolation: isolate`)
  and each item gets `z-index: 1` (2 while its toolbar shows, 3 while dragged; on a touch screen, where every
  chip shows, 2 at rest and 3 while open or dragged), so toolbars and chips paint
  above the outline, the lines and the other items. The active item wins: an open toolbar wider than its cell covers
  part of the next item's chip while it is open, and its band's tint can lie over half of a neighbour's control (it
  never takes a tap). These rules have zero specificity, so a `z-index` of your own on
  items wins: keep it at 1 or more while editing, or the outline is drawn through the toolbar again. A host element
  positioned inside the list, between items, needs `z-index: 2` to rise above items at rest (3 on a touch screen), 3 above the one showing its toolbar, and 4 above an
  open or dragged one, and
  nothing inside the list rises above content after it. A list element with `display: contents` is not supported.
  The tag reaches about 25px below the list's box, so an ancestor with `overflow: hidden` that ends closer than that
  clips it, and a positioned element with a background just below the list can cover its lower half. Known limits:
  leave about 4rem between a list and a list below it, or the lower list's first toolbar (or touch chip) can sit over
  the upper list's tag; a list that ends the page can have its tag behind the editing bar; and in a host string that
  mixes text directions, the tag's pieces (the label and the text around it) are laid out in the tag's direction, not
  reordered as one run of text. A border on an item is
  allowed too: its band, toolbar and lines sit inside it.
  An inline item (a `display: inline` `<a>` or `<span>`) on one line is measured from its border box less its borders.
  An inline item that wraps onto a second line, and an inline item's own size changes (only the list's resize or the
  window's repaints it), are not supported: give items `display: block` or `inline-block` in edit mode. In a column,
  the toolbar's right edge is the list's right edge, also for an item narrower than the list. Leave room between items for the toolbar on the line between them, for
  example `.my-list.cms-list { gap: 3.75rem; }`: the chrome never changes your layout, so with a smaller gap the
  toolbar overlaps the items next to it. The outline is added at the end of the list and each item's toolbar at the
  start of the item (it comes first in Tab order), so in edit mode an item's `:first-child` is the toolbar, and a `:last-child` rule on the list's children can match
  the outline instead of the last item (the Add row comes after it when there is one). A border
  on the list is allowed. Done and `destroy()` take it all out again. A list write that lands after `destroy()` still
  puts the items in the stored order when the page's own markup can show it, but never asks the page again (an Add or
  Duplicate, a conflict's catch-up, a swap queued behind another), never writes a field's state, and says nothing: no
  toast for a failure or conflict (as for Publish, Discard, Restore and Unpublish), no announcement, focus or Undo.

#### Stacked lists

A slideshow, carousel or tabbed panel keeps its items stacked in one box, often full-bleed under `overflow: hidden`
(#83, keyed lists on stacked, clipped or full-bleed hosts). Declare it, and the chrome shows one item at a time and puts
the list's index in the editing bar instead of per-item tools:

```astro
<ul {...edit.list("hero", { label: "Slides", noun: "slide", itemLabel: "title", layout: "stack" })}>
```

`layout: "stack"` writes `data-edit-list-layout="stack"`. Markup decides it: the chrome never guesses a stack from
layout. Policy and rulings: `docs/specs/2026-12-83-stacked-lists-policy.md` (D7 and B1–B24 are the current design);
boards: `docs/specs/artefacts/2026-12-stacked-lists.html`, `2026-12-stacked-lists-addendum.html` and
`2026-12-stacked-lists-where-the-strip-lives.html`.

**What the editor gets.**

- **On the page:** one dashed frame inside the list's own box (inset by `--cms-list-pad`, more for a rounded list), with
  a hairline halo (`--cms-list-halo`) so it reads over a photo, and the tag (`{label} · {count} of {max}`) inside it at
  its top inline end. The frame scrolls with the page. The chrome shows the current item and hides the others
  (`visibility: hidden`) while editing; only its fields are reachable.
- **In the editing bar:** a row with the list's name, a chip per item (its number and name, from `itemLabel`, else
  `{noun} {position}`), Add, and the current item's tools (earlier, later,
  duplicate, remove). The row is part of the bar, so the host's CSS never reaches it and a write never rebuilds it. On a
  phone the chips scroll with a fade at each scrolled edge, and the current chip's `···` swaps the chips for the tools,
  each icon over its word, with × (Close actions) first.
- **Which list the row shows:** the stacked list you last worked in (focus or a click inside it) while at least a
  quarter of it is on screen; otherwise the one with the most of its box on screen. Its frame gets a solid ring. The row
  appears when a quarter of a stacked list is on screen and leaves when less than a tenth is (and focus is outside). On a phone it hides while you type in a text field.

**Keyboard and touch.** After the current item's last field, a "Go to {noun} index" button (visible on focus) moves
focus to the current chip in the bar. The row is one Tab stop: arrows move between chips and tools (mirrored right to
left), Home and End go to the ends, Enter or Space shows a chip's item, and Enter on the current chip focuses its first
editable field in page order (never a locked one; with none, focus stays on the chip). Esc closes the phone tools,
then returns to the field you came from by the skip button, or, if that item is no longer current, to the current
item's first editable field (with none, Esc does nothing here). A mouse drags a chip to
reorder it; with a finger or a pen, reorder with Earlier and Later.

**What your page must do (the editor markup contract).** When the server renders for an editor:

- render every item paintable and reachable: no `display: none`, `opacity: 0`, `visibility: hidden`,
  `pointer-events: none`, `inert` or `aria-hidden` on inactive items, and put the first item on top with your own CSS;
- force no `visibility` on an item's descendants (Tailwind's `visible`, for example): the chrome hides an item with
  `visibility: hidden`, and a descendant with its own `visibility: visible` paints over the current item and takes
  clicks and focus;
- run no autoplay and no slide navigation of your own (pause the slideshow);
- make the list fill the box that clips it (`position: absolute; inset: 0` inside the hero, for example): the frame is
  drawn inside the list's own box;
- render one copy of the list (a site with a desktop and a mobile copy renders one of them while editing; a second
  copy is left undressed, with a console warning);
- select items in your stacking rule by `[data-edit-item]` or your own class, never `> *`: the chrome adds children to
  the list too.

Add and Duplicate swap the list for fresh server markup, so this has to be the server's editor render, not a script
that runs once. Visitors keep your slideshow unchanged.

**What the chrome adds.** On the list: `cms-list cms-list--stack`, the frame, and the skip button's plain `li` (or
`div`) appended last, so a `:last-child` rule on your last item stops matching while editing. On items: `cms-item`, `cms-item--stacked`, and `cms-item--current` on the shown one. `aria-current` goes on the chip in the bar, never on your markup. Done and
`destroy()` take all of it back, including a `class` attribute your item never had.

**Lifecycle.** On Edit the current item is the one holding a focused field, else the first. Add, Duplicate and Undo
show the new item only if you haven't switched or started typing since; removing the current item shows the next (else
the previous). A move, a drop, a refused write, Discard, Restore, a catch-up, a swap or a refresh keeps the current item
by its key, else the nearest one, and the row keeps its place and focus. Go to field on a field in a hidden item shows
that item first. Discarding a never-published document undresses the list, as Done. Switching between the phone row and
the wide row closes the phone tools. Done empties the row; the next Edit fills it again. A removal is undone from the notice's Undo or with Ctrl/⌘+Z,
which also works while focus is in the row. The restored item lands on the stack, and is announced there, whichever
copy of the list the undo found first. An undo pressed in a plain copy of the list (its Undo, or Ctrl/⌘+Z with focus
in it) still lands on the stack, but is announced in that copy and focuses the restored item's toolbar there.

**Warnings** (`console.warn`, once per kind per list per mount): a layout on a value list or an unknown layout value
(ignored); the current item is hidden by your page (it breaks the contract above); a hidden item has a descendant
with its own `visibility: visible` (`host-shows`, it breaks the contract above; read one event late, at the next
switch or at Done, from the items already hidden at the previous one, so a fade has time to end, and never on your
first item shown); a second copy of the same stacked
list (left undressed). Which copy is the stack is read from the markup alone: a copy that isn't inside any list item
(`data-edit-item`) beats one inside an item, and markup order decides within each group. A copy inside an item is the
stack only when the page has no top-level copy and its outer list isn't editable; when it is, the copy is a cell of
that list and there is no stack.

**Known limits.** The iPhone notch and home indicator are unproven on a device. A list larger than the box that clips
it gets a cut frame. A list scaled by a CSS transform draws its frame at the scaled size. A field in the frame's top
inline corner sits under the tag. A list nested
in an item stays undressed. A slider that moves a track by `transform` still gets the frame and the row, but showing
the current item is yours. Chips carry names, not pictures. With two copies inside items and none at the top level, a
change of their outer lists' access can move the stack from one to the other. A hidden item's descendant your CSS makes visible stays
painted over the current item: the chrome only warns. A switch or Done within a fade's duration can miss that warning, or
give it for a descendant still fading.

#### Value lists

A value list orders an array of unique strings in place, such as the document slugs a page lists in a chosen order
(#68, reorder an array of document slugs in place; the ruled contract is
`docs/specs/artefacts/2026-12-value-lists-contract.md`). Its membership comes from your documents, so it offers only
the drag handle, Move up and Move down: no Add, Duplicate, Remove or Undo. Opt in with `keyBy: "value"`, render each
item with `edit.item(path, value, index, { label })`, and leave a card you pin out of `edit.item`.

The portfolio's projects index renders the lead, then `project_order` without it, then projects not yet in the order,
newest first:

```astro
---
import { editable } from "@yl/editor";
const edit = editable(editor ? "settings/site" : undefined);
const listed = order.filter((slug) => slug !== lead && projects.has(slug));
---
<div class="cards grid" {...edit.list("project_order", { label: "Projects", noun: "project", keyBy: "value" })}>
  <Card project={projects.get(lead)} />
  {listed.map((slug) => (
    <article class="card" {...edit.item("project_order", slug, order.indexOf(slug), { label: projects.get(slug).name })}>
      <Card project={projects.get(slug)} />
    </article>
  ))}
  {unlisted.map((project) => <Card project={project} />)}
</div>
```

`edit.item` keeps today's address (`settings/site:project_order.2`) and adds `data-edit-item-value` for a string
value, plus `data-edit-item-label` when you pass `label`. Require unique values in the schema with
`uniqueItems(z.string())` from `@yl/editor` (optional): the store then refuses a value stored twice or an empty one,
with a message naming it, and a draft read of stored duplicates fails until the entry's `migrate` removes them, as
with `keyedItems`. Without it, duplicates resolve to the first match.

**How it behaves.**

- The chrome orders only the items that are on the page, stored at the path and not `inert`. Each one gets the handle,
  Move up and Move down. Every other item (the pinned lead, a project not stored yet, a filtered card) keeps the markup
  you rendered, gets no toolbar and is never a neighbour for a move. The tag ("Projects · 4") and "position N of M"
  count orderable items only. An empty list shows the outline around its box and the tag; one item shows its toolbar
  with both moves inert.
- **The look** (option B, ruled after review round 3; the decision record is
  `docs/specs/artefacts/2026-12-value-list-geometry.html`). The outline is drawn around the list element's own box,
  padded by `--cms-list-pad` above and below, so every card in it is inside, ordered or not and however deeply nested:
  the pinned lead, unstored and inert cards, and cards rendered without `edit.item`, in a wrapper of yours or not.
  Each orderable card gets a band: its own border box plus `--cms-list-pad` on every side, tinted while its toolbar shows,
  with its toolbar centred on the band's top edge at the card's left. Nothing else is drawn: no dashed lines between
  cards or between the fields of a card, and the list gets no `cms-list--row` or `cms-list--grid` class. Each band
  depends on its own card's box only, so no other card (a lead spanning two rows, one stored card per row) moves it.
  The chrome measures the list and its orderable cards and watches only those for size changes. Keyed lists keep their
  lines, axis and bands.
- A move is one `array` `move`. The press names the moved value and its new neighbour among the orderable items: Move
  up goes before the previous one, Move down after the next one, a drop after the item it now follows (or before the
  one it now precedes when first). The index pair is resolved by value on the stored array when the write goes out,
  after the saves queued before it, with `expectedVersion`. Stored values the page doesn't show keep their places and
  their relative order. A drag reads the list's direction (a column, a row or a grid) from the orderable cards' boxes
  once, when it starts; a layout that changes during the drag (a rotation, a breakpoint) is not followed until the next
  drag.
- After the write the chrome puts the orderable items' own elements in stored order among the places they held, with
  no page request. Unstored and inert items stay where they are, and so does your markup between items. Items that
  don't share one parent (a wrapper around each card) are swapped in from the page instead.
- If the moved value or its neighbour has left the stored array by the time the write goes out (a Discard or Restore
  ran first), nothing is written, the polite live region says `itemMoveGone` ("Scout couldn't move: the saved order
  has changed. The page now shows the latest version.") and the list is swapped in from the page. A conflict behaves as
  for any list (`actionConflict` and a catch-up). A drag that a swap cancels announces `listBusy`.
- A swap that brings a card of a document this session hasn't loaded loads it before dressing the card's fields, so
  they come in editable. The load shares the swap's 15-second limit with the page request: if it takes longer or
  fails, those fields come in locked and the list takes presses again.
- A move that lands after Done or `destroy()` still puts the items in the stored order. That is a content write: no
  chrome comes back. After `destroy()` the page is never requested, so a list with wrapped items keeps the order it
  showed, and a drop stays where it was dropped.

**What your page must do.**

- **Store new values on publish.** The chrome orders only what is stored and never adds a value: add a project's key to
  `project_order` when the project is published. Values of deleted projects stay stored until you prune them; they
  never block a move.
- **Turn `dense` off in edit mode.** The visual order must follow the markup order. `grid-auto-flow: dense`, `order`,
  `*-reverse` and explicit placement aren't supported while editing:
  `.cards.grid.cms-list { grid-auto-flow: row; }`.
- **Lift CSS-only filters in edit mode.** A filtered card that you mark `inert` gets no toolbar. A card hidden by CSS
  alone is still orderable and would move unseen: show it while editing, or mark it `inert`.
- **Bind card listeners by delegation.** A swap replaces the whole list element (a conflict, Discard, Restore, wrapped
  items, `itemMoveGone`, or a write to another list of the same document), so listeners bound to each card are lost.
  Listen on an ancestor outside the list.
- Put `edit.item` on a wrapper when the card itself is a link, button, label, select, textarea or summary. Interactive content inside the item is
  fine: the toolbar comes first.

**Warnings** (`console.warn`, once per list per mount):

- `min`, `max`, `duplicate` or a `newItem` on a value list: ignored.
- `order: "data"` with `keyBy: "value"`: no toolbar.
- Two items with the same value, an empty value, an item without `data-edit-item-value`, an item element that is itself
  interactive (`a`, `button`, `label`, `select`, `textarea`, `summary`), or a field on the list's path (a second writer): the list keeps its outline with no moves.
- An `inert` item: no toolbar on it.
- `data-edit-item-value` in a list without `keyBy: "value"`: ignored, with no warning of its own. Such a list (a list
  of strings) gets the usual warning that its items have no `_key`, which then suggests `keyBy: "value"`.
- No array at the path, or a stored entry that isn't a string: nothing moves.

**Known limits.** Strings only. No featured pick: a pinned card is the host's. There is no undo for a move; Move back
is the undo. The visual order must follow the markup order. With a row or column gap under twice `--cms-list-pad`,
neighbouring bands touch or overlap; it shows only as a larger tint on the hovered card and is not guarded, so give the
list a gap of at least twice the pad while editing. The toolbar sits in the gap above its card: with a row gap under the
toolbar's height (`--cms-control-h`, 44px) an open toolbar covers the last line of the card above, as for keyed lists. A
band follows the card's border box: a card's own margin shows as a gap inside its band.

### Groups

Fields that sit close together, such as a heading over its subtitle or a list of facts, would get one dashed outline
each, and those outlines touch or cross. Wrap them in one element marked with `group()` and they share one outline:

```ts
const about = editable(editing ? "pages/about" : undefined);
const footer = editable(editing ? "settings/site" : undefined);

`<section ${attrs(about.group())}>
  <h2 ${attrs(about("title", "text"))}>…</h2>
  <p ${attrs(footer("line", "text"))}>…</p>
</section>`;
```

`group()` returns `{ "data-edit-group": "" }` in edit mode and nothing otherwise, like every other helper. It hangs off
one document's helper, but a group can hold fields of any document.

- The group gets one dashed outline around the wrapper's box, padded by `--cms-list-pad`, and a thin dashed line
  (`--cms-list-line`) halfway between neighbouring fields: horizontal between fields stacked, vertical between fields
  side by side, both in a wrapping grid. Lines run the outline's full width, so markup of yours inside the wrapper,
  such as a label, sits inside the outline. What inside it is editable is yours to decide.
- Fields in a group lose their own outline. Hover, editing, focus and a field's state look as they do in a list item:
  solid, drawn inside the field. The badge is unchanged. There is no tint and no extra Tab stop.
- A locked field stays in its group, with its muted badge and reason. The outline is muted only when every field in
  the group is locked.
- Which fields form a group is decided from your markup when the chrome scans the page, again after a list's markup
  is replaced and on a refresh: the fields inside the wrapper, not those in a list, nor those of a document the editor
  doesn't have (one the store didn't return, or one a Discard deleted). Those keep their own outline. Layout never changes it. A group of fewer than two such fields draws nothing: its field looks like any other.
  A field hidden at some width keeps its group: the outline still goes round the wrapper, with no line beside it.
- A group never holds a list or sits in one. A wrapper that contains a `data-edit-list` is ignored and its fields get
  their own outlines. A `data-edit-group` inside a list, in an item or between the list and its items, is ignored, and so is one on a
  field's own element. In a group inside a group, the outer one wins
  and the inner one is ignored. An inline wrapper (`display: inline` or `contents`) is ignored too, because a box that
  wraps over lines has no one rectangle to outline: use a block or `inline-block` element. It is checked when the page is scanned, so keep it that way at every width in
  edit mode: a wrapper that turns inline at a breakpoint is not supported. Each case is named by a
  `console.warn`, once per mount.
- Any two dashed outlines that cross (a field's, a group's or a list's) are named by a `console.warn`, once per pair
  per mount. The chrome checks again when the page resizes. Hidden fields are skipped.
- The outline and lines are placed from the boxes on the page, through custom properties, and redrawn when the group
  or a field resizes. Style them through `.cms-group` and `.cms-group__frame`; while editing, each
  field in the group carries `data-cms-member`. They are added at the
  end of the wrapper, so in edit mode a `:last-child` rule of yours on the wrapper's children matches a chrome node
  instead. A border on the wrapper is allowed. The outline's distance is `--cms-list-pad`, set where the tokens are, on
  `.cms-root` or on the outline itself (`.cms-group__frame`, `.cms-list__frame`): `0` puts it on the wrapper's edge, and
  any length works (`1rem`, `calc()`). Set on the wrapper it has no effect, because the outline declares its own.
- The outline sits outside the wrapper's box, so a wrapper that clips (`overflow` other than `visible`) hides it. A
  `console.warn` names such a wrapper.

The design is `docs/specs/artefacts/2026-11-field-groups.html`.

### Scheduling

`scheduling: true` adds an optional "Publish at" input to the Publish sheet (`datetime-local`, in the browser's time
zone). It is off by default because a scheduled draft goes live only when something runs `publish-due`, so without that
it would silently never publish. **A host that turns it on must run `POST {base}/publish-due` on a schedule and read
`failed` from the response**: a document that failed stays scheduled and is retried on the next run, and nothing else
tells anyone. See docs/http.md.

When set, the button reads Schedule and sends `at` as an ISO string with offset. The document stays in the change count
until it goes live. Past times are refused: the input carries `min`, and because `min` isn't enforced on typed values or
by a clock that has moved on, the time is checked again on every change and at Confirm. A past time or a half-typed
date disables the button, and a line under the input says why: `scheduleInPast` at once, `scheduleIncomplete` once
focus leaves the input while it is still half-typed (every date is half-typed while it is typed). The input gets
`aria-invalid="true"` and is described by the line, which is announced once when it appears. The line clears on the
keystroke that finishes or empties the date.

### Publish readiness

When a registry entry has a [`publishSchema`](store.md#publish-only-rules-publishschema), the Publish sheet says what
each document still lacks before anyone presses Publish.

- **When it asks.** Each sheet row asks `POST publish-check` when the sheet opens, after that document's pending writes
  finish, beside its diff fetch. It asks again on Retry, and when a save, list change, catch-up or version-moving
  refresh of that document lands while the sheet is open (the old answer shows muted, `readinessStale`, until the new
  one lands). Closing the sheet by any route, Discard, Restore or losing publish access aborts it. Nothing asks in the
  background, on Edit or on a timer. At most four checks are in flight, one per document; only the newest answer of a
  row renders.
- **Not ready.** A draft that fails its own schema is not ready either, on any host, with or without `publishSchema`
  (ruled 2026-12-15). The row lists the host's own messages (the `publishSchema`'s zod messages: owner copy stays in the
  host's schema), each with Go to field. An issue is matched to the field at its path or the nearest one above it; failing that, to the page's
  fields under it (an issue on a missing `cover` reaches `cover.desktop` and `cover.phone`: Go to field focuses the
  first). An issue with an empty path (a root-level `refine`) is about the whole document: it shows its message
  only, with no button, note or warning. Any other issue that reaches no field on the page reads `readinessOffPage`
  and warns once per document per mount. A publisher without edit access sees the messages and `readinessLocked`
  instead of the button.
- **Publish all skips** a not-ready document and says so: Confirm reads `publishSome` ("Publish 2 of 3"), or
  `scheduleSome` with a time set, a line under the rows says what stays a draft, and a toast after the run names the
  held documents (`readinessScheduledSkipped` when a time was set), with `readinessShow` to reopen the sheet on all
  of them. After a run where some publishes also failed, the failure toast adds `readinessHeldAlso` with the held
  documents. The toast's `readinessShow` goes away on Done. A document that loses publish access during the run is
  left unsent and named as not done. When nothing is ready, Confirm is disabled and
  `readinessAllHeld` says why. A not-ready draft is never scheduled.
- **A check that fails** (network, 5xx, or 10 s for the request itself, counted once the document's saves have
  finished) shows `readinessFailed` with Retry and never blocks: the server refuses
  a rule break anyway, and its `422` (`rule: "publish"`) draws the same row.
- **Focus** never drops to the page: when Confirm turns disabled while focused, or a focused row leaves, focus moves
  to the first Go to field, else to the sheet.
- **Go to field** is offered only while editing (a sheet opened outside it, after a conflict, lists the messages
  alone). It closes the sheet, scrolls the field into view and focuses it, without opening its widget. The only thing
  it writes to host markup is the field markers' `data-cms-state` (below). A Discard or Restore while the sheet is
  open asks that row's check again. A `403` from the check counts as losing both rights, and the row leaves the sheet.
- **Field markers.** Go to field also marks every field of that document that is missing something. A marked field shows
  `data-cms-state="unready"`, a solid `--cms-warning` outline, whenever it would otherwise be idle or saved: saving,
  failed, uploading and ready to save show instead while they last. The field under the pointer, else the focused one,
  shows your messages in the badge in place of its label. The messages also come first in the field's description, so a
  screen reader hears them. Blank messages are dropped, and equal ones are said once.
  - Every other marked field that shows `unready` wears a small round "!" (`.cms-sign`) on its top right corner. A field
    shows its message or its sign, never both. The sign is in the chrome's root in `body`, `aria-hidden` and
    `pointer-events: none`, so nothing goes into your markup and it takes no press. It follows its field as the upload
    veil does, and stays inside the window. It is hidden while the field's corner is outside the window or in a slide
    that isn't on show, and while an item's toolbar or chip lies over it. The bar, sheets, popovers, toasts and the
    badge cover it.
  - An issue marks the field at its path, else the nearest one above it, else every field under it. An issue on a
    missing `cover` marks `cover.desktop` and `cover.phone`. A field that is `hidden` or `inert` when Go to field is
    pressed isn't chosen.
  - Saving a field, or a panel writing to it, clears its mark without asking the server again. Adding, moving or
    removing a list's items clears the marks for issues on the list itself; a mark inside a keyed item stays with its
    item.
  - All of a document's marks go when it is published or scheduled, when a check says it is ready, on Discard and
    Restore, when another editor's version arrives, when the editor loses edit access, and on Done and `destroy()`.
  - Known limits. When a rule needs one of two fields, filling one leaves the other marked until the next Publish. A
    duplicate of a marked item isn't marked. A stacked list's index doesn't say which items are missing something. A
    host rule with `outline: none !important` hides the outline; the badge, the sign and the description stay. A field
    clipped by a scrolling container of yours keeps its sign at its corner. A field moved by your own `transform` alone
    is followed again only at the next scroll, resize or content change.
- **No host event.** There is no `cms:readiness` event in this release; a host panel can call
  `ContentClient.publishCheck` itself.
- **Known limit.** A scheduled publish that fails the rule when it comes due loses its schedule (see
  [store.md](store.md#when-a-due-document-fails)); the chrome doesn’t say so yet (#79, tell the editor when the store’s lifecycle rules apply).

### Media fields

The design is `docs/specs/artefacts/2026-11-media-widget.html` (§6 and §8). The default media widget (below) is
registered for `media` unless the host passes its own. The package's content render, `GET media` and the drop guard
run only when the default `media` widget is the one registered. A host widget for `media` gets `cms:change` with the
value, nothing else.

#### The default media widget

At rest, in edit mode, a media field is dressed like any field, plus:

- an empty wrapper gets `data-cms-empty="Add image"` (`mediaAdd`), which `chrome.css` shows through `::before`
  with a minimum height, so it has a box to click; Done and `destroy()` take it off (or give back a value the host
  had);
- its description (`aria-describedby`) says what it holds: empty (`mediaEmpty`), uploading (`mediaBadgeUploading`),
  upload failed (`mediaBadgeFailed`), or no alt text (`mediaAltMissing`);
- the "No alt text" chip, a second badge in `--cms-warning` beside the field's badge, when a value this session has
  loaded has no alt text and isn't decorative. It goes after the badge on its line; if that overflows the viewport,
  before it; if that overflows too, on the next line under it. Never over the badge, and the same in RTL (its gap is
  a physical `margin-left`). A value never loaded (its document not fetched yet) gets no chip;
  the Publish sheet's note covers it.

A popover (a bottom sheet under 40em) with the field's label as its title. What it shows follows the field:

- **Empty, or a value it can't read**: the picker. Choose file (focused) opens the system file dialog through a
  hidden `<input type="file">`, made for each popover, never a Tab stop, and reset after every read. Its `accept` is
  the field's MIME types, or `image/*` when the field gives only extensions or none. Under it: "or drop an image
  here, or paste one" (hidden without hover) and `mediaAccepts` from the field's hints, left out when it has none.
  Cancel.
- **Filled**: a preview of the image already on the page (its `currentSrc`, else `src`; no request), Alt text
  (focused) with its help line, Decorative, then Replace, Remove image (a wrapper field only: an `<img>` or
  `<picture>` field can't be emptied), Cancel and Done. One `GET media` for the value's id, through the session
  cache: an id the store no longer resolves shows the picker with `mediaMissing`; a failed lookup changes nothing.
- **Uploading or processing**: the file's row, its name first (cut in the middle at 32 characters so the extension
  stays; the progress bar's label, `mediaProgressLabel` or `mediaProcessingLabel`, carries the whole name), then `{size} · 42%`, `Finishing…` or `Processing…`; a
  native `<progress>`, indeterminate when the browser gives no total, between every byte sent and the answer, and
  while processing unless the job reports progress; `mediaBusy` while a 503 waits. Alt text and Decorative stay
  writable. Cancel upload, and Done, which is `aria-disabled` until the media is ready.
- **Ready**: the server's render as the preview, `{name} · {width} × {height}`, Alt text, Decorative, Replace, Cancel
  and Done. Opened from a ready background upload it also offers Discard upload.
- **Failed**: the row, the error, Retry (or Keep waiting after a give-up), Choose another file and Cancel. A refusal
  nothing can retry (413, 415, an `invalid` refusal, a lost edit access or a document gone) shows the picker with
  the error instead. A failed job says `mediaJobFailed` with the store's `reason`, or `mediaJobFailedGeneric` when
  the reason is empty. Told outside the popover (the field's toast, the Finish sheet), a failure names the field:
  `mediaFieldMessage`, "{label}: {message}".

Before anything is sent the widget refuses a file whose type the field's `accept` doesn't take (`mediaWrongType`), one
over `maxBytes` (`mediaTooLarge`), and one it can't read: a 1-byte read probe, skipped for an empty file and run
again on Retry, catches a folder, a cloud placeholder or a moved file (`mediaUnreadable`). The percentage is floored,
never 100 before every byte is sent, and never goes back within one send.

Alt text: Done or Enter commits `{ id, alt }` (trimmed) once ready; before that Enter commits nothing and the status
is announced again. Decorative empties and disables Alt text and stores `{ id, alt: "", decorative: true }`;
unticking it gives the typed text back. Replace keeps the old alt text, selected, with `mediaAltCheck` under it until
the editor types. Leaving a filled field untouched, or edited back to its value, writes nothing.

Leaving the popover (a press or focus outside, or anything that calls `handle.commit()`): ready or filled commits as
Done; uploading, processing or failed hands the upload to the chrome with `ctx.continueInBackground` (see Lifecycle:
it finishes there and waits ready to save); the picker writes nothing. Opening the field again mounts from
`ctx.background` with the file, its row and the alt text typed. Esc, Cancel and Cancel upload stop an upload of this
popover (`mediaCancelled` when one was running) and write nothing; on an upload opened from the background, Esc stops
a running one and keeps a ready one ready.

Inside the popover a dropped file or a pasted image uploads (a drop of several takes the first, `mediaManyFiles`; a
folder is unreadable). A clipboard image is ignored when the clipboard also holds RTF, or HTML beyond a single
`<img>`, and a paste into Alt text is always text.

#### Drop and paste on the field, and the drop guard

- **Drop on the field.** While a file is dragged over an editable media field, the field gets `cms-field--drop` (a
  solid accent outline) and the badge reads `mediaDropHere` ("Drop to upload to Hero image"). Moving over the field's
  children doesn't flicker it: drag enters and leaves are counted on the window. Dropping opens the popover and
  uploads the file, as Choose file would: several files take the first (`mediaManyFiles`), a folder is unreadable
  (`mediaUnreadable`), and a drop on a field whose upload is still running replaces it. A locked field gets the usual
  locked badge and no class, and a drop on it says `notEditable` (its reason), inside a list waiting for the page
  `listBusy`, as a click would. A "Files" drop with no file does nothing.
- **Paste on the field.** Ctrl/⌘ V with the field focused and an image on the clipboard opens the popover and uploads
  it, with the same clipboard rule as in the popover (RTF, or HTML beyond one `<img>`, means a copy from Excel or Word:
  nothing uploads). Text on the clipboard is ignored, and a paste while a text input is focused is always text. Checked
  with a real keyboard paste on Chromium, Firefox and WebKit: WebKit fires it on the focused field, and Firefox fires
  it on the body, so the chrome takes the focused field as the target.
- **The drop guard.** While editing, and only when at least one media field of the default widget is dressed, the
  chrome listens for drags on the window. It acts only on drags carrying files from outside the page, in the bubble
  phase, and only when nothing called `preventDefault()` before it: a host's own drop zone handles its drop first and
  keeps it, and a file input keeps its native drop. Anywhere else a file drag gets `dropEffect = "none"` and its drop
  is cancelled, so a missed drop never navigates away to the file. A drag that started in this page (any `dragstart`
  here, such as a page image, which Firefox and WebKit hand over as a file) is never a file drop; `dragstart` inside a
  dressed media field is cancelled, so dragging image A onto field B can't upload a copy. A link dragged over a media
  field (a URL with no file, from another page) is swallowed with `mediaUrlDrop`; elsewhere links are left alone. The
  guard and its listeners go at Done and `destroy()`.
- **How a drag started here is told apart.** While editing, a `dragstart` in the page whose drag already carries data
  (an image, a link, a selection, or a host's own `setData`) gets one more type, `application/x-yl-editor-drag` (an
  empty value), so a host drop zone sees it among `dataTransfer.types` during editing. A drag with no data gets
  nothing written (Firefox would otherwise start a drag the host never had); data a host puts in its own
  `dragstart` gets the type after it, once the event has bubbled to the document. Known limit: a host whose
  `dragstart` calls `stopPropagation()` and had no data before it never lets that happen, so its drag carries no
  type. The mark ends at that drag's `dragend` or
  any drop; a host that cancels its own `dragstart` ends it too, and a file drag entering without the type (one from
  the desktop, after a drag here whose `dragend` never came) ends a stale one. Known limit: a host whose own
  `dragstart` calls `clearData()` removes the type, so in WebKit (which hands a page image over as a file) a drop of
  that drag on a media field would upload the image.
- **The veil.** While a field's upload runs with its popover closed, every connected copy of the field shows a veil
  over its image (or over the field, for an empty wrapper): a `.cms-media-veil` in the chrome's root in `body`, with
  the progress bar and `{name} · {status}` (`mediaVeilStatus`, "big.png · 42%", then "Processing…"). It is
  `aria-hidden` and `pointer-events: none` (the field's description already says it is uploading), `position: fixed`
  from the image's rendered box, and follows it through a `ResizeObserver` (on the image and, while any veil shows, on
  the document root, whose box changes with layout above the field), capture-phase `scroll` and `resize`, and every
  `cms:change` (so every content render), measured once per animation frame. It goes while the field's popover is open, when the upload is ready (the field
  then shows "ready to save" and its outline, never a veil), fails, or stops, and at Done and `destroy()`.

Drop, paste and the veil belong to the default media widget (ruling 5): with a host's own `media` widget, none of them
runs. Chrome tests run in happy-dom; `e2e/media.spec.ts` drives them on three engines with DataTransfers built in the
page (a synthetic drop has no default action, so "doesn't navigate" is proven by the drop being cancelled), real
mouse drags of page images, and real Ctrl/⌘ V pastes. A folder drop can't be built in a page, so only a unit test
covers it.

Focus: when a state change hides the focused control (Choose file or Replace once an upload starts, Cancel upload at
ready, Alt text when it fails), focus moves first to the new state's control: Alt text (Decorative while it is
checked), Retry, Keep waiting or Choose file. Focus left on the page's body while the popover is open (Safari focuses no
button on a click) goes there too. Focus in a control that stays is never moved. Progress is announced at the start,
at 25, 50 and 75% (once each per upload, not per resend), at processing and at ready, only while the popover is open;
errors are announced by their `role="alert"` line, which the popover's `aria-describedby` names.

Previews: the file row shows a local `blob:` preview of the picked file, only up to 20 MB and for a type every engine
shows (PNG, JPEG, GIF, WebP, AVIF, BMP), else the plain tile. A preview that fails (`error`, or `decode()` rejecting)
is the tile, never `mediaMissing`. The first blob `error` or `securitypolicyviolation` turns blob previews off for the
session. The host's CSP needs `img-src blob:` for them. Blob URLs never reach host markup and are revoked when the
popover closes.

#### Markup

```astro
<figure {...edit.group()}>
  <div {...edit("hero", "media", { label: "Hero image", accept: ["image/*"], maxBytes: 40_000_000 })}>
    <img src={hero.src} srcset={hero.srcset} alt={hero.alt} width="1600" height="900" />
  </div>
  <figcaption {...edit("caption", "text")}>{caption}</figcaption>
</figure>
```

What the content render targets is worked out from the markup at every render, never from layout:

- the field element itself when it is an `<img>` or a `<picture>` (with an `<img>` child);
- else its one `<img>` or `<picture>` (an `<img>` inside a `<picture>` counts as the picture);
- an **empty wrapper**: no element children outside `.cms-root` (the chrome's own nodes, such as a list toolbar).
  Host text in an empty wrapper stays beside the image the render inserts.
- Nothing, with a warning and `cms:change` only, for anything else: other element children, more than one image, an
  `svg`, `canvas`, `object`, `embed` or `iframe`, a `<picture>` without an `<img>`, and a media field inside a media
  field (the inner one renders). A `<video>`, or a wrapper holding exactly one `<video>`, is a video field (Video
  fields, below). Content inside a `<video>` (its fallback) never counts as a candidate.

Candidates inside another `[data-edit-field]` are skipped. Use a wrapper for an optional image: an `<img>` field can't
be emptied and has no Remove button. A caption is its own text field, grouped with `data-edit-group` on the figure.

`accept` and `maxBytes` are hints for an early refusal; the server decides. `data-edit-accept` is split on commas,
trimmed and lower-cased, and tokens that are neither a MIME type (`image/png`, `image/*`) nor an extension (`.heic`) are
dropped. Matching is case-insensitive, and a file with an empty type is never refused in the browser. A file of exactly
`maxBytes` is taken. `data-edit-max-bytes` must be digits, a safe integer above 0, else it is ignored with one warning
(`editable()` throws a `RangeError` instead). Sizes show in 1000s (`kB`, `MB`, `GB`), as the server counts, in the locale
of `document.documentElement.lang` (else the browser's); types show as names from a fixed table (`JPEG`, `PNG`, `WebP`,
`AVIF`, `HEIC` …), an unknown one as its subtype in upper case.

#### What the chrome writes and gives back

While editing, the field element gets what every field gets (classes, `tabindex`, `aria-describedby`,
`data-cms-state`), plus `data-cms-empty` while it is an empty wrapper and `cms-field--drop` while a file is dragged
over it; the veil and the badge live in the chrome's root in `body`. Done and `destroy()` take all of it back,
including a `class` attribute the host never had. The content render is the only write that stays, as for text, and it
writes only this:

- On the `<img>`: `src`, `srcset` (removed when the render has none) and `alt` (`""` when decorative). `width` is the
  host's and stays; `height` is set from the new image's aspect ratio only when the host's element had both. Nothing
  else: not `sizes`, `class`, `loading`, `decoding`, `style` or any other attribute. On an `<img>` target the render's
  `sources` are ignored.
- In a `<picture>`: the same on its `<img>`. Each existing `<source>` gets the render's `type` and `srcset` in place and
  loses its own `width` and `height`; only the surplus is added (before the `<img>`, with the first old source's
  `sizes`) or removed. A render `sources` entry with an empty `type` or `srcset` is dropped.
- In an empty wrapper: one `<img>`, or a `<picture>` when the render has sources, inserted before the first child that
  isn't the chrome's, without `width` or `height`; siblings stay. So a host `:empty` rule stops matching. A
  `> img:first-child` rule is not reliable: under a list item, the toolbar can come first.
- For no value (Remove, or Discard to none), a wrapper loses the element it showed. An `<img>` field keeps showing, and
  `cms:change` carries `undefined`.
- An alt-only change (the same id) writes only `alt`, because the host's `src` may be its own crop.

Render URLs are only ever set as `src` or `srcset` of an `img` or a `source`, never as `href` or in CSS. Blob preview
URLs never reach host markup. After Done the page shows the render, not the host's own markup, until it re-renders or
reloads (`onExit: () => location.reload()` fixes that).

`cms:change` for a media field is **cancelable** and fires **before** the write, with
`detail: { key, path, value, render }`. `render` is the render shown, `null` when it couldn't be resolved (`GET media`
failed or doesn't know the id; nothing is written), and `undefined` when there is no value. A host that calls
`preventDefault()` renders it itself and the chrome writes nothing; framework hosts should do that. A host that renders
asynchronously after `preventDefault()` leaves the target and `data-cms-empty` as they were until the next attach. Text
and rich text keep their order (the event after the write, not cancelable).

Renders come from a session cache, kept per document (as `GET media` is gated), filled by upload answers and by `GET media`: lookups in one microtask are one request
per document (split at 100 ids or about 6 kB of query), an id in flight is not asked again, and a late answer never
overwrites a newer render of the same field. Failures and unknown ids are not cached. No render happens after
`destroy()`.

Supported unchanged: `object-fit`, `object-position`, `aspect-ratio`, `sizes`, lazy loading by the browser, a
`<picture>` with type-switched sources. Not supported by the content render: art direction (`<source media>`: while
editing the new image shows one crop at every width), CSS `background-image` fields, and lazy-loader libraries that read
`data-src`. Render those from `cms:change`.

#### Video fields

The design is `docs/specs/artefacts/2026-12-video-media.html` (option A, §2.5) and the build policy
`docs/specs/2026-12-90-video-media-policy.md`. Markup decides: a field that is a `<video>`, or a wrapper holding exactly
one `<video>`, is a video field. Keep the `<video>` in the markup even with no value, and give it a box
(`aspect-ratio` or a height): the chrome never creates or removes a `<video>`, so an empty wrapper is still an image
field. `muted`, `loop`, `playsinline`, `autoplay`, `preload`, `controls`, `class` and aria are the host's.

```html
<div class="cover">
  <img ${edit("still", "media")} src="still.webp" alt="Lantern Festival" />
  <video ${edit("loop", "media", { label: "Cover loop", accept: ["video/mp4", "video/webm"] })}
    poster="loop.webp" autoplay muted loop playsinline>
    <source src="loop.mp4" type="video/mp4" />
  </video>
</div>
```

What the content render writes, only on the `<video>`, and only when a render lands:

- `poster` from the render, removed when it has none;
- with `<source>` children (direct children only): each gets `src` and `type` from `render.sources` in order, in
  place, then `render.src` as a last source unless already listed; surplus sources are added after the last one or
  removed. The video's own `src` is never added. Without `<source>` children: the video's `src`;
- no value (Remove, Discard to none): `poster`, `src` and every `<source>` come off; the element stays;
- then `load()` once, only when a `src`, a source's `src` or `type`, or the set of sources changed (a poster-only change
  doesn't reload). A relative host URL replaced by the same absolute URL counts as a change once.
- A video the host had paused stays paused after `load()`. One that was playing, or whose `autoplay` hasn't started
  yet, is left to the host's `autoplay`. The chrome never calls `play()` on host markup, so a video started by a host
  script (or `controls`) stops at a render: restart it from `cms:change`, or `preventDefault()` and render it
  yourself. A host that holds its loop paused (say under `prefers-reduced-motion`) removes `autoplay`, or pauses again
  on `cms:change`: the media query itself doesn't stop `autoplay` in any engine.
- The same id as the last write writes nothing.

Discard, Restore, Esc-after-save and Take theirs give the host's markup back: every attribute's earlier value and
every inserted or removed `<source>` in its place (a source whose neighbour has gone goes after the last remaining
`<source>`, never after a `<track>`), with at most one `load()`, only on a video still connected and still the field's
target. A host change to `poster`, `src` or a source after the chrome's write is overwritten by the restore, as for
images.

Empty: a video target with no `src` and no `<source src>`. A wrapper holding one gets `data-cms-empty="Add video"`
(`mediaAddVideo`); a bare `<video>` field gets the description `mediaEmptyVideo` only.

The popover for a video field (a `<video>` target, or a field whose `accept` is all video types or the extensions
`.mp4`, `.m4v`, `.webm`, `.mov`, `.ogv`) says video (`mediaChooseVideo`, `mediaDropHintVideo`, `mediaRemoveVideo`),
offers no Alt text or Decorative (the value is stored `{ id, alt: "", decorative: true }`, and no "No alt text" chip,
description or publish note shows), takes no paste, and treats a `<video>` with no `accept` as `video/*`. Its preview
is muted and starts on the poster:

- **Hover mode** (a hover-capable pointer and motion allowed): a mouse or pen over the preview, or keyboard focus on
  its play button, plays it; the chip `mediaPlayHint` hides and the button shows pause (`mediaPauseVideo`). Leaving and
  blurring stop it and show the poster again. Pressing pause keeps it paused until both the pointer and focus have
  left. A touch never plays on hover.
- **Button mode** (touch, or `prefers-reduced-motion: reduce`): the button only (with `mediaTapHint` on touch); only a
  press plays or pauses.
- It stops on close, Replace, a hidden tab and reduced motion turning on. First focus is Done while uploading and when
  ready, Replace when filled. The filled view previews the page video's own source and poster. A local preview runs
  for a file the browser says it can play, up to 50 MB.

Known limits: a still and a loop stacked in one box (the top one takes the click, the other is reached by Tab); no
transcoding, codec detection or duration; a render without a poster shows the first frame the browser decodes; real
iOS is untested (Playwright's WebKit is a desktop build); CSS `background-image` posters, `data-src` loaders and
`<source media>` art direction render from `cms:change`.

#### Warnings

Each is one `console.warn` per field element per kind per mount, re-checked on refresh and swap, like the group
warnings:

- a field that gets no content render (other content, more than one image, `svg`/`canvas`/`object`/`embed`/`iframe`):
  listen for `cms:change`;
- a media field inside a media field (the outer gets no render);
- a `<picture>` without an `<img>`;
- an `<img>` or `<picture>` with `data-src` or `data-srcset` (a lazy loader);
- a render whose kind doesn't match its target (an image render on a `<video>`, a video render on an image): nothing
  is written;
- a `<video>` with a `src` and `<source>` children (`src` wins; the chrome writes `src`);
- a `<video>` with `autoplay` that isn't muted (browsers won't autoplay it);
- a ready video render with no `poster`;
- a video `sources` entry whose `srcset` holds more than one URL (skipped);
- a `<picture>` with `<source media>` (art direction);
- an `<img>` or `<picture>` that is itself a `data-edit-item`;
- an inline or `display: contents` wrapper (the badge and the "!" sign then sit on its image, and the popover
  opens under the image when the wrapper has no box);
- a `data-edit-max-bytes` that isn't a whole number above 0.

#### Values

The stored value is `{ id, alt }`, `{ id, alt: "", decorative: true }`, or `null` (`mediaValue()` from `@yl/editor`, with
`.nullable()` for an optional image). The chrome reads values by hand, without zod, and also takes a bare id string
(legacy) and `{ id }` without alt. A non-string `alt` reads as not written; only `decorative === true` counts. A
non-string or empty id is unreadable: it is never sent to `GET media`, and leaving the field untouched writes nothing.

When the chrome writes a value, it writes `id`, `alt` and `decorative` first, in that order, with `decorative` only
when true, then every other key the stored object had, as it was. A legacy string is always written back as the object.

**Schema note:** make the field's schema `mediaValue()` (or one that takes the object) before editing legacy string
values. A schema that refuses the object shows `invalidValueKept`, not a Retry.

The publish diff shows a media field as one line at its path (keyed list paths are mapped to the diff's index paths):
"new.jpg (was old.jpg)" from the filenames, falling back to ids when the publisher can't read `GET media` (a `403`) or
both names are equal. An alt-only change shows the alt.

#### Lifecycle

What happens to a field's upload, or any widget's background task (`ctx.continueInBackground`, see Widgets). A
background upload finishes in the background but never saves by itself: it waits for the editor's word.

- **The field** shows one state, worked out from its save and its task, in this order: save failed or conflict, task
  failed or given up (`data-cms-state="failed"`), uploading or processing (`data-cms-state="uploading"`), ready
  (`data-cms-state="ready"`, a solid `--cms-success` outline), saving, saved, idle. A field marked as missing something
  shows `unready` in place of the last two (Publish readiness). The task never touches the save
  queue: `ctx.unsaved` stays about saves.
- **Ready, popover open**: a task that finishes while its popover is open is the popover's. The widget takes the ready
  state, and Done or leaving commits it through the usual commit path (`ctx.commit`, or handing the ready task back
  through `continueInBackground`, which is leaving).
- **Ready, popover closed**: the field becomes a ready entry holding the value, and nothing is written. Its badge reads
  `mediaReadyBadge` ("Hero image · ready to save", on `--cms-success`), and a badge already showing changes with it. A toast `mediaReadyToast` ("Hero image is
  ready.") offers `mediaSave` and `mediaOpen` and stays until the editor acts. It never replaces an error toast with
  actions; it only announces then. With several ready entries the toast names the newest, and the others show by
  their badges. A task that becomes ready or fails while its popover is open or opening, or ready while a Publish
  sheet is open, is told once that has gone: each failure, and one ready toast for the newest.
- **Save** commits the ready value through the same rule as a widget's commit: unchanged sends nothing, a value marked
  by a catch-up is held as a conflict, an item gone meanwhile gets `mediaItemGone` (a `path` error from the save says
  the same, never a Retry), else it is saved, with the usual Saved toast. **Open** opens the field from the ready
  entry (`ctx.background` is the task): Done saves it, Cancel or Esc keeps it ready, and the default widget's Discard
  upload drops it (internally `discardBackground(ctx)`; not exported yet). Esc on a task that is still running stops it, as before.
- **A widget that has closed** (it committed, cancelled or was closed from outside) and then calls
  `continueInBackground(task)` gets `task` aborted: nothing would own it. A task that is already the field's is left
  alone.
- **A task whose `done` rejects** for any reason other than an abort fails with `mediaServerError`, and the toast
  says so, with Open: opening the field again starts afresh (the Finish sheet puts the same Open on that upload's line). An abort the chrome didn't issue (an `AbortError`, or a media task
  aborted by a reopened widget's Cancel upload) is an abort: the field goes back to idle, and nothing is told.
- **A task handed back as it finishes** is the widget leaving with it, so it is saved, not left ready. An upload
  already ready is settled synchronously at the hand-over; any other task whose `done` has already settled is
  settled on the next microtask, unless a sheet opens first (then it is a ready entry the sheet lists). `done` must
  be a native `Promise` for this: a thenable's extra turns can land after that microtask, and its value then waits as
  a ready entry. A task handed back while a write to its list is on its way is offered once that write settles.
- **Done** commits an open widget first (an upload it holds goes on in the background). If anything is uploading,
  processing or ready, the Finish editing sheet shows before anything is torn down. It lists them all (ready ones as
  `mediaReadyPendingOne` or `mediaReadyPending`). While anything runs: Keep uploading (also Esc and Close) stays in edit
  mode; Stop and finish aborts the running and failed tasks and writes nothing: with ready values left the sheet
  switches to Save and finish / Discard upload, else Done goes ahead. Only ready
  values: Save and finish saves each, then Done goes ahead once the saves settle (one that fails or is held as a
  conflict keeps edit mode, with its toast); Discard upload drops them, then Done. The sheet follows the uploads while
  it is open: the last one becoming ready switches it to Save and finish; the last one failing keeps it open with the
  failures, one Retry that retries each failure that can be retried, an Open on the line of each upload that broke
  (its `done` rejected), and Stop and finish. Save and finish over a write to a ready upload's list still on its way
  says `listBusy` and waits for the editor to press it again. It never finishes by itself, and closes if what it listed went another way.
  `onExit` runs only once Done has finished. Done drops failed tasks and their toasts, so nothing uploads or waits
  while not editing.
- **`destroy()`** commits an open widget's own commit as usual, then aborts every running task and drops every ready
  value; nothing is written after it.
- **Discard and Restore** never write a ready value. On success they drop the document's running tasks (a job is
  cancelled) and ready values found when they started, and the toast names them (`mediaStoppedBy`); the Discard sheet
  names them first, by phase and redrawn as they change (`mediaDiscardStops` for a running one,
  `mediaDiscardDropsReady`, `mediaDiscardDropsFailed`). A failed one leaves them as they were. This happens inside `api.discard` and
  `api.restoreRevision`, so a host panel gets it too.
- **Publish** publishes what is saved, and nothing saves behind its sheet. The sheet notes each upload in progress
  (`mediaPublishPending`) and each ready value not saved (`mediaReadyNotPublished`), also in the "Nothing to publish"
  state, and each media field on this page with no alt text (`mediaPublishNoAlt`). While it is open no ready toast is
  offered or announced (one showing is hidden), so nothing can be saved behind it; it is told once the sheet closes.
- **Lists**: Remove on an item aborts the uploads of its fields and drops their ready values, and its toast counts them
  as dropped changes (`removedDroppedToast`). A keyed address follows its key through moves. A positional address
  (`artists.2.photo`) may name another item once its list changes: a write to that list or a path above it (a list
  write, or a save of the list) that lands drops its upload, running or ready, with a toast (`mediaListChanged`). A
  write that is a no-op, refused, failed or conflicted drops nothing. While such a write is on its way, Save writes
  nothing over it (the toast's Save says `listBusy`): its landing drops the upload, a failure leaves it ready to
  save again. An index past the end of its list (`gallery.2` with two items) counts as gone at Save.
- **Equality**: a value a task or a widget hands back is compared with where the field started the way it is written,
  so a legacy id and `{ id, alt: "" }` are the same and nothing is sent. A `null` alt equals `""` unless the value is
  decorative.
- **`refresh()`** that finds a document gone or no longer editable aborts its running tasks and drops its ready
  values, with a toast (`mediaCantSave`). A failed load, which locks every field, drops nothing.
- **Leaving the page**: a `beforeunload` prompt is registered only while a task is running or a ready value waits to
  be saved. A page restored from the back/forward cache fails an upload that was sending, with Retry. Known limit:
  iOS, or a page the editor never interacted with, leaves without a prompt.
- **Announcements**: background tasks announce only terminal events (a failure, ready); two announcements in one
  synchronous run are joined.
- **Options**: `mountEditor({ media: { jobTimeoutMs } })` is how long a job is polled after its `202` before giving
  up (default 600 000). Anything but a positive finite number is the default, with one `console.warn`.

With the default media widget registered, a media field also renders through the content render on every path that
repaints it (a save, Discard, Restore, Take theirs, a swap, a refresh, Undo), carries `data-cms-empty` while it is an
empty wrapper, is checked for the warnings below at scan, swap and refresh, and opens with Space as well as Enter.
Going back to the value the page rendered (Esc after a save, Take theirs, Discard) gives the host's own markup back
directly, with no `GET media` and no render: its `cms:change` carries the render cached for that id in this session,
or `null`, and a listener that calls `preventDefault()` keeps the chrome's markup as it is. An alt-only write is made
only over the image actually on the page, never over one whose render is still on its way. With any other widget a
media field gets `cms:change` with the value on every repaint and never a text write.

#### Upload and poll policy

The upload task (`src/chrome/media-task.ts`) owns every retry and wait. Its header is the source; this is a copy.

**The send**

- The File itself is the XHR body (client.uploadMedia). No overall timeout: large files take as long as they take.
- Stall: no upload progress event for STALL_MS (60 s) aborts the send as a network error. The stall timer runs only
  between the first progress event and the upload's load (every byte sent); a store that answers late is never
  killed by it. Each progress event restarts it.
- 503 busy: sent again after its Retry-After (clamped 1-60 s; BUSY_DEFAULT_WAIT_MS when the answer has none), at most
  MAX_BUSY_RESENDS (3) times per task, then failed with Retry. Retry resets the count. No other automatic resend.
- Offline (environment.isOnline() false) when a send would start: nothing is sent; it fails as a network error
  (after `uploading` is emitted, so the first state is always `uploading`).
- Restored from the back/forward cache while sending: the send fails as a network error (Retry resends).
- A ready answer whose render the client can't read (a kind other than image or video, a src that is not a string,
  a width or height that is not a positive integer) is a ContentRequestError `internal`: failed `server`, with Retry.
  Our handlers never send such a render; they answer 500 instead, which is the same `server` failure.

**The poll (after a 202)**

- Waits POLL_BACKOFF_MS: 1, 2, 4, 8 s, then every 15 s. A retryAfterMs from the store, or a Retry-After header (the
  client lets the header win), sets the next wait instead, clamped 1-60 s; the backoff step advances either way.
- One request in flight per task, at most one timer pending.
- A readable processing answer sets the failure count back to 0. It moves neither the deadline nor the backoff.
- A failed poll (network error, 5xx, 503, unreadable body) adds 1 to the failure count. A 503's Retry-After sets the
  next wait. A ready poll answer with an unreadable render is an unreadable body (our handlers answer it as a 500):
  it counts as a failed poll, so a job whose render stays broken gives up after MAX_FAILED_POLLS in a row.
- Give-up: only after a poll answer, never while the tab is hidden. Either MAX_FAILED_POLLS (6) failures in a row, or
  the answer is to a poll sent at or after the deadline (202 + jobTimeoutMs, default 600 000): when the deadline
  passes, the next poll is the last one.
- Busy wait: the wait a poll's 503 Retry-After sets, kept exactly as the server asked (clamped 1-60 s). Until it
  has passed (`busyUntil`, a time, not the timer, so a hidden tab's late timer doesn't stretch it), a visible or
  online event doesn't poll. A 503 without Retry-After waits the backoff step and is not a busy wait.
- Hidden: polls go on as scheduled; a give-up they would cause waits. Once past the deadline while hidden, every
  wait except a busy wait is at least HIDDEN_PAST_DEADLINE_MS (60 s), since only the visible tab can end it; a wait
  the floor set is never a busy wait. Becoming visible polls once at once, unless a request is in flight, a busy
  wait hasn't passed yet, or the task gave up; it changes nothing else.
- Offline: a poll that comes due while offline is not sent and counts for nothing. Coming online polls at once
  (same guard as becoming visible). Backstop, in case navigator.onLine is a false negative or the online event never
  comes: while offline, isOnline() is re-checked every OFFLINE_RECHECK_MS (15 s) on the one task timer, and the first
  re-check that finds it online polls. A re-check never sends a request while offline and never gives up: only a
  poll answer does.
- Terminal at once: ready, failed (job-failed), job_not_found (job-gone), 403 (forbidden), not_found (document-gone),
  route_not_found (server: the media routes are off, and the client has warned the developer once).
- A send's failure: 413/415 and a bad_request without issues are refusals; a bad_request with issues (a request the
  client built wrong), route_not_found and any other code are `server`.
- Keep waiting (from gave-up only): new deadline, failure count 0, backoff from the start (next wait 1 s).

**An early refusal (§8.8)**

Checked on Chromium, Firefox and WebKit against the demo server: when the server answers a large upload before reading
its body (a declared length past `maxBytes`, a refusal from `accept`), none of them sees the
status: the upload stalls at about 1%, and only the stall timer could end it, as a network error. So, for a caller allowed to edit,
`POST media` reads and throws away what is left of the body before it answers (an early refusal, a store that stopped
reading or threw, the counter's own refusal), up to 64 MiB in all and for at most 10 s; with that, all three get the
413 and show `mediaTooLarge`. A body declared past 64 MiB, found past it, or still coming after 10 s is cancelled: such
a browser sees a network error, with Retry. A host behind its own proxy should check its proxy does the
same, or refuses by status before the body (a proxy's 413 maps to `too_large`).

### Strings

Every label is a key of `defaultStrings` in `src/chrome/strings.ts`, overridable through `strings`. The lifecycle
actions added these: `restore`, `restoreRevisionLabel`, `restoreConfirm`, `restored`, `unpublish`, `unpublishConfirm`,
`unpublished`, `schedule`, `publishAt`, `scheduled`, `scheduledFor`, `publishNow`, `loadingChanges`, `changesFailed`,
`firstPublish`, `noDifferences`, `diffRoot`, `diffAdded`, `diffRemoved`, `diffChanged`, `loadFieldFailed`,
`loadFieldFallback`, `actionConflict`, `panelConflict`, `publishConflict`, `reviewChanges`, `bulkDone`, `bulkPartial`, `bulkStopped`,
`scheduleInPast`, `scheduleIncomplete`, `changesKeptMoving`, `changesUnreadable`, `discardDeletes`, `bulkLeftOut`.
The tags widget added `tagRemoved` ("Removed {tag}.", announced after each removal) and `removeTagHint` ("Press
Delete to remove.", each chip's description). The number and date widgets added `invalidValue` (Enter on a half-typed date or invalid number) and `invalidValueKept`
(leaving one). Lists added `listTag`, `listTagNoMax`, `listAdd`, `listEmpty`, `listFull`, `listAtMin`, `itemFallback`,
`itemChip`, `itemChipOpen`, `itemToolbar`, `itemActions`, `itemMoveUp`, `itemMoveDown`, `itemDuplicate`, `itemRemove`,
`itemIsFirst`, `itemIsLast`, `itemDrag`, `itemMoved`, `itemSorted`, `itemAdded`, `itemDuplicated`, `itemRemoved`, `itemRestored`, `removedToast`,
`undo`, `listReload`, `reload`, `removedDroppedToast`, `listBusy` and `undoConflict`; value lists added `itemMoveGone`. Media fields added every key
starting `media` (the prototype's §4, §8.1 and §8.13 copy, plus `mediaThisFile` for `{ext}` when a file has neither an
extension nor a type).

`defaultStrings` is frozen and its type is readonly, so one mount's overrides never reach another. An override that
isn't a string (`undefined` from a missing translation, a number) is ignored with one `console.warn` per key, and the
default is used.

Two strings carry a `{shortcut}` placeholder that the chrome fills for the platform: `itemRemoved` (the undo key,
`Ctrl+Z`, or `⌘Z` on a Mac) and `pasteAnnounce` (the paste options key, `Alt+F10`, or `⌥F10` on a Mac). The words for
Ctrl and Alt come from `keyControl` and `keyAlt`. Keep the placeholder in a translation, or the shortcut is not said.

`discardDeletes` describes the built-in SQLite store with foreign keys on, which deletes a document's revisions with it.
A custom store that keeps them should override it.

## Wire contract

Routes, request bodies, document shapes and error codes are in [docs/http.md](http.md) (Wire contract, Errors, Client).
`base` defaults to `/api/content`; the chrome sends every request with `credentials: "same-origin"`, a JSON body and the
header `X-Requested-With: yl-editor`, and always sends `expectedVersion` on writes.

## Widgets

A widget is any object with `mount`:

```ts
interface Widget {
  mount(ctx: WidgetContext): WidgetHandle;
}
interface WidgetContext {
  element: HTMLElement; // the host element carrying data-edit-field
  field: { key: string; path: string; type: EditFieldType; options?: string[]; label?: string };
  value: unknown; // the newest value committed for this path, else the stored value
  readonly unsaved: boolean; // true while `value` failed to save: leaving should commit it, even unchanged
  commit(next: unknown): Promise<void>; // save it; the chrome closes the widget
  cancel(): void; // back out; the chrome closes the widget
  announce(message: string): void; // polite live region
  continueInBackground(task: BackgroundTask): void; // leave; the chrome finishes `task` and commits its value
  readonly background: BackgroundTask | undefined; // the field's task still running, when the widget opens again
}
interface BackgroundTask<Value = unknown> {
  readonly done: Promise<Value>; // the value to commit; rejects once abort() stopped it
  abort(): void; // stop and write nothing; idempotent
  readonly state?:
    // what the field shows; without it the task is running until `done` settles
    | { phase: "running"; percent: number | null }
    | { phase: "failed"; message: string; action?: { label: string; run(): void } }
    | { phase: "ready" }; // `done` has its value; the chrome still takes the value from `done`
  subscribe?(listener: () => void): () => void; // once per field it is handed to, to hear every change of `state`
}
interface WidgetHandle {
  destroy(): void;
  focus?(): void;
  commit?(): void; // commit what it holds now, as if the user had finished; called before the chrome tears it down
}
```

The widget owns whatever DOM it changes and restores it in `destroy` or on cancel. The chrome owns focus, the save
queue and status. Only the first `commit` or `cancel` counts, and committing an unchanged value sends nothing, unless `unsaved` is true.

`handle.commit()` means **leave**, on every path that calls it (opening another field or a sheet, Done, a list write,
a rescan, `refresh()`, Restore, `destroy()`): a widget whose work is done commits; one whose work is still going (an
upload) calls `ctx.continueInBackground(task)`, which settles the context like `commit` or `cancel`. The chrome keeps
one task per field, by its address, not its element, so the task survives a move, a swap or a refresh; a different
task for the same field aborts the old one. When `done` resolves, the value is never saved by itself: the field
becomes ready and waits for the editor's Save (from its toast), or for Done in its popover, and then goes through the
same path as `commit` (nothing when it equals the value the widget started from, a held conflict when another
editor's document was taken meanwhile, else the save queue). If the field is open or opening again when it resolves,
the widget (which gets the task as `ctx.background`) takes the ready value and commits it on leave or Done; Esc in it
aborts a running task and keeps a ready one. A failed task shows the failed outline and one error toast with its `action`; it never replaces an
error toast already showing, which only announces it. See Media fields → Lifecycle for Done, Discard, Restore, lists
and refresh.

The chrome unsubscribes before it calls `abort()`, so it hears nothing a task sends from inside `abort()`: a stopped
task is told nothing. A task's `abort()`, `subscribe` or unsubscribe that throws is reported to the console
(`console.error`) and doesn't stop the chrome's own work: `abort()` still runs after a throwing unsubscribe, and a task
handed over in the same step, Done and `destroy()` go on. A throw while the chrome follows `done` or a `subscribe`
notice is reported the same way, never thrown into the task. `continueInBackground` still throws to the widget that
called it. One task may be handed over on two fields: each field follows it on its own, and aborting it stops it for
both.

The defaults: `text` (plain-text contenteditable; paste and drop are reduced to text), `number`, `url`, `date`
(`<input type="date">`), `toggle`, `select` (a native `<select>` from `data-edit-options`) and `tags` (chips and a
text input; commas split; see Tags below). `richtext` falls back to the text widget with a visible note asking the host to register
a rich widget, such as the one in `@yl/editor/richtext` (see Rich text below). `media` is the default media widget
(see Media fields → The default media widget). A type with nothing registered shows "No editor registered for
<type>"; it never throws.

`openPopover(anchor, label, onLeave?)` is exported for host widgets that want the same themed popover. It appends a
`.cms-root.cms-popover` dialog to `body`, labelled by `label` and placed under `anchor` through custom properties, and
returns `{ root, close }`. The host puts its controls in `root`, moves focus into it, and calls `close()` to remove it.

What it does:

- `onLeave` fires at most once per popover, and never after `close()`, when the editor leaves it: a primary click or a
  completed tap outside the popover's element and `anchor`, or focus moving out of the popover's element. A Ctrl+click
  counts as a click where it is one (Windows, Linux).
- A press that opens a context menu (a right-click, or a Mac's Ctrl+click), a middle-click, a press on the page's
  scrollbar and a touch that becomes a scroll don't fire it. If such a press moved focus to nowhere, focus goes back to
  the control it left; focus it gave to an element, such as a host input right-clicked for its Paste, stays there.
- Outside means outside the DOM subtree, so a host's own dropdown or date picker appended to `body` counts as outside and
  fires `onLeave` when pressed: render it inside `popover.root`, or ignore the call and reopen. Since it fires only once,
  a host that keeps the popover open after it gets no second call.

What it doesn't do:

- It leaves every press inside the popover to the browser, so text selection, drag and drop and custom controls work.
  A press on the host's own non-focusable content moves focus to the body, as anywhere else on the page; with `onLeave`
  that isn't leaving, because the press was inside. The chrome's default widgets keep focus on their control after a
  press on the popover's title or empty space; a host popover that wants that prevents `mousedown` itself.
- It doesn't handle Esc, Enter or a focus trap, commit or cancel anything, or return focus to the field: the host's
  widget does that through its `WidgetContext`, and the chrome returns focus when the widget closes.
- With no `onLeave` it listens to nothing.

### Tags

The tags widget shows each tag as a compact chip with a remove badge (×) on its top end corner. The badge shows while
the chip is hovered or holds focus, and always on touch (`hover: none`). Its target is 24 × 24px with a pointer and
44 × 44px on touch, centred on the badge; on touch the chips, their rows and each chip's end make room for it, so no
target covers another target, another chip or any tag's text. A long tag wraps inside its chip.

The chips are one APG layout grid (`role="grid"`, one `row` per tag holding a `gridcell` with the text and the ×) and
one Tab stop, before the Add tag input:

- Tab lands on the chip last focused, else the first. ← and → (and ↑ and ↓, since each chip is its own grid row) move
  to the previous and next chip, Home and End to the first and last; they don't wrap.
- Delete or Backspace on a chip removes it. Focus goes to the next chip, else the previous, else the input.
- Backspace in the empty input focuses the last chip without removing it; a second Backspace removes it. Only a fresh
  press removes or leaves the input: holding Backspace to clear the input, or holding Delete on a chip, removes nothing.
- A click or tap on a chip's × removes it and focuses the input. The × has its own name (`removeTag`) and is out of the
  Tab order (`tabindex="-1"`).
- Every removal, by key or by the ×, is announced once (`tagRemoved`). Each chip is described by `removeTagHint`
  through `aria-describedby`, from one hidden node per popover.
- Enter in the input adds what is typed, or commits when it is empty; Done commits; Esc and Cancel write nothing. Enter
  on a chip does nothing. A key with Ctrl, Alt or Meta held, and an Enter that confirms an IME composition (on Safari,
  an Enter within 500ms of `compositionend`; elsewhere only `isComposing`, so Android's Enter after a typed word adds the tag), are left to the browser.

The badge pops in (from 70%, fading, 160ms ease); under the pointer its fill swells from 16 to 20px and turns
`--cms-danger`, and the chip takes a danger border and tint while its × is hovered or pressed (`:has()`, 120ms linear);
a press gives back to 18px. A removed chip goes at once, with no exit animation. Under `prefers-reduced-motion: reduce`
nothing scales: opacity only, 120ms. These are the chrome's fixed durations; a host that wants no motion sets
`.cms-root * { transition: none; }`.

Known limits: a hybrid laptop (touch screen and trackpad) reports `hover: hover`, so a finger gets the 24px target and
two taps (the first shows the badge), as for the chrome's other `(hover: none)` rules. After a click on a ×, the chips
after it shift; if the next chip's corner lands under the pointer, its badge shows at once. VoiceOver on iOS reads
"Press Delete to remove." though a phone has no Delete key. A host `div` or `button` rule with padding or a size reaches
the 44px touch box, whose padding places the badge, and a theme that shrinks `--cms-space-*` below the chrome's
defaults can let a touch target reach the next chip.

### Rich text

`@yl/editor/richtext` is the rich text widget (decided in #29, built in #37). It is built on TipTap, which hosts install
as optional peer dependencies: `@tiptap/core`, `@tiptap/pm` and `@tiptap/starter-kit` (3.x). `@yl/editor/chrome` never
imports it, so a host that doesn't register it never loads TipTap. Register it for `richtext`:

```ts
import "@yl/editor/chrome/chrome.css";
import { mountEditor } from "@yl/editor/chrome";
import { richTextWidget } from "@yl/editor/richtext";

mountEditor({ widgets: { richtext: richTextWidget } });
```

It reads its words from the `strings` given to `mountEditor`, including the H2/H3 glyphs (`headingGlyph`), the
shortcut key names shown in tooltips off Apple devices (`keyControl`, `keyShift`, `keyAlt`, `keyEnter`, `keyEscape`;
Apple devices show the standard ⌘ ⇧ ⌥ ↩ symbols) and the address placeholder (`linkPlaceholder`). `createRichTextWidget({ strings })` overrides some for this
widget only. Its CSS is in `chrome.css`, themed by the same tokens.

**Editing.** The editor types into the host element itself, so the page's own typography stays. A toolbar
(`.cms-toolbar`, `role="toolbar"`, named "Formatting for <label>") floats just above the field. It holds Bold, Italic,
Link, Bulleted list, Numbered list, H2 and H3 (only the levels the field allows, from `data-edit-headings`), then Cancel
and Done. A button shows its state with `aria-pressed`. Under 40em the toolbar docks to the top of the viewport. The
field's position comes in through `--cms-toolbar-top` and `--cms-toolbar-left`, set with `style.setProperty`, so it needs
no inline styles; the stylesheet keeps the toolbar inside the window and the safe area. The design is `docs/specs/artefacts/2026-11-richtext-toolbar.html`.
A button with a shortcut shows a tooltip (`.cms-tooltip`, a child of the toolbar) under it on hover and keyboard
focus. It is centred on its button and slides inward where that would cross the window's edge or a safe-area inset
(see Theming → Safe area). The script passes `--cms-tooltip-centre` (the button's centre) and `--cms-tooltip-bar-left`
(where the toolbar's padding box starts), both in window x, and `--cms-tooltip-top` (the button's bottom, from the top of
the toolbar's padding box), and places it again whenever the toolbar moves. Known limits: it is held inside the window
sideways only, and stays under its button; a web font that loads while it shows leaves it where it was until the next
scroll, resize or focus move; a tap on a touch screen shows it until focus moves; right-to-left pages are untested. The
design is `docs/specs/artefacts/2026-12-toast-tooltip.html`.

**Committing.** Done, Ctrl/⌘+Enter and leaving the field and toolbar (a click elsewhere, or focus moving out of both)
commit. Cancel and Esc in the text put the field back as it was and write nothing. Leaving untouched writes nothing,
unless the last save failed. The committed value is the stored shape below, and the field shows it.

**Keyboard.** It follows the ARIA toolbar pattern, and nothing traps focus.

| Where           | Key                            | Does                                                                   |
| --------------- | ------------------------------ | ---------------------------------------------------------------------- |
| Text            | Ctrl/⌘ B, Ctrl/⌘ I             | Bold, italic                                                           |
| Text            | Ctrl/⌘ K                       | Open the link row                                                      |
| Text            | Ctrl/⌘ ⇧ 8, Ctrl/⌘ ⇧ 7         | Bulleted list, numbered list                                           |
| Text            | Ctrl/⌘ ⌥ 2, Ctrl/⌘ ⌥ 3         | H2, H3, when the field allows them                                     |
| Text            | Ctrl/⌘ ⇧ V                     | Paste as plain text                                                    |
| Text            | Alt F10, or Tab outside a list | Focus the toolbar (Plain text while the paste options are up)          |
| Text, in a list | Tab, ⇧ Tab                     | Nest or un-nest the item; where it can't nest, Tab goes to the toolbar |
| Text            | Ctrl/⌘ Enter                   | Done                                                                   |
| Text            | Esc                            | Cancel                                                                 |
| Toolbar         | ← → Home End                   | Move between buttons, wrapping at the ends                             |
| Toolbar         | Enter, Space                   | Press the button; focus goes back to the text, except for Link         |
| Toolbar         | Esc                            | Hide the tooltip if one shows, else back to the text                   |
| Toolbar         | ⇧ Tab / Tab                    | Back to the text, or on past the toolbar (which commits)               |
| Link row        | Enter / Esc                    | Apply, or close the row; either way back to the text                   |

A tooltip shows each button's name and shortcut on hover and keyboard focus. It is `aria-hidden`: screen readers get
the name from `aria-label` and the shortcut from `aria-keyshortcuts`. The H2 and H3 buttons are named "H2 Heading" and
"H3 Subheading" (the `heading` and `subheading` strings, visually hidden after the visible text), so a speech user can
say what they see (WCAG 2.5.3).

**Links.** Link (or Ctrl/⌘ K) opens a row inside the toolbar with the address input, focused. On a link it starts from
its address, selects the whole link and offers Remove link. A bare domain (`example.com`, `example.com:8080`) gets `https://` and an email address gets `mailto:`. An address
that isn't `https:`, `http:`, `mailto:`, `tel:` or a path starting with one `/` is refused with the `linkRefused` line
under the input (`aria-invalid`, `aria-describedby`). With nothing selected, the address is inserted as its own text.

**Paste.** Pasted content keeps the formatting the field allows and drops the rest without a word. When the paste kept
some formatting, a Paste options row offers Keep formatting and Plain text (`aria-pressed`), and a screen reader hears
`pasteAnnounce`. Switching replaces the pasted content, and switching back restores it. The row goes away when the
editor types or clicks in the text, or anything else changes the document. Ctrl/⌘ ⇧ V pastes plain text with no row;
pressed while the row is up, it switches the paste just made to plain text.

**The stored shape.** A rich text value is an HTML string of:

- blocks: `<p>`, `<h2>` and `<h3>` (only the levels the field allows), `<ul>` and `<ol>`, whose `<li>` hold paragraphs
  and nested lists;
- inside blocks: text, `<strong>`, `<em>`, `<br>` and `<a href>`;
- no other element and no other attribute. An `href` is `https:`, `http:`, `mailto:`, `tel:` or a path starting with
  one `/`. Text is escaped (`&amp;`, `&lt;`, `&gt;`, and `&nbsp;` for a no-break space);
- `""` for a value with no text.

**The server half.** The server must not trust HTML from a client, so `@yl/editor` exports the sanitiser that enforces
this shape whichever widget wrote the value:

```ts
import { richText, sanitizeRichText } from "@yl/editor";

const pageSchema = z.object({ lede: richText({ headings: [2, 3] }).optional() });
sanitizeRichText('<p onclick="x">Hi<script>…</script></p>'); // "<p>Hi</p>"
```

`richText(options)` is a zod string schema that runs `sanitizeRichText` on every parse, so a write stores the clean
shape (in a store that keeps the parsed payload, as the SQLite store does) and a validated read serves it.
`sanitizeRichText(html, { headings })` rewrites any HTML into the shape: `b` and `i` become `strong` and `em`, a heading
the field doesn't allow becomes a paragraph, loose text is put in paragraphs, and any other element is dropped but
keeps its text. Scripts, styles, embedded documents (`iframe`, `object`, `embed`), `template`, `svg` and `math` go
with their content. A link to anything else keeps its text and loses the link. It needs no DOM, and running it twice
gives the same result. Named entities beyond the common few (`&amp;`, `&nbsp;`, typographic quotes and dashes) are kept
as written text. `isAllowedHref(href)` is the link rule on its own.

## Panels

A host adds its own surfaces (SEO, media library, anything) as panels. Each becomes a button in the bar and opens in
the shared sheet, which closes on Esc and returns focus to the button.

```ts
interface Panel {
  id: string;
  label: string;
  mount(root: HTMLElement, api: EditorApi): { destroy(): void };
}
interface EditorApi {
  documents(): ReadonlyMap<string, DocumentState>;
  // A copy of the draft as the editor has it, after the writes already queued.
  document(key: string): Promise<WireDocument>;
  // One draft write each, counted in Publish, Discard and the change counter.
  writeField(key: string, path: string, value: unknown, options?: { basedOn?: number }): Promise<void>;
  writeFields(key: string, entries: { path: string; value: unknown }[], options?: { basedOn?: number }): Promise<void>;
  // `at` schedules, ISO with Z or an offset, whatever `scheduling` says. Rejects with a `conflict` if the document moved.
  publish(key: string, options?: { at?: string }): Promise<void>;
  discard(key: string): Promise<void>;
  unpublish(key: string): Promise<void>;
  restoreRevision(key: string, revisionId: number): Promise<void>; // into the draft; repaints the fields
  refresh(): Promise<void>; // rescan the page and reload the documents
  status(message: string, kind?: "info" | "saving" | "saved" | "error"): void;
}
```

### Saving fields from a panel

Use `writeField` for a field the page doesn't show, such as an SEO title, and `writeFields` for several that must change
together. Don't call the content API yourself: the editor wouldn't count the change, and its next save would conflict.

```ts
import type { EditorApi } from "@yl/editor/chrome";
import { ContentRequestError } from "@yl/editor/client";

async function editSeoTitle(
  api: EditorApi,
  key: string,
  input: HTMLInputElement,
  save: HTMLButtonElement,
  stored: HTMLElement,
) {
  const titleOf = (payload: unknown) => (payload as { seo?: { title?: string } }).seo?.title ?? "";
  const read = await api.document(key);
  let { version } = read;
  input.value = titleOf(read.payload); // from the same read as `version`: what `basedOn` vouches for
  let saving = false;
  save.addEventListener("click", async () => {
    if (saving) return;
    saving = true;
    stored.textContent = "";
    save.setAttribute("aria-disabled", "true"); // `disabled` would drop the keyboard user's focus
    try {
      await api.writeField(key, "seo.title", input.value, { basedOn: version });
    } catch (error) {
      // The bar has said why, but for a call refused before it was sent. The input still holds the text.
      if (!(error instanceof ContentRequestError)) return;
      if (error.code === "not_found" || error.code === "bad_request") stored.textContent = error.message;
      if (error.code !== "conflict") return;
      const now = await api.document(key).catch(() => undefined);
      if (!now) {
        stored.textContent = "Couldn't read the page. Save again to retry.";
        return;
      }
      version = now.version;
      stored.textContent = `Saved now: ${titleOf(now.payload)}`;
    } finally {
      saving = false;
      save.removeAttribute("aria-disabled");
    }
  });
}
```

- **The promise is the state.** It resolves once the value is in the draft and the page shows it, and rejects with a
  `ContentRequestError` (or what `fetch` threw) otherwise. The bar says "Saving…", then "Draft saved" or why it failed.
- **A failed save keeps nothing.** There is no Retry: your panel still holds the text, so keep it there until the
  promise resolves. If the panel closes first, the save goes on, but a refused text is gone.
- **`basedOn`** is the `version` your values came from. If the editor has taken someone else's change since, the save is
  refused as a `conflict`. Leave it out and only the editor's own version is checked, so a panel left open can overwrite
  a change it never showed. The editor's own saves don't make it out of date. After a `conflict`, call `document(key)` again, show what is there, and save with that
  version; the old one is refused every time.
- **The same field on the page.** An edit open there is saved first, then the panel's value wins. The field doesn't open
  until the save is done, then repaints and fires `cms:change`. Focus stays in the panel.
- **What a panel can write.** Fields of documents the page has loaded, inside a list item too
  (`artists[_key=a1].bio`). A document the page hasn't loaded rejects with `not_found`. A whole list shown on the page,
  or one whole item of it, rejects with `bad_request`, because the page couldn't redraw it. Nothing is sent and
  the bar says nothing, so show the error's `message` in your panel. Both also `console.warn`.
- **`writeFields`** saves every entry or none. It needs a store with `writeFields`: without it the call rejects with
  `route_not_found` and never falls back to several saves.
- A document deleted and created again while a panel is open restarts at version 1, which `basedOn` can't tell.

## Theming

All visuals come from custom properties declared with neutral defaults in `chrome.css`, in light and dark (via
`prefers-color-scheme`). They are declared on `.cms-root`, every chrome surface, and on `.cms-field`, the host
elements being edited, which sit outside `.cms-root`. A host restyles the chrome by overriding them from its own
stylesheet, loaded after `chrome.css`, on both selectors.

Every default rule is wrapped in `:where()`, so it has no specificity and your selectors win without `!important`.
The one exception is `.cms-root [hidden] { display: none; }`, so a hidden chrome node stays hidden whatever `display` you
give it.
Outside the token block the stylesheet has no raw colours, pixel sizes or radii. A theme needs no chrome class
selector: it sets tokens and every surface (bar, badges, popovers, panels, sheets, toasts, lists, groups, rich text,
media) follows.

The example host theme below, "Editorial" (Georgia, paper and ink, a terracotta accent, square corners, a dotted
outline and a hard offset shadow), is `examples/themes/editorial.css` in the repository (https://github.com/Forne14/yl-editor). It is an example to copy, not a
package export. Every text pair the chrome draws passes WCAG 2.2 AA (4.5:1) in it, and the input border reaches 3:1 on
`--cms-bg`, in both schemes (a test checks both). The list tint is checked over `--cms-bg`; it is drawn over your page, so text on it keeps that contrast only
when your page background is close to `--cms-bg`. The demo shows it with `&theme=editorial` (see `examples/demo/README.md`).

```css
/*
 * Example host theme for @yl/editor ("Editorial").
 *
 * Load it after the chrome's stylesheet:
 *   <link rel="stylesheet" href="/pkg/chrome/chrome.css">
 *   <link rel="stylesheet" href="/editorial.css">
 *
 * It only sets --cms-* tokens. It targets no chrome class but the two the tokens live on, so it keeps working when
 * the chrome's markup changes, and every surface (bar, badges, popovers, panels, sheets, toasts, lists, groups,
 * rich text, media) follows it. Every text pair passes WCAG 2.2 AA (4.5:1), and the input border
 * reaches 3:1 on --cms-bg (WCAG 1.4.11), in both schemes.
 *
 * Dark mode follows the visitor's system setting (prefers-color-scheme), as the chrome's own defaults do.
 */

.cms-root,
.cms-field {
  --cms-font: Georgia, "Times New Roman", serif;
  --cms-size-sm: 0.8125rem;
  --cms-size-md: 0.9375rem;
  --cms-line: 1.45;
  --cms-bg: #fbf7f1;
  --cms-fg: #241c15;
  --cms-muted: #6b5d50;
  --cms-border: #d9cdbf;
  --cms-input-border: #93877a;
  --cms-accent: #a3360f;
  --cms-accent-fg: #fffaf3;
  --cms-danger: #9f1d2b;
  --cms-success: #2f6b3a;
  --cms-warning: #8a5300;
  --cms-outline: 2px dotted var(--cms-accent);
  --cms-radius: 0;
  --cms-shadow: 4px 4px 0 rgb(36 28 21 / 18%);
  --cms-list-line: thin dotted var(--cms-accent);
  --cms-list-tint: color-mix(in srgb, var(--cms-accent) 6%, transparent);
}

@media (prefers-color-scheme: dark) {
  .cms-root,
  .cms-field {
    --cms-bg: #1e1915;
    --cms-fg: #f3ebe1;
    --cms-muted: #b9a998;
    --cms-border: #4a3f35;
    --cms-input-border: #7a6c5f;
    --cms-accent: #f08a5d;
    --cms-accent-fg: #1e1915;
    --cms-danger: #ff9b8f;
    --cms-success: #8fd19e;
    --cms-warning: #e8b04a;
    --cms-outline: 2px dotted var(--cms-accent);
    --cms-shadow: 4px 4px 0 rgb(0 0 0 / 50%);
  }
}

/*
 * Hosts with their own dark toggle: put `data-theme="light"` or `data-theme="dark"` on <html>, delete the
 * @media block above, and use these two rules instead. They REPLACE the @media block; keeping both makes
 * data-theme="light" do nothing on a dark system. The first follows the system setting unless the host has chosen light, the second applies
 * when the host has chosen dark.
 *
 * @media (prefers-color-scheme: dark) {
 *   :root:not([data-theme="light"]) :is(.cms-root, .cms-field) {
 *     --cms-bg: #1e1915;
 *     --cms-fg: #f3ebe1;
 *     --cms-muted: #b9a998;
 *     --cms-border: #4a3f35;
 *     --cms-input-border: #7a6c5f;
 *     --cms-accent: #f08a5d;
 *     --cms-accent-fg: #1e1915;
 *     --cms-danger: #ff9b8f;
 *     --cms-success: #8fd19e;
 *     --cms-warning: #e8b04a;
 *     --cms-outline: 2px dotted var(--cms-accent);
 *     --cms-shadow: 4px 4px 0 rgb(0 0 0 / 50%);
 *   }
 * }
 *
 * :root[data-theme="dark"] :is(.cms-root, .cms-field) {
 *   --cms-bg: #1e1915;
 *   --cms-fg: #f3ebe1;
 *   --cms-muted: #b9a998;
 *   --cms-border: #4a3f35;
 *   --cms-input-border: #7a6c5f;
 *   --cms-accent: #f08a5d;
 *   --cms-accent-fg: #1e1915;
 *   --cms-danger: #ff9b8f;
 *   --cms-success: #8fd19e;
 *   --cms-warning: #e8b04a;
 *   --cms-outline: 2px dotted var(--cms-accent);
 *   --cms-shadow: 4px 4px 0 rgb(0 0 0 / 50%);
 * }
 */
```

### A host with its own dark toggle (`[data-theme]`)

By default dark follows the system setting. A host that lets the visitor choose sets an attribute on `<html>`
(`data-theme="light"` or `data-theme="dark"`); the chrome itself never reads it. The commented block at the end of the
theme replaces the `@media` block: delete the `@media` block and uncomment these two rules. Keeping both makes
`data-theme="light"` do nothing on a dark system.

### Tokens

| Token                | Light default                                                     | Dark default                   |
| -------------------- | ----------------------------------------------------------------- | ------------------------------ |
| `--cms-font`         | `ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif` | same                           |
| `--cms-font-mono`    | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`        | same                           |
| `--cms-size-sm`      | `0.8125rem`                                                       | same                           |
| `--cms-size-md`      | `0.9375rem`                                                       | same                           |
| `--cms-line`         | `1.4` (line height)                                               | same                           |
| `--cms-bg`           | `#ffffff`                                                         | `#1b1d24`                      |
| `--cms-fg`           | `#16181d`                                                         | `#f3f4f8`                      |
| `--cms-muted`        | `#5b6170`                                                         | `#aab0bf`                      |
| `--cms-border`       | `#d5d8e0`                                                         | `#3a3e4a`                      |
| `--cms-input-border` | `#878c98` (the input edge)                                        | `#6e7383`                      |
| `--cms-accent`       | `#2557d6`                                                         | `#6b9bff`                      |
| `--cms-accent-fg`    | `#ffffff`                                                         | `#0b1020`                      |
| `--cms-danger`       | `#b42318`                                                         | `#ff8a7a`                      |
| `--cms-success`      | `#1f7a45`                                                         | `#5fd394`                      |
| `--cms-warning`      | `#a15c07`                                                         | `#f0b429`                      |
| `--cms-outline`      | `2px dashed #2557d6` (the field highlight)                        | `2px dashed #6b9bff`           |
| `--cms-radius`       | `6px`                                                             | same                           |
| `--cms-space-1`      | `4px`                                                             | same                           |
| `--cms-space-2`      | `8px`                                                             | same                           |
| `--cms-space-3`      | `12px`                                                            | same                           |
| `--cms-space-4`      | `16px`                                                            | same                           |
| `--cms-space-5`      | `24px`                                                            | same                           |
| `--cms-shadow`       | `0 8px 28px rgb(15 18 30 / 18%)`                                  | `0 10px 30px rgb(0 0 0 / 45%)` |
| `--cms-z`            | `1000`                                                            | same                           |
| `--cms-control-h`    | `44px` (minimum touch target; the fixed height of a `select`)     | same                           |
| `--cms-sheet-max-h`  | `70vh`                                                            | same                           |
| `--cms-toast-max-w`  | `40rem` (the toast's widest, inside the window less its gaps)     | same                           |
| `--cms-list-pad`     | `12px`                                                            | same                           |
| `--cms-list-line`    | `thin dashed var(--cms-accent)`                                   | same                           |
| `--cms-list-tint`    | `color-mix(in srgb, var(--cms-accent) 7%, transparent)`           | same                           |

`--cms-input-border` is the edge of a text input or select, the only thing that shows where an empty field is, so it
must reach 3:1 on `--cms-bg` (WCAG 1.4.11). A host that sets its own `--cms-bg` should set it too. `--cms-border` draws
the edges of buttons, chips, separators and the drop zone, which carry their own labels, and is not held to 3:1.

`--cms-toast-max-w` must be a length: `none` or a keyword makes the toast's `max-width` invalid, which drops the
window clamp too. Use `100vw` for no cap.

`--cms-font-mono` is used for the document paths in a diff. `--cms-list-pad`, `--cms-list-line` and `--cms-list-tint`
dress lists, groups and the media field: the room between a frame and its content, the line between items, and the
tint behind a hovered item or an empty media field. The italic toolbar button follows `--cms-font`.

### Classes

All prefixed `cms-`. A field's save state is also on `data-cms-state`, which reads `unready` on a field marked by Go to
field (Publish readiness), and the toast's kind on `data-kind`.

### Stable classes

These are the classes a host styles, and the only ones this package keeps across releases: `cms-root` (every chrome
surface) and `cms-field` (the host element of a field), which the theme samples here and in `examples/themes/` style,
and the hooks the guidance in this document tells a host to use: `cms-list`, `cms-list__add` and `cms-list__frame`
(lists), `cms-group` and `cms-group__frame` (groups), `cms-popover` and `cms-toolbar` (position overrides). Beside
them, the `--cms-*` tokens under Theming are the supported way to restyle everything else.

Stable: `cms-root`, `cms-field`, `cms-list`, `cms-list__add`, `cms-list__frame`, `cms-group`, `cms-group__frame`, `cms-popover`, `cms-toolbar`.

### Internal classes, may change

Every other class is internal. They carry the chrome's own look and state, and they change when the design or the
geometry does, with no changelog entry: don't style or query them from a host. A host that needs one more hook should
open an issue so it can be promoted here.

Internal: `cms-badge`, `cms-bar`, `cms-bar__actions`, `cms-bar__actor`, `cms-bar__changes`, `cms-bar__schedule`, `cms-bar__scheduled`, `cms-bar__state`, `cms-btn`, `cms-chip`, `cms-chip__cell`, `cms-chip__label`, `cms-chip__remove`, `cms-chips`, `cms-diff`, `cms-enter`, `cms-error`, `cms-field-label`, `cms-input`, `cms-item`, `cms-item__chip`, `cms-item__grip`, `cms-item__remove`, `cms-item__tools`, `cms-list__add-button`, `cms-list__empty`, `cms-list__reason`, `cms-list__tag`, `cms-list__tag-label`, `cms-list__undo`, `cms-list__chip`, `cms-list__chip-n`, `cms-list__chip-name`, `cms-list__chips`, `cms-list__chipset`, `cms-list__close`, `cms-list__index`, `cms-list__more`, `cms-list__tool`, `cms-list__tool-word`, `cms-list__tools`, `cms-media`, `cms-media-veil`, `cms-media-veil__text`, `cms-media__drop`, `cms-media__drop-hint`, `cms-media__file`, `cms-media__meta`, `cms-media__name`, `cms-media__preview`, `cms-media__status`, `cms-media__thumb`, `cms-muted`, `cms-panel`, `cms-popover__actions`, `cms-popover__title`, `cms-progress`, `cms-readiness`, `cms-readiness__item`, `cms-readiness__list`, `cms-readiness__text`, `cms-readiness__title`, `cms-revisions`, `cms-richtext`, `cms-sheet`, `cms-sheet__actions`, `cms-sheet__body`, `cms-sheet__header`, `cms-sheet__title`, `cms-sign`, `cms-switch`, `cms-tags`, `cms-toast`, `cms-toast__actions`, `cms-toast__message`, `cms-toggle`, `cms-toolbar__actions`, `cms-toolbar__btn`, `cms-toolbar__group`, `cms-toolbar__italic`, `cms-toolbar__link`, `cms-toolbar__link-row`, `cms-toolbar__paste`, `cms-toolbar__sep`, `cms-tooltip`, `cms-badge--locked`, `cms-badge--ready`, `cms-badge--unready`, `cms-badge--warning`, `cms-btn--danger`, `cms-btn--ghost`, `cms-btn--primary`, `cms-field--drop`, `cms-field--editing`, `cms-field--failed`, `cms-field--locked`, `cms-field--saved`, `cms-field--saving`, `cms-group--locked`, `cms-item--current`, `cms-item--dragging`, `cms-item--stacked`, `cms-list--stack`, `cms-media__status--warn`, `cms-popover--note`.

The attribute `data-cms-active` is internal as well: the chrome puts it on the one item whose toolbar shows, and takes
it off on Done and `destroy()`. Your own `.cms-item:hover` rules still match, but hover no longer says which item shows
its toolbar.

Layout helpers are internal too, listed as patterns: `cms-item__band*` (the tinted band behind a list item),
`cms-item__sep*` and `cms-group__sep*` (the lines between items and between fields), `cms-item__chip-open` and
`cms-item__chip-closed` (the chip's two texts), `cms-list--row` and `cms-list--grid` (a list's axis),
`cms-list__add-line` (the row holding the Add button), `cms-visually-hidden` and `cms-live` (screen-reader-only text
and the live region).

### Right-to-left pages

Right-to-left is a known limit. The chrome's toolbars, list and group bands, tooltips, popovers and drag directions
are placed for left-to-right text, and a `dir="rtl"` page may see them misplaced or mirrored the wrong way. The chrome
doesn't change what it does for such a page. On `mountEditor` it sends one `console.warn` per mount when the page's
`<html>` or the `root` it scans has `dir="rtl"` or a computed `direction: rtl`. Translated strings work in any
direction; layout is the part that isn't supported.

### Safe area (`viewport-fit=cover`)

On a page with `viewport-fit=cover`, the Edit button, bar, toasts, panels, popovers and the rich text toolbar keep their
controls out of the phone's safe-area insets (`env(safe-area-inset-*)`), in portrait and landscape. Each keeps its usual
gap to the window's edge, or the inset where that is larger. Without `viewport-fit=cover` the insets are zero.

- A toast is as wide as its content, up to `--cms-toast-max-w` and the window less `--cms-space-4` or the larger
  side inset, each side; it stays centred. Toolbar tooltips keep `--cms-space-2` or the inset from each side.
- A popover starts at its field's left edge and moves sideways to stay inside the window. It finds its field again when
  the window is resized or the phone is turned.
- Popovers scroll with the document. A page whose positioned `body` is itself the scroller isn't supported: they are off
  by the body's scroll.
- The window's width includes a classic (non-overlay) scrollbar, so a scrollbar wider than `--cms-space-4` covers the
  right edge of a popover held there.
- Popovers and the toolbar are placed with `transform`. If you set your own position on `.cms-popover` or
  `.cms-toolbar`, also set `transform: none`. A `position: fixed` child inside your widget's popover is placed from the
  popover, not the window: append it to `body` instead.
- `--cms-space-1`, `--cms-space-3` and `--cms-space-4` need a unit: `0px`, not `0`.
- Badges, the "!" signs, the "No alt text" chip, the upload veil, list item toolbars and frames are drawn on your content and stay with
  it, so keep editable content inside the safe area. Popovers and the toolbar follow their field vertically: a field
  scrolled to the bottom edge puts them in the bottom inset until the page scrolls.

## Accessibility

- Every control is a real `<button>`, `<input>` or `<select>`, reachable by Tab, with a visible `:focus-visible`
  ring. Date and date-time inputs use `:focus-within`, because Chromium and WebKit don't match `:focus-visible` on them,
  so they also show the ring on a mouse click. Fields get `tabindex="0"` while editing and an `aria-describedby` naming the field, its type and either
  "Press Enter to edit" or the reason it is locked.
- Esc closes the open widget or panel; focus returns to the field or to the button that opened the panel.
- Status goes to one `aria-live="polite"` region; only one toast shows at a time. Errors stay until dismissed or
  resolved; "saved" and "info" toasts hide themselves. A message the region already holds is announced again: the
  region empties, then gets the text back 100ms later, since many screen readers ignore a region set to the same text.
  This covers `ctx.announce` and `api.status` too.
- An error is shown in text, not only announced (WCAG 3.3.1): a number or date the browser can't read, refused on Enter,
  shows a line under its input that the input names with `aria-describedby` and marks with `aria-invalid="true"`.
- Touch targets are at least `--cms-control-h` (44px). A smaller visible control, such as a tag's remove badge, keeps a
  44px target on touch (`hover: none`) and a 24px one with a pointer. Under 40em the bar, panels and popovers become bottom
  sheets. All of them respect the safe-area insets at every width (Theming → Safe area).
- With `prefers-reduced-motion: reduce` transitions are opacity-only and at most 120ms.

## Content Security Policy

The chrome ships no inline scripts and builds every node with `createElement` and text nodes (no `innerHTML`). The
only inline styles it sets are computed custom properties (`--cms-badge-top`, `--cms-badge-left`, `--cms-sign-top`,
`--cms-sign-left`, `--cms-popover-top`, `--cms-popover-left`, `--cms-popover-scroll`, `--cms-toolbar-top`,
`--cms-toolbar-left`) for positioning, which a
`style-src` policy permits through the CSSOM. The rich text widget turns off TipTap's injected `<style>` tag
(`injectCSS: false`); the few rules ProseMirror needs are in `chrome.css` under `.cms-richtext`.
It loads nothing from other origins and makes requests only to `base`. The media widget's local preview of a file
being uploaded is a `blob:` URL: allow `img-src blob:` to see it, and `media-src blob:` for a video file; without them
the widget shows a plain tile until the server's preview arrives. A `media-src` violation turns local video previews
off for the rest of the session; an `img-src` one turns off image previews. A video file the browser can't decode
shows the tile for that file only.
