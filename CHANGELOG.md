# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Releases are git tags, not registry publishes.

## [Unreleased]

## [2.2.0] - 2026-12-31

### Added

- Panels can save fields through the editor (#98): `EditorApi.writeField(key, path, value, options?)` and
  `EditorApi.writeFields(key, entries, options?)`. The change counts in Publish, Discard and the change counter, the
  editor's next save doesn't conflict with it, and fields on the page bound to the same path repaint. The promise
  rejects when nothing was saved, and the panel keeps its text. The new `EditorApi.document(key)` reads the draft, and
  the `basedOn` option (`PanelWriteOptions`) refuses a save made from values older than someone else's change. They
  write fields of documents the page has loaded, not whole lists shown on the page. New `defaultStrings` key:
  `panelConflict`. A host that builds its own `EditorApi` object, in a test for example, must add the three methods. See
  `docs/chrome.md` → Panels.
- Go to field on the Publish sheet marks every field the document is still missing something on (#102). Each marked
  field gets a solid warning outline (`data-cms-state="unready"`), and the badge shows your `publishSchema` message on
  the field the editor is on. The other marked fields each wear a small "!" on their top right corner. Saving a field
  clears its mark. Publishing, discarding, another editor's change and Done clear them all. Nothing to change in a
  host, and no new strings or exports. See `docs/chrome.md` → Publish readiness.

### Changed

- A field's label now hides when any container on the page scrolls, not only the window (#102). It stayed behind when a
  scrolling box of yours moved the field.
- The badge no longer slides when it moves: only its opacity has a transition (#102).
- In a list or a group, a field that is saving, failed or ready to save now has a thin outline, and a thicker one with
  focus or while it is edited (#116). Focused and unfocused fields looked the same before, so a keyboard user couldn't
  see which one had focus. Colours are unchanged, fields in a stacked list keep their own outline, and there is nothing
  to change in a host.

### Fixed

- The badge on a media field laid out inline or with `display: contents`, a default `<picture>` included, now sits on its
  image (#102). It was placed from the wrapper's own line box, or at the window's corner when it had none.
- Go to field focuses the first copy of a field that isn't inside a `hidden` or `inert` element (#102). It could pick a
  hidden copy, and then nothing took focus.
- An item's toolbar can be reached with the pointer, and only one shows at a time (#105). An item in a list now counts
  as pointed at anywhere in its cell, the area that gets the tint, so the gap between an item and its toolbar no longer
  hides the toolbar, and it stays while the pointer heads for it across a neighbour's corner. With one item focused and
  another hovered, only the hovered one shows its toolbar; a key press brings it back to the focused one. Escape hides a
  toolbar that hovering brought up. A tap that brings a toolbar up doesn't also press the button that appears under it.
  On a touch screen, opening an item's actions closes the open ones of any other list.
  No new exports, attributes or strings for hosts. See `docs/chrome.md` → Lists.
- A field inside a list no longer goes back to its old text after a save (#98). When a list was redrawn from a page
  rendered before the save, or Undo brought an item back, a field of another document in it could show the old value
  while the draft held the new one.

## [2.1.0] - 2026-12-30

### Added

- Stacked lists (#83, keyed lists on stacked, clipped or full-bleed hosts). `edit.list(path, { layout: "stack" })`
  (`data-edit-list-layout="stack"`) dresses a slideshow or carousel as one frame inside the list's own box, and puts
  its index in the editing bar: a row with a chip per item, Add and the current item's tools, plus a
  "Go to {noun} index" button after the current item for keyboard users. The chrome shows one item at a time while
  editing. Hosts render every item reachable in the editor's render, pause autoplay, make the list fill the box that
  clips it, and render one copy of the list while editing (`docs/chrome.md` → Lists → Stacked lists). New token
  `--cms-list-halo`. New `defaultStrings` keys: `itemRemovedStack`, `stackSkip`, `stackStrip`, `stackEarlier`,
  `stackLater`, `stackMoveEarlier`, `stackMoveLater`, `stackDuplicate`, `stackRemove`, `stackCloseActions`,
  `stackSwitched`.
- Publish-only rules (#84, store: publish-only rules). A `RegistryEntry` may declare `publishSchema`, a zod schema the
  whole payload must also pass to go live, so a draft can be incomplete while publishing checks more. `publish`,
  `publish({ at })`, `publishDue` and `publishPaths` refuse a failing payload with the new `PublishRuleError` (it
  extends `ContentValidationError`); reads and draft writes never check it, so a live document that fails it keeps
  serving and can be edited. `publishDue` clears the schedule of a document that fails the rule and reports it once,
  without retrying. Over HTTP the publish routes answer the existing `422 validation` with `rule: "publish"`, and the
  new `POST publish-check { key }` (`ContentClient.publishCheck`) says whether the draft is ready and why not, each
  issue naming its field as a keyed path string (`field`). The new
  `publishIssues(entry, payload)` helper is the check itself. **Custom stores** must call it (or parse
  `publishSchema`) in `publish`, `publishDue` and `publishPaths`: the contract suite's new publish-rule cases run by
  default (the `publishDue` ones need `reopen`), using a rule on `contractRegistry`'s `note` entry, so a host passing its
  own registry must merge that entry as is. A `publish-due` `failed` entry and `ContentRequestError` carry
  `rule: "publish"`. See `docs/store.md` → Publish-only rules.
- The Publish sheet shows what a document still lacks before Publish (#84): each row asks `publish-check`, lists the
  host's messages with Go to field (it focuses the field), and Publish all skips a document that isn't ready
  ("Publish 2 of 3"). New `defaultStrings` keys: `readinessChecking`,
  `readinessOne`, `readinessMany`, `readinessGoTo`, `readinessGoToFor`, `readinessOffPage`, `readinessLocked`,
  `readinessFailed`, `readinessStale`, `readinessSkipNote`, `readinessAllHeld`, `readinessSkipped`,
  `readinessScheduledSkipped`, `readinessHeldAlso`, `readinessShow`,
  `publishSome`, `scheduleSome`. See `docs/chrome.md` → Publish readiness.

- `writeFields`, an atomic multi-path draft write (#87, store: write several paths in one draft write). For fields that
  must change together to stay valid, such as a union's discriminator and its payload, or a start and end date. Every
  entry applies or none does, the result is validated once, and there is one version bump, the schedule cleared and no
  revision. `ContentStore.writeFields?(key, entries, context)` is **optional** and becomes required in 3.0. The SQLite
  store implements it. Also new:
  - `POST {base}/fields { key, entries, expectedVersion? }`, mounted only when the store has the method. It checks
    `canEdit` once and fires one `field` change.
  - `ContentClient.writeFields`.
  - `WriteEntry` and `WireWriteEntry`, and `FieldsRequestSchema` from `@yl/editor/http`.
  - The pure `applyWrites(payload, entries)` from `@yl/editor`. A custom store builds its `writeFields` from it (recipe
    in `docs/store.md` → writeFields).

  Paths are resolved against the payload as it was before the call, so entry order never changes the result. The
  contract suite's `writeFields` cases run when the store has the method. **Hosts on the SQLite store:** upgrading
  mounts `POST fields` with no opt-in. If you wrap `writeField` to sanitise, audit or check paths, wrap `writeFields`
  too, or leave it out of the store you pass to the handlers.
- Video media fields (#90, Chrome: render and edit video media values, a still plus a loop). A media field whose
  element is a `<video>`, or a wrapper holding one, now gets a content render: the chrome writes `poster`, each
  direct `<source>`'s `src` and `type` (or the video's `src` when it has no sources), then calls `load()` once when a
  URL changed. A video that was paused stays paused; one that was playing plays again through the host's own
  `autoplay`. The chrome never calls `play()` on host markup and never touches `muted`, `loop`, `playsinline`,
  `autoplay` or `controls`. Done, `destroy()`, Discard, Restore and Take theirs give the markup back exactly. The default
  widget previews a video with its poster first; hovering or focusing the preview plays it muted, leaving or blurring
  stops it, and a pause control shows while it plays. Touch and reduced motion get a play button instead. A video
  field has no alt text (its value is stored as decorative). A video's render keeps one URL in each
  `sources[i].srcset` (`docs/store.md` → Media). New `defaultStrings` keys: `mediaAddVideo`, `mediaEmptyVideo`,
  `mediaChooseVideo`, `mediaDropHintVideo`, `mediaRemoveVideo`, `mediaPlayVideo`, `mediaPauseVideo`,
  `mediaVideoProcessing`, `mediaPlayHint`, `mediaTapHint`, `mediaReadyAnnounceVideo`, `mediaMissingVideo`,
  `mediaAnyVideo`. **CSP:** the local preview of a video file needs `media-src blob:` (beside `img-src blob:`).

### Changed

- **A `<video>` media field is now written by the chrome** (#90). Hosts that followed the old warning ("video fields
  get no content render yet") and render video from `cms:change` should call `preventDefault()` on that event to keep
  rendering it themselves. The warning is gone; new warnings cover `src` beside `<source>` children, `autoplay`
  without `muted`, a ready video with no poster, and a video source `srcset` holding more than one URL. The type name
  for `video/quicktime` is now `MOV` (was `QuickTime`), and `.webm` reads `WebM`.
- A draft that fails its own schema is now held back by the Publish sheet as not ready, with the schema's messages and
  Go to field, instead of being sent and refused with a `422` (#84). This applies on every host, with or without
  `publishSchema`; the server still refuses it as before.

### Fixed

- A save no longer fails at once with "database is locked" when another connection writes to the same SQLite file (#109):
  the SQLite store takes the write lock before it reads, so `busy_timeout` applies. If you call the store inside your
  own transaction, begin that one as immediate (`docs/store.md` → Transactions).
- Stacked lists (#106, stacked lists, rare-data and edge follow-ups from #83 review round 12): an undo from the
  notice now makes the restored item current on the stack when a plain copy of the list comes first in markup, and
  its announcement and focus follow the stack, never moving focus into the plain copy (an undo pressed in the plain
  copy itself keeps them there); Enter
  on the current chip and Esc back from the row focus the item's first editable field in page order, never a locked
  one, and move no focus when it has none; the copy dressed as the stack is picked from the markup alone (a copy
  outside every list item first, then markup order), so a copy inside another list's item, earlier in markup or
  turning nested when its outer document loads, never takes the stack from a top-level copy or leaves the page with
  none. A hidden item's descendant with its own `visibility: visible` now gets
  one console warning per list (`host-shows`), read at the next switch or at Done from the items already hidden at the
  previous one, so a host's fade has ended and a paused animation never holds it back; see `docs/chrome.md` → Lists.
- `publishPaths` now resolves every path against the payloads as they were before the call (#87). Before this fix, an
  entry that replaced a keyed item or rewrote its `_key` could redirect a later entry's `[_key=…]` path, so the result
  depended on entry order.

## [2.0.0] - 2026-12-14

### Breaking

- `ContentStore.publishPaths(key, entries, context?)` is a required method (#82, publish one field or a set of paths
  without publishing the rest of the draft). A custom store must implement it before upgrading, or it no longer
  type-checks and fails `runContentStoreContract`. The shipped SQLite store has it and needs no migration. Semantics:
  `docs/store.md` → `publishPaths`. This ships as 2.0.0.
- Revisions record their payload version (#86, restore migrates old revisions). **Apply `migrations/0005_revision_payload_version.sql`
  before upgrading**: it adds the nullable `revisions.payload_version` and sets it to 1 where the document is at payload
  version 1, else leaves it `NULL` (unknown). `Revision` and `WireRevision` gain a read-only `payloadVersion: number | null`.
  A custom store must store the version on every revision (the entry's current version for `publish`, `publishPaths`
  and `restore_revision`; the document's payload version for `retire`, `restore`, `rename` and `unpublish`), return
  it from `revisions()`, and pass the two new contract cases, which need the new `forgetRevisionVersions` option next to
  `reopen`. See `docs/store.md` → Restoring an old revision.
- #89 (a scheduled publish fires a `schedule` event): `POST publish` with `at` now notifies `onChange` as `action:
  "schedule"`, with the scheduled draft as `document`, and no longer as `publish`. The `ChangeAction` union gains
  `schedule`, so a host with an exhaustive switch over `action` must handle it, and a cache rebuild listening to
  `publish` no longer sees draft content. `publish` without `at`, `publish-paths` and `publish-due` still fire
  `publish`. This ships as 2.0.0.

### Added

- `publishPaths` on the store (#82): puts each entry's value live, `{ path, value? }` (without `value`, the draft's
  value at `path`), and leaves the rest of the draft unpublished. One version bump and one `publish` revision. It
  returns the published view, as `publish` does. The draft is dropped when it then equals the published payload, and
  kept, with its schedule, otherwise. With a draft, an index step must land on items with the same `_key` in the
  published payload and the draft, or it is refused: publish a plain array whole, or use a keyed path. `PublishPathEntry` is exported from `@yl/editor`.
- `POST publish-paths` (#82): body `{ key, entries, expectedVersion? }` with 1 to 100 entries, answers the published
  `{ document }`, notifies `onChange` as `action: "publish"` with it. It asks `canPublish`, and `canEdit` too when an entry carries a `value`.
  `ContentClient.publishPaths(key, entries, { expectedVersion })`, `PublishPathsRequestSchema` and
  `WirePublishPathEntry`. See `docs/http.md`.

- Tags widget keys (#81, compact tag chips): the chips are one Tab stop, an APG layout grid. ← → ↑ ↓ Home End move between
  them; Delete or Backspace on a chip removes it and focuses the next chip, else the previous, else the input; Backspace
  in the empty input focuses the last chip. See `docs/chrome.md` → Widgets → Tags.
- Two strings (#81): `tagRemoved` ("Removed {tag}."), announced once after each removal by key or by the ×, and
  `removeTagHint` ("Press Delete to remove."), each chip's description.

### Changed

- Tag chips are compact (#81): a smaller chip with its remove × as a badge on the top end corner, shown on hover and
  keyboard focus and always on touch. Its target is 24px with a pointer and 44px on touch, centred on the badge, with
  wider gaps on touch so no target covers another chip or a tag's text. The badge pops in and swells under the pointer,
  and the chip previews its removal in the danger colour; opacity only with reduced motion. A long tag wraps inside its
  chip. The chip markup (`div`s with grid roles, new internal classes `cms-chip__cell`, `cms-chip__label` and
  `cms-chip__remove`) is internal; the × is out of the Tab order, reached through the chip's keys.

### Fixed

- `restoreRevision` restored a revision written under an older schema without migrating it, so it failed validation
  (#86, restore migrates old revisions). A revision behind the entry's version now runs `migrate` first; a revision of
  unknown version is validated as stored and, failing, refused with `DocumentStateError` ("revision predates version
  tracking"). Nothing is written on a refusal.

## [1.0.0] - 2026-12-13

### Added

- `docs/agents.md` (#30, agent DX): the page an agent in a host repo reads first. A task to API to doc table, the rules
  that bite, how to verify your work, and where things are in `node_modules/@yl/editor`. The README links it.
- Every public export carries a doc comment (#30, agent DX), so editor hover text and the `.d.ts` files explain it.
  The entry points (`mountEditor`, `createContentHandlers`, `editable`, `documentAccess`, …) add an `@example` and a
  `@see` naming the doc section. `src/public-docs.test.ts` fails on an export without one.
- `src/docs-samples.test.ts` (#30): fails when a `@yl/editor` import in a doc sample names something the entry no longer
  exports, or when a doc cites a demo, e2e or `src/` path or symbol that is gone, or when a `docs/<file>.md → Section` pointer
  (in the docs or a `@see`) names no heading.
- `docs/adopting.md` (#30, adoption guide for host sites): one page a host follows from install to upgrades (store,
  access, server, page, chrome), with a checklist for each host shape. The README links it.
- Value lists (#68, reorder an array of document slugs in place): `edit.list(path, { keyBy: "value" })` writes
  `data-edit-list-key-by="value"`, and the chrome orders that array of unique strings in place with the drag handle,
  Move up and Move down (no Add, Duplicate, Remove or Undo). Only items that are shown, stored and not `inert` are
  ordered and counted; the outline is drawn around the list element's own box, so every card in it is inside, the
  pinned lead and unstored or inert cards included, however deeply nested. Each orderable card's band is its own box
  plus `--cms-list-pad`, with its toolbar on the band's top edge at the card's left, and no lines are drawn between
  cards; keyed lists keep their lines. A drag reads the list's direction from the cards' boxes once, when it starts. A
  move is one `array` `move` resolved by value on the stored array when the write goes out, so values the
  page doesn't show never move. One that lands after Done or `destroy()` still puts the items in the stored order. Hosts store new values themselves, turn `grid-auto-flow: dense` off in edit
  mode, lift CSS-only filters and bind card listeners by delegation. See `docs/chrome.md` → Lists → Value lists.
- `edit.item(path, item, index, attrs?)` takes `{ label }` (`data-edit-item-label`), and a string item now also carries
  `data-edit-item-value`. A list without `keyBy: "value"` ignores it; the warning such a list already gets (its items
  have no `_key`) now suggests `keyBy: "value"`, so it still warns once. New type `EditableItemAttrs`.
- `uniqueItems(z.string())` from `@yl/editor`: an array schema that refuses a value stored twice or an empty one, naming
  it, as `keyedItems` does for keys. Optional.
- New `defaultStrings` key `itemMoveGone`: "{item} couldn't move: the saved order has changed. The page now shows the
  latest version.", announced when a value-list move finds its value or neighbour gone; the list then catches up.
- A list swap that brings markup for a document the session hasn't loaded loads it first, so its fields come in
  editable instead of locked. The load shares the swap's 15-second limit; past it, or on a failure, they come in locked
  as before. A drag that a swap cancels announces `listBusy`.

### Changed

- **Breaking** (#31, 1.0 gate): one batch of public-surface changes before 1.0, after which breaks are avoided.
  - `@yl/editor` exports an explicit list. `OnPublish`, `RevisionSchema` and `ArrayOpSchema` are no longer exported,
    and `SchemaRegistry.entries` is gone (nothing called it).
  - `EditableAttrs` is renamed `EditableFieldAttrs`, and the root now exports it (`Editable` already used it).
  - `@yl/editor/chrome` no longer exports `defaultWidgets`, `createDefaultWidgets`, `missingWidget`, `startMediaTask` or
    the `MediaTask*` types. `mountEditor({ widgets })` still merges your widgets over the defaults.
  - `AccessEngine.can` is removed; use `holds`.
  - `createSqliteContentStore(db, registry, { clock, onReadIssue })`: the clock moves into the options object.
  - `defaultStrings` is frozen and `Strings` is read-only. The unused keys `reloadToSee`, `revisionsTitle`, `yes` and
    `no` are removed. `itemRemoved` and `pasteAnnounce` take a `{shortcut}` placeholder, filled per platform (`⌘Z` and
    `⌥F10` on a Mac, `Ctrl+Z` and `Alt+F10` elsewhere); an override must keep it.
  - Only `cms-root`, `cms-field`, `cms-list`, `cms-list__add`, `cms-list__frame`, `cms-group`, `cms-group__frame`,
    `cms-popover` and `cms-toolbar` stay stable for host CSS, with the `--cms-*` tokens. Every other chrome class is
    internal and may change. See `docs/chrome.md`.
- **Breaking** (#31, security): any draft write (`writeField`, `arrayOp`, `restoreRevision`) clears a scheduled
  publish, so an editor without publish rights can no longer change what a publisher scheduled. Schedule again after
  editing. A document that failed `publishDue` validation must also be scheduled again once repaired.
- **Breaking** (#31, security): the `discard` handler also asks `canPublish` when the discard would delete a document
  with history (nothing published, revisions stored), so edit rights alone can no longer delete a document's history.
  Refused with `403 forbidden`. The discard is tied to the version both verdicts were asked about: a publish or
  unpublish landing in between is `409 conflict`.
- **Breaking** (#31, 1.0 gate): the content client has its own zod-free entry, `@yl/editor/client`
  (`createContentClient`, `ContentRequestError`, the response types, `ErrorCode`, `isErrorEnvelope` and the media
  helpers). `@yl/editor/http` and `@yl/editor/chrome` no longer export it. `@yl/editor/http` exports an explicit list:
  the handlers, the request schemas and types, `ErrorCode` and `ErrorEnvelope`. `ERROR_STATUS`, `DEFAULT_BASE`,
  `REQUESTED_WITH_HEADER`, `REQUESTED_WITH_VALUE`, `MAX_FILENAME_LENGTH` and `ErrorEnvelopeSchema` are gone from it.
- **Breaking** (#31, wire): `GET document` answers `published: { state: "none" } | { state: "ok", payload } |
  { state: "unreadable", text }` instead of `publishedPayload`, which held three meanings in one field.
- **Breaking** (#31): every client write takes `{ expectedVersion }` as its last argument: `field`, `array`, `retire`,
  `restore` and `rename` (the last three could not send one before). `publishDue()` takes no `now`.
- **Breaking** (#31, wire): a `405` answers with the new `ErrorCode` `method_not_allowed` instead of `bad_request`, and
  `ContentHandlers.routes` is `{ method, name }[]` instead of `"METHOD name"` strings. `retire`, `restore` and `rename`
  accept an optional `expectedVersion`, like the other writes.
- **Breaking** (#31, security): `GET documents` leaves out a key the caller can neither edit nor publish, as if it
  were unknown, unless the document is live, so drafts, unpublished and retired documents can't be probed by slug. A
  live one keeps its summary with access denied, so the chrome still names why it is locked.
- **Breaking** (#31, security): `publish-due` no longer takes `now` from the request; the store clock decides what is
  due. A `now` field is ignored.
- Right-to-left pages are not supported (#31). The chrome warns once per mount on a `dir="rtl"` page. See
  `docs/chrome.md` → Right-to-left pages.

- The published package now carries `docs/*.md` and `CHANGELOG.md` (#30, agent DX), so an agent in
  `node_modules/@yl/editor` can read the docs the chrome's console warnings point to. `docs/specs/` and `docs/images/`
  stay out. The demo and the e2e specs still live in the repository only.
- `docs/adopting.md` cites demo files by function or constant name instead of line numbers (#30).
- Text inputs and selects draw their border with a new token, `--cms-input-border`, which reaches 3:1 on `--cms-bg`
  (WCAG 1.4.11) in light and dark: `#878c98` and `#6e7383` by default, `#93877a` and `#7a6c5f` in the Editorial example
  theme (#62, input borders below 3:1 contrast). Inputs look darker; buttons, chips and separators keep `--cms-border`.
  A host that sets its own `--cms-bg` or `--cms-border` should set `--cms-input-border` too: inputs no longer follow
  `--cms-border`.
- A background task (`ctx.continueInBackground`) that the editor stops is told nothing afterwards: the chrome
  unsubscribes before it calls the task's `abort()`, so a task that notifies its listeners from `abort()` no longer
  shows a failure toast. A task whose `abort()` throws no longer stops the chrome from tracking a task handed over in
  the same step, and no longer breaks Done's Stop and finish, `destroy()`, `refresh()`, Discard or Restore: the error
  goes to `console.error` (`continueInBackground` still throws it to the widget). The same holds for a throwing
  `subscribe` or unsubscribe, and `abort()` still runs after one. Both come from moving the media field lifecycle into a pure core (#64, pilot a functional core for
  the media field lifecycle); everything else behaves as before.

- **Breaking:** popovers and the rich text toolbar are placed with `transform` (#69, keep the chrome inside the safe area
  under `viewport-fit=cover`). A host that sets its own position on `.cms-popover` or `.cms-toolbar` must also set
  `transform: none`, and a `position: fixed` child inside a host widget's popover is placed from the popover.
  `--cms-space-1`, `--cms-space-3` and `--cms-space-4` need a unit (`0px`, not `0`).

### Fixed

- The chrome loads a page with more than 100 editable documents (#30, found in review). `ContentClient.documents`
  sent every key in one `GET documents`, which the handlers refuse past 100 keys with `400`, so no field became
  editable. It now dedupes the keys and splits them into requests of at most 100 keys and about 6 kB of query, one
  after another, and merges the answers.
- `docs/chrome.md` corrections (#30): `onExit` runs once Done has finished (after the Finish editing sheet when
  uploads were still going), not when Done is pressed; and a `BackgroundTask`'s `state` can also be
  `{ phase: "ready" }`.
- Toasts use their width (#71, toasts use their full width, and toolbar tooltips stay inside the window). A toast was
  as wide as the half of the window right of its centre, so on a 390px phone an error toast wrapped into a 195px column
  and its buttons wrapped inside. It is now as wide as its content, up to the window less its gaps, capped by a new
  token `--cms-toast-max-w` (`40rem`); before, the cap was half the window (640px at 1280px). A long message wraps at
  the cap, and when its buttons wrap onto their own row the toast keeps the cap's width. A word wider than the cap (a
  URL, a path) wraps instead of running out of it. A toast with no buttons no longer keeps an empty actions row (a 12px
  gap beside "Saved"). **Breaking** for host CSS: the toast now sets `width: max-content`, so a theme that stretched it
  with `left` and `right` must also set `width: auto`; a theme that sets `max-width` on `.cms-toast` replaces the window
  clamp too, so set `--cms-toast-max-w` instead, as a length (`none` or a keyword drops the clamp; use `100vw` for no
  cap). The toast's own rules and the tooltip's are now scoped to `.cms-root` (the action-row and motion rules it shares with
  sheets and popovers are unchanged).
- Rich text toolbar tooltips stay inside the window and the safe-area insets (#71). Each is centred under its button
  and slides inward where that would cross an edge, keeping `--cms-space-2` (8px) or the inset, whichever is larger. It
  is placed again whenever the toolbar is (scroll, resize, the link or paste row), and wraps if it is wider than the
  window. On a toolbar with a top border it now sits `--cms-space-2` under its button, not that plus the border.
  **Breaking** for host CSS: the tooltip is placed with `transform` from `--cms-tooltip-centre`,
  `--cms-tooltip-bar-left` and `--cms-tooltip-top`; `--cms-tooltip-left` is gone, and its `white-space` is no longer
  `nowrap`.
- The list tag ("Team · 2 of 4") moved from the outline's top-left corner to its bottom edge, at the right (#74). It
  covered the first item's drag handle and Move up in a row, a grid or a value list, and on touch hid its chip for
  good. Toolbars and touch chips now also paint above the outline and the lines between items, which ran through
  them, and the line above the Add row now shows across a list with a background. **Breaking** for host CSS: while
  editing, the list is its own stacking context, so a host element positioned inside it no longer rises above content
  after the list, and its items get `z-index: 1` (2 while hovered or focused, 3 while open or dragged, 2 at rest on a
  touch screen): a host `z-index` below 1 on items brings the line back. A tag wider than its list cuts its label and keeps its count: the label is in a new stable class,
  `.cms-list__tag-label`, and the rest of the tag's text is in spans (the tag no longer holds one text node). See
  `docs/chrome.md` → Lists.
- `destroy()` with a list write on the wire no longer dresses the list again when the write lands: the markup stays the
  host's, as it does for a field save that lands after `destroy()`, and a move still puts the items in the stored
  order. A Remove or Undo that lands after `destroy()` no longer shows a toast or starts an Undo timer, and nothing that
  lands after `destroy()` (an Add or Duplicate, a list write answered with a conflict, a list swap queued behind
  another) requests the page again or writes a field's state. A list write, Publish, Discard, Restore or Unpublish that
  fails after `destroy()` shows no toast, because the chrome is gone; its promise still rejects (#68).
- An inline list item on one line (a `display: inline` `<a>` or `<span>`) is measured from its border box less its
  borders: its padding box was read from a client box of 0 × 0, so its band came out about twice too tall. Keyed
  lists, value lists and groups measure it this way now. An inline item that wraps onto two lines, or resizes on its
  own, is not supported; use `block` or `inline-block` (#68).
- On a page with `viewport-fit=cover`, the Edit button, bar, toasts, panels, popovers and rich text toolbar no longer sit
  under the sensor housing, the rounded corners or the home indicator, in portrait or landscape (#69). See
  `docs/chrome.md` → Safe area.
- An open popover finds its field again when the window is resized or the phone is turned, and is placed under its field
  on a page whose `body` is positioned (#69).
- A popover on a field near the right edge no longer runs off the window, and a panel in a very short window no longer
  runs off the top (#69).

### Security

- The rich text sanitiser caps nesting at 100 open elements and decides each node's block content once (#31). Deeply
  nested input (about 8,000 levels) overflowed the stack, and 36 KB of nested `<span>` blocked the server for seconds.
- `GET document` answers `published` in state `unreadable` when the published payload's `migrate` throws (#31); it
  used to send the unmigrated payload as if readable, so the publish sheet diffed it against the migrated draft.
- The rich text sanitiser drops an unclosed dropped element (`svg`, `button`, …) only up to the end tag of an element
  open outside it, and treats a self-closing `<svg/>` or `<math/>` as empty (#31). Known limit: badly mis-nested markup
  inside a dropped element can lose text after it until an outer end tag.
- A discard whose history check can't read the revisions treats the document as having history and asks `canPublish`,
  instead of answering `500` (#31).
- Untyped callers of the old shapes now fail loudly (#31): `createSqliteContentStore` throws on a clock function as its third argument or on a fourth argument, and a client write rejects a bare-number `expectedVersion`.
- A `409 conflict` carries `current` (the draft) only for a caller that passes `canEdit` (#31). Before, a caller who
  could publish but not edit read the whole draft through a stale `expectedVersion` on `publish`, `unpublish`,
  `retire`, `restore` or `rename`. Clients must treat `current` as optional.
- The chrome, after a `409` without `current` (a caller who may publish but not edit), reads that document's summary
  once and takes its version, so the next Publish or Unpublish goes through instead of conflicting until a reload
  (#31). Nothing is repainted.
- `discard` and `documents` decide "nothing published" from the published view, the same fact the store deletes on,
  not from `publishedAt` (#31). A row with `publishedAt` set and no published payload no longer lets an edit-only
  caller delete its history, nor shows its summary to a caller with no rights. Custom stores must pass the new
  contract row: `discardDraft` deletes exactly when the published view, retired included, reads nothing.
- The handlers cap JSON request bodies before parsing them (#31): new option `maxJsonBytes`, default 1 MiB. A larger
  body is `413 too_large`, refused from its `Content-Length` before anything is read. Before, any caller could send an
  unbounded body, read before access was checked.
- `create` checks the slug format before it asks `canEdit` (#31), so an `Access` never sees a key built from an invalid
  slug. `docs/http.md` now has a Host responsibilities section, and says `rename` asks its verdict on the source key.
- `@yl/editor/sqlite` types need `@types/better-sqlite3` in a strict TypeScript consumer; `docs/adopting.md` says so.
- `SECURITY.md` lists what the package does and what the host must do.

## [0.6.0] - 2026-12-01

### Changed

- **Breaking:** `MediaStore` is reshaped as `MediaStore<V>` (#3, Media: reshape MediaStore and ship a default media
  widget). `upload(body: ReadableStream<Uint8Array>, file, field, context & { signal })` streams the file instead of
  taking a `Uint8Array`, and answers `{ status: "ready", media }` or `{ status: "processing", job, retryAfterMs? }`.
  The new optional `accept` refuses early, `job` and `cancelJob` serve a job, and `resolve(ids)` is batched and answers
  a `Map` of `{ id, render, variants }`: `variants` is the host's own shape (`V`), and `render` (`MediaRender`) is what
  the editor reads, in HTML's vocabulary (`src`, `srcset`, `sources`, `width`, `height`, `poster`). `role` is gone (the
  store gets the field as `{ key, path }`), and `alt` is no longer upload metadata: it lives in the field's value.
  Refusals are `MediaRefusal` (`too_large`, `unsupported`, `invalid`, `busy`). See `docs/store.md` → Media.
- **Breaking:** `MediaVariantSchema` and `MediaVariant` are removed; `MediaRender` and `ResolvedMedia<V>` replace them.
- **Breaking:** `ErrorCode` gains `job_not_found` (404), `route_not_found` (404), `too_large` (413), `unsupported`
  (415) and `busy` (503), so an exhaustive switch over it needs the new cases. `ErrorEnvelope.error` may carry `limit`
  on `too_large`.
- **Breaking:** an unknown route answers `404 route_not_found` instead of `not_found`, so it is never mistaken for a
  missing document. The client logs one `console.warn` per client when it gets one.
- `POST media` no longer refuses a missing or empty `X-Upload-Filename`: the name becomes `image.<ext from type>`. A
  name past 200 characters is cut, keeping its extension. The client sends a well-formed name (a lone surrogate made
  `encodeURIComponent` throw), named and cut the same way; `mediaFilename(name, type)` is exported from
  `@yl/editor/http`.
- A render with a blank `src` is unusable in the handlers and the client, and `sources` entries with an empty `type` or
  `srcset` are dropped. The client's `media(key, ids)` also splits a request at about 6 kB of encoded query.
- Chrome: a `strings` override that isn't a string is ignored with one `console.warn` per key (it used to show as
  "undefined").
- `ContentRequestError` has `retryAfterMs` (from a `Retry-After` header) and `limit`, and takes them as a sixth
  constructor argument. A `413`, `415` or `503` without the error envelope now maps to `too_large`, `unsupported` or
  `busy` by its status instead of `internal`.
- The router takes several methods per route name; a wrong method's `405` lists all of them in `Allow`.
- Chrome: the paths in a diff (the Publish, Discard and Revisions sheets) use the new `--cms-font-mono` token instead
  of the browser's monospace default, and the italic toolbar button follows `--cms-font` instead of a fixed Georgia, so
  the default look changes: the "I" is now sans-serif like the other buttons (#8, Chrome: example host theme
  stylesheet).

### Added

- Chrome: the default `media` widget (#3, Media: reshape MediaStore and ship a default media widget), replacing "No
  editor registered for media". A popover (a bottom sheet under 40em) with Choose file, the file's row (name, then
  `{size} · 42%`), a native progress bar, a preview, Alt text and Decorative; Replace keeps the alt text and asks
  "Is it still right?"; Remove image on wrapper fields only. A wrong type, a file over `maxBytes` and an unreadable
  file are refused before a byte is sent; server refusals, failures with Retry, a job given up with Keep waiting, and
  a saved image the store no longer knows each have their state. Leaving mid-upload hands it to the background
  (ready to save, as below); reopening the field shows it again. A file dropped or an image pasted inside the popover
  uploads too. At rest, an empty wrapper shows "Add image" (`data-cms-empty` now carries `mediaAdd`), the field's
  description says empty, uploading, upload failed or no alt text, and a loaded value with no alt text gets a "No
  alt text" chip beside its badge (after it, else before it, else under it, never over it). New strings `mediaFieldMessage` ("{label}: {message}", for failures told outside
  the popover) and `mediaProcessingLabel` ("Processing {name}"). New `chrome.css` rules (`.cms-media`,
  `.cms-media__*`, `.cms-progress`, `.cms-field[data-cms-empty]`, `.cms-badge--warning`). The local preview needs
  `img-src blob:` in the host's CSP, else it shows a tile. See `docs/chrome.md` → Media fields → The default media
  widget.
- Chrome: drop and paste on media fields, the drop guard and the veil (#3, Media: reshape MediaStore and ship a
  default media widget), with the default media widget only. A file dragged over an editable media field gives it
  `cms-field--drop` and the badge "Drop to upload to {label}" (`mediaDropHere`); dropping it, or pasting an image with
  the field focused, opens the popover and uploads it (several files take the first, `mediaManyFiles`; a folder is
  unreadable; a running upload is replaced). A locked field says `notEditable`, a busy list `listBusy`. While editing,
  a page-wide guard refuses file drops outside media fields (`dropEffect = "none"`), so a missed drop never navigates
  away; it acts only in the bubble phase on events nobody handled, so a host's drop zones and file inputs keep
  working. A drag started in the page is never a file drop: while editing, a page drag that carries data gets the
  extra type `application/x-yl-editor-drag` (visible to host drop zones), never written into an empty one; a host
  cancelling its `dragstart` or a file drag entering without the type ends the mark (a host's `clearData()` removes
  it: a known limit). `dragstart` inside a media field is cancelled, and a link dragged over a media field says
  `mediaUrlDrop`. An upload left running shows a veil (`.cms-media-veil`, with progress and `{name} · {status}`) over
  every copy of the field, `aria-hidden`, following scroll, resize, the layout (a `ResizeObserver` on the image and the
  document root) and every `cms:change`. New
  `chrome.css` rules: `.cms-field--drop`, `.cms-media-veil`, `.cms-media-veil__text`. See `docs/chrome.md` → Media
  fields → Drop and paste on the field, and the drop guard.
- HTTP: for a caller who passed the `canEdit` gate, `POST media` reads and discards what is left of the body
  whenever the store isn't consuming it: before calling `store.upload`, after it rejects, after the store cancels its
  stream (a store's cancel never cancels the request: a busy `503` or a `415` reaches the browser), and when the
  counter refuses, even after the answer. An answer goes after its drain. The store may answer first and keep reading
  (`MediaStore.upload`, `docs/store.md`; the contract checks it reads to the end or cancels; one that does neither
  leaves the browser waiting, a known limit). Draining is bounded:
  64 MiB in all and for at most 10 s (#3). Chromium, Firefox and WebKit all lost an early `413` while still sending;
  now they show it. A body declared past 64 MiB, or still coming after 10 s, is cancelled, and that browser sees a
  network error. A failed gate or a bad query answers at once.
- `mediaValue()` from `@yl/editor` (#3): the zod schema of a `media` field's value, `{ id, alt }` or
  `{ id, alt: "", decorative: true }` (`mediaValue().nullable()` for an optional image). It refuses `decorative` with
  alt text and any other key, so URLs and variants never get into content.
- `runMediaStoreContract(name, makeStore, { sample, processesAsync?, maxBytes?, count? })` from `@yl/editor/contract`
  (#3): the `MediaStore` contract as vitest tests (streams, aborts, limits, refusals, untrusted filenames, batched
  resolve, jobs scoped to their field).
- HTTP: `createContentHandlers({ media: { store, maxBytes } })` adds `POST media`, `GET media`, `GET media-job` and
  `DELETE media-job` (#3), gated by `canEdit` on the field's document, with the usual guard and envelope. Uploads
  stream through a byte counter; a declared length past `maxBytes` and a refusal from `accept` answer before the store
  reads the body (which is then drained, below). `201 { media: { id, render } }` or `202 { job, retryAfterMs? }`; `busy` carries `Retry-After`; variants
  never leave the server, and neither does a render that breaks its shape (positive integer `width` and `height`, a
  string `src`): `GET media` leaves it out, a ready answer becomes `500`, with one `console.warn`. Without the option
  the routes are `404` with one `console.warn`. See `docs/http.md` → Media.
- Client: `uploadMedia(field, file, { onProgress, onSent, signal })` over `XMLHttpRequest` (injectable with the new
  `xhr` option), `mediaJob(field, job)`, `cancelMediaJob(field, job)` and `media(key, ids)` (#3). Bodies are
  hand-checked without zod; `media` leaves an unreadable render out instead of failing the batch. `parseRetryAfter`
  and the media wire types (`WireMedia`, `WireMediaRender`, `MediaUploadResult`, `MediaJobResponse`, …) are exported
  from `@yl/editor/http`.
- Chrome (internal, for the default media widget to come): `src/chrome/media-task.ts`, the upload and poll task with
  the failure policy (poll backoff 1, 2, 4, 8 then 15 s; `Retry-After` clamped to 1–60 s; give-up after 10 minutes or
  6 failed polls in a row, never while the tab is hidden, and at most one poll a minute while hidden past the
  deadline; offline sends nothing and re-checks every 15 s; a 60 s stall timer; at most 3 automatic resends on `503`).
  Exported from `@yl/editor/chrome` since the lifecycle part below.
- `editable(docKey)(path, "media", { label, accept?, maxBytes? })` (#3): `accept` becomes `data-edit-accept`
  (comma-joined) and `maxBytes` `data-edit-max-bytes`, hints for an early refusal; a `maxBytes` that isn't a whole
  number above 0 is a `RangeError`.
- Chrome strings for media fields (#3): every `media*` key of the approved prototype (`mediaAdd`, `mediaUploading`,
  `mediaWrongType`, `mediaRefused`, `mediaFileStatus`, …) plus `mediaThisFile`. See `docs/chrome.md` → Media fields.
- Chrome (internal, for the default media widget to come, #3): `src/chrome/media-value.ts` (reading and writing a
  media value by hand, the hints, accept matching, size and type formatting, the publish diff) and
  `src/chrome/media-render.ts` (the content render's target, what it writes and gives back, `data-cms-empty`, the
  markup warnings, a cancelable `cms:change` before the write, and a session render cache with batched `GET media`).
  Not wired into the editor yet; `docs/chrome.md` → Media fields states the contract it will follow.
- Chrome: background tasks and the media lifecycle (#3). `WidgetContext.continueInBackground(task)` lets a widget
  leave while `task` (`BackgroundTask`: `{ done, abort, state?, subscribe? }`) runs; the chrome keeps one per field and
  shows it on the field (`data-cms-state="uploading"`, or the failed outline with an error toast offering the task's
  action). A task that finishes in the background never saves by itself (ruling of 2026-11-29): the field becomes
  ready (`data-cms-state="ready"`, a `--cms-success` outline, the badge `mediaReadyBadge`), and a toast
  (`mediaReadyToast`) offers Save (`mediaSave`), which commits it through the same path as `commit`, and Open
  (`mediaOpen`), whose widget's Done saves it and Esc keeps it ready. One finished while its widget is open is the
  widget's, as before, and one handed back as it finishes is saved as leaving. A ready or failed task kept back by an
  open popover, or a ready one by an open Publish sheet (which offers no ready toast), is told once that has gone. A
  task whose `done` rejects on its own fails with `mediaServerError` and offers Open; an abort the chrome didn't issue is an abort. `BackgroundTaskState`
  gains `{ phase: "ready" }`, which `startBackgroundMedia` reports, and a task's `done` must be a native `Promise`. `ctx.background` is the
  field's running or ready task when the widget opens again; `continueInBackground` called after the widget has
  closed aborts the task it is given. Done with an upload going or ready shows the Finish editing sheet (Keep
  uploading / Stop and finish while one runs, which stops the running and failed ones and leaves ready ones to the
  ready actions; Save and finish (`mediaSaveAndFinish`) / Discard upload
  (`mediaDiscardUpload`) when only ready ones are left; a failure keeps it open with one Retry for the failures that can be retried and an Open for each broken one; Save and finish over a list write on its way says `listBusy`), which never finishes by
  itself, and `onExit` runs after it. A successful Discard or Restore drops the document's running and ready uploads
  (their toast says so, and the Discard sheet names each by phase: `mediaDiscardStops`,
  `mediaDiscardDropsReady`, `mediaDiscardDropsFailed`), Remove on a list item drops its upload and counts it as a dropped change, a write to the list
  of a positional address (`artists.2.photo`) drops its upload with a note once it lands (`mediaListChanged`; a
  write that doesn't land drops nothing, and Save writes nothing over one on its way), and a refresh that
  finds the document gone or locked drops its uploads with a note (`mediaCantSave`). Saving a ready value for an item
  removed meanwhile says `mediaItemGone`. A ready value that writes the same as where the field started (a legacy id
  against `{ id, alt: "" }`) sends nothing. New strings `mediaUploadPendingOneUnknown`, `mediaReadyPendingOne` and
  `mediaReadyPending` name uploads in the Finish sheet; `mediaSavedLater` from the prototype is not shipped. The
  Publish sheet notes uploads in progress (`mediaPublishPending`), ready values not saved (`mediaReadyNotPublished`)
  and missing alt text (`mediaPublishNoAlt`), and shows a media change as one line by filename. A `beforeunload`
  prompt is registered only while an upload runs or a ready value waits to be saved. `mountEditor({ media: { jobTimeoutMs } })` sets the poll's give-up time. `startMediaTask`
  and its types, `BackgroundTask` and `BackgroundTaskState` are exported from `@yl/editor/chrome`. With the default
  media widget registered (it lands in the next part), media fields render through the content render and carry
  `data-cms-empty`; going back to the value the page rendered gives the host's markup back without a `GET media`.
  With any other widget a media field gets `cms:change` with the value and no text write.
- Chrome: two live-region announcements made in one synchronous run are joined instead of the second replacing the
  first (a toast still replaces the toast).

- Chrome: plain fields can be grouped in one outline (#44, group close plain fields in one outline). Wrap them in an
  element with `editable(docKey).group()` (`data-edit-group`, set only in edit mode). The group gets one dashed outline
  around the wrapper's box and thin dashed lines between its fields, like a list; fields inside lose their own outline.
  A group can hold fields of several documents. Its fields are decided from the markup, not the layout, so a field
  hidden at some width keeps its group; the wrapper must stay block-level or `inline-block` in edit mode. A wrapper that holds a list, a group inside a group (the outer one
  wins) and a group inside a list item are ignored with a `console.warn`. A warning also names any pair of dashed
  outlines that cross and a wrapper whose `overflow` clips its outline. An inline wrapper is ignored with a warning. Lists now honour
  `--cms-list-pad: 0` and lengths other than px (set on `.cms-root` or the outline), measure inside a border on the list, and add their outline at the end
  of the list instead of the start. A list's own `display`, padding and bullets are no longer reset in edit mode (the
  chrome's rule for its sheet lists matched host lists too). Ungrouped fields look as before. Design: `docs/specs/artefacts/2026-11-field-groups.html`.
- Chrome: list items can be dragged to reorder (#43, lists: drag to reorder, row and grid lists, data-order
  announcement). In a `manual` list, each item's toolbar starts with a drag handle (`.cms-item__grip`, dragged with a pointer,
  `touch-action: none`). A drop makes one `move` write, like Move up and Move down, which stay as the single-pointer
  alternative. Escape or a cancelled pointer puts the item back. Arrow Up and Down on the focused handle move the item
  too, and focus stays on the handle. Lists laid out in a row or a wrapping grid draw their lines on the axis read from
  the items' boxes. In an `order="data"` list, the chrome reloads the list's markup from the page after a save, in the
  background. The reload never makes the list busy, and never replaces markup that holds focus or a pressed pointer,
  except the saved field. A saved field whose item changed place is
  announced (`itemSorted`), and focus follows the field.
  New `defaultStrings` keys: `itemDrag` and `itemSorted`.
- `keyedItems(itemSchema)` and `addListKeys(payload, paths)` from `@yl/editor` (#28, edit lists: add, remove and
  reorder keyed array items). `keyedItems` requires a usable, unique `_key` on every item, so the store refuses an
  unkeyed one with `MISSING_KEY_MESSAGE` (also exported). `addListKeys` keys existing content by place, purely, for a
  registry entry's `migrate`. See `docs/chrome.md` → Lists.
- Chrome: keyed lists can be edited in place (#28). Mark a list with `editable(docKey).list(path, attrs)` and its items
  with `.item(path, item, index)` (`data-edit-list`, `data-edit-list-*`, `data-edit-item`); give `mountEditor` a
  `lists` option with each list's `newItem`. The list gets one dashed outline with a tag, single dashed lines between
  items and between an item's fields, and per item a toolbar on its line (Move up, Move down, Duplicate when on,
  Remove), or a chip on touch screens. Add, Remove with a 15-second Undo (also Ctrl/⌘+Z), `min` and `max` with a
  visible reason, announcements, and focus kept on the item. Each change is an `array` write; the chrome then reloads
  the list's markup from the page, so the page must render the draft for editors. New exports: `Editable`,
  `EditableListAttrs` (from `@yl/editor` and `@yl/editor/chrome`) and `ListOptions` (chrome). New `chrome.css`
  tokens `--cms-list-pad`, `--cms-list-line`, `--cms-list-tint`, and new `defaultStrings` keys listed in
  `docs/chrome.md` → Strings. Items must have a `_key` for list actions; a list without keys keeps its outline with no list actions and a
  console note, and so does a keyed item whose fields are addressed by position (render them with the new
  `editable(docKey).itemFields(path, item, index)`); a list rendered twice keeps list chrome on every copy; a nested list's fields are
  cells of the outer row; each removal has its own 15 s Undo, and an Undo after a conflict is dropped. Move,
  Remove and Undo rearrange the page's own markup; Add and Duplicate swap in the list's new markup from the page, and
  other fields keep their state and any open editor meanwhile.
  See `docs/chrome.md` → Lists.
- `@yl/editor/richtext`: a rich text widget built on TipTap. Register `richTextWidget` (or `createRichTextWidget({
  strings })`) for `richtext`. It edits the host element in place with a toolbar above it: bold, italic, link, bulleted
  and numbered lists, H2 and H3 when the field allows them, then Cancel and Done. It has keyboard shortcuts, the ARIA
  toolbar pattern, a link row that refuses unsafe addresses with a visible reason, and Keep formatting or Plain text
  after a formatted paste (Ctrl/⌘+Shift+V pastes plain). Pasted formatting outside the set is dropped. `@yl/editor/chrome`
  never imports it. See `docs/chrome.md` → Rich text.
- Optional peer dependencies for the widget: `@tiptap/core`, `@tiptap/pm` and `@tiptap/starter-kit` (`^3.33.1`). Only
  hosts that import `@yl/editor/richtext` need them.
- `sanitizeRichText(html, { headings })`, `isAllowedHref(href)` and `richText(options)` from `@yl/editor`: the
  server-side sanitiser for the documented rich text shape, and a zod string schema that applies it on every parse.
  Links keep only `https:`, `http:`, `mailto:`, `tel:` or a path on the site.
- `editable()` takes `headings: [2, 3]` for a `richtext` field and writes `data-edit-headings`.
- Chrome: `chrome.css` styles the toolbar (`.cms-toolbar`, `.cms-tooltip`) and the editable (`.cms-richtext`) with the
  existing tokens. New `defaultStrings` keys: `formatting`, `bold`, `italic`, `link`, `bulletList`, `orderedList`,
  `heading`, `subheading`, `linkAddress`, `applyLink`, `removeLink`, `linkRefused`, `pasteOptions`, `pastedFormatted`,
  `pastedPlain`, `keepFormatting`, `plainText`, `pasteAnnounce`, `headingGlyph`, `linkPlaceholder`, `keyControl`,
  `keyShift`, `keyAlt`, `keyEnter` and `keyEscape`.
- Chrome: an example host theme, `examples/themes/editorial.css` ("Editorial": Georgia, paper and ink, a terracotta
  accent, square corners), shown in full in `docs/chrome.md` → Theming with a commented `[data-theme]` block for hosts
  with their own dark toggle (#8, Chrome: example host theme stylesheet). It only sets `--cms-*` tokens, and a test checks
  every text pair the chrome draws against it at 4.5:1 in light and dark. It is an example to copy, not a package
  export. New token `--cms-font-mono` (default `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`). Theming now
  lists `--cms-list-pad`, `--cms-list-line` and `--cms-list-tint`, and every `cms-` class, split into stable and
  internal ones. The demo takes `&theme=editorial` and serves `/themes/`.

### Fixed

- Chrome: a field left open while Discard, Restore, Unpublish or a list action met another editor's change no longer
  saves over that change (#48, a swap after a conflict commits an open widget over the other editor's change). Leaving
  it with a changed value, or a list swap replacing it, holds the value as a field conflict with the usual Keep mine /
  Take theirs choice; Esc or leaving it unchanged shows their value. A held field sends only through Keep mine, never by
  reopening it, Retry or `destroy()`. Save events that land after `destroy()` no longer touch the host's markup.
- Chrome: with `scheduling: true`, a half-typed "Publish at" now says why Publish is disabled (WCAG 3.3.1). Once focus
  leaves the input, a line under it shows the new `scheduleIncomplete` string, the input gets `aria-invalid="true"` and
  the line is announced. A past time's line now sets `aria-invalid` too. Emptying the date's segments by keyboard now
  turns Publish back on; before, it stayed disabled until another edit. See `docs/chrome.md` → Scheduling.
- Chrome: Discard, Restore, a conflict catch-up and Take theirs now repaint a `richtext` field. The new value is
  sanitised to the stored shape (and the field's `data-edit-headings`), parsed in an inert document and imported, with
  no `innerHTML` on the page; when the path is gone the field is emptied. Before, a rich text field kept showing the
  replaced HTML until a reload. A value that isn't a string empties it, as it does plain text. Take theirs closes a widget reopened on the field first,
  so its content doesn't come back over theirs. See `docs/chrome.md` →
  Behaviour.
- Chrome: an input's placeholder has the colour `--cms-muted` at full opacity (#8, Chrome: example host theme
  stylesheet); it used to be the browser's own grey, which no token reached.

## [0.5.0] - 2026-11-11

### Changed

- **Breaking:** `openPopover(anchor, label, onLeave?)` fires `onLeave` on a completed primary click or tap outside the
  popover and `anchor` as well as on focus leaving, and at most once per popover. A host's own dropdown appended to
  `body` counts as outside. A press that opens a context menu (a right-click, or a Mac's Ctrl+click) doesn't fire it,
  and focus such a press dropped goes back to the popover's control. Presses inside the popover are still left to the
  browser. See `docs/chrome.md`.
- Chrome: new `defaultStrings` keys `bulkLeftOut`, `invalidValue` and `invalidValueKept`.
- Chrome: the number and date widgets commit on Enter, on leaving the popover, or when the chrome closes it, no longer
  on `change`. A number committed after one arrow step and a date after one segment in Chromium and Firefox, and
  pressing Cancel after typing committed through the blur's `change`. A date picked from the browser's date picker,
  with no keystroke, still commits at once. Url already worked this way; select and toggle still commit on change.

### Fixed

- Chrome: Publish and Discard could act on a document this session never changed. A document listed only because its
  save was on its way stayed listed when that save failed, so Confirm could discard or publish another editor's draft,
  or delete a never-published document with its revisions. The row now goes once the save settles, the sheet and the
  live region say so, once per document, and Confirm waits for such a document's saves and checks again before
  acting.
- Chrome: a row in the Publish or Discard sheet read "· 0" while its save was queued. The count updates when the row's
  writes settle.
- Chrome: a half-typed date or invalid number read as empty, so leaving the popover or pressing Enter erased the stored
  value. Leaving cancels and keeps it; Enter keeps the popover open and announces why. A deliberately emptied input
  still commits empty.
- Chrome: the reason a half-typed date or invalid number wasn't saved was only announced, so a sighted editor saw
  nothing happen (WCAG 3.3.1, Error Identification). Enter now also shows it on a line under the input, which the input
  references with `aria-describedby` and marks with `aria-invalid="true"` until the value is readable or empty again,
  and Cancel is scrolled back into view if the taller popover pushed it out. Leaving the popover with such a value
  shows that it keeps the saved value in an info toast, or only announces it while an error toast (a failed save, a
  conflict) is showing, so that toast stays. A host widget wrapping a default one with `{ ...ctx, commit }` keeps the
  toast. The live region now announces a repeated message again (a second refused Enter, or any repeated
  `ctx.announce` or `api.status`) by emptying and refilling it.
- Chrome: Enter on an unchanged number, date or url wrote it. It now writes nothing, unless its last save failed.
- Chrome: Take theirs left stale text when the other editor's content lacks the path. The field is emptied.
- Chrome: a field emptied because its value is gone reopened on its stale `data-edit-value`. The chrome ignores the
  attribute value the field had when it was emptied until the next value arrives, and leaves the host's attribute
  alone. One the host writes later counts. A field the chrome doesn't empty (one with child elements, or a toggle)
  still uses its attribute.
- Chrome: after a press inside one of the chrome's popovers off its controls, focus fell to the body and Esc and Enter
  stopped working. Focus stays on the control.
- Chrome: a right-click, a Mac's Ctrl+click, a press on the page's scrollbar or a touch that became a scroll committed and
  closed the open popover. Those no longer do; on touch, the completed tap commits, and a Ctrl+click on Windows or Linux
  is a click and commits. Focus such a press dropped goes back to the control; focus it gave to something, such as a
  host input right-clicked for its Paste, stays there. Focus moved later by a script still counts as leaving.
- Chrome: a text edit turned every no-break space into a plain one, losing deliberate ones ("10 km"), including one the
  page renders as a plain space. Only the changed part of the text is normalised, so Firefox's typed spaces are still
  stored plain.
- Chrome: a day picked from the date picker right after the key that opened it (Space, Alt+ArrowDown, F4) didn't commit
  at once, as any key held a date's `change` back. Only keys that type or step a segment do now, and a number or url
  doesn't track keys.
- Chrome: Publish and Discard opened with a text edit or popover still open, or while a document's first save was on
  its way, listed nothing. The open edit is committed before the list is built, and a document with a save queued or
  in flight is listed.
- Chrome: clicking elsewhere on the page never committed an open popover when the click moved focus nowhere (plain
  content, and any button in Safari). A press outside the popover and its field now commits it, as does focus leaving
  to nowhere once it settles; a press inside the popover off its controls keeps it open.
- Chrome: Firefox stored a no-break space typed in a text field. Text widgets store plain spaces.
- Chrome: a pasted trailing space was lost when typing after it in Firefox and Safari. Paste uses the browser's
  `insertText`, with the old range insertion as a fallback.
- Chrome: the "Couldn't load the documents" toast stayed after Retry succeeded. A successful load hides it, unless
  another toast replaced it.
- Chrome: date and date-time inputs had no focus ring in Chromium and Safari (WCAG 2.4.7). They now show the accent ring
  the other controls use, on a mouse click as well as by keyboard.
- Chrome: a `select` was 23px tall in Safari, under the documented 44px and WCAG 2.5.8's 24px. It now takes its height
  from `--cms-control-h`, so a host with a much larger font should raise that token. Other browsers don't change.
- Chrome: Discard, Restore and the conflict catch-up left the old text in a field whose path the new content lacks. The
  field is emptied, and its `cms:change` carries `value: undefined`.

### Internal

- Real-browser test harness (#19). `npm run test:e2e` builds the package and runs Playwright specs in `e2e/` against a
  demo site in `examples/demo/` on Chromium, Firefox and WebKit. The demo serves the built chrome from `dist/` under a
  strict CSP, on the real SQLite store, content handlers and document access, with one in-memory database per test.
  Every spec fails on a console error, page error or CSP violation. CI runs it in a new `e2e` job. Neither directory
  ships in the package, and a unit test checks that.

## [0.4.1] - 2026-11-05

### Fixed

- `publishDue` is no longer all-or-nothing. Each due document is promoted in its own transaction after re-checking it is still due; one that fails stays scheduled and is retried on the next run, and the others publish. Failures go to a new optional `onFailure(key, error)` on its context, or to `console.warn`. A database failure stops the run, reported the same way, keeping what already published.
- A document whose published payload or draft fails its schema stays repairable over HTTP. Access checks no longer read the payload, so `GET revisions`, `POST restore-revision`, `discard`, `unpublish`, `retire`, `restore` and `rename` work on it, and a denied caller gets `403` rather than `422`. `POST field` and `POST array` still answer `422` with issues when the result is invalid and succeed when it is valid. `POST publish` of an invalid draft is still `422`.
- `GET documents` summarises a document with an invalid draft instead of failing the whole request with `422`. `GET document` still answers `422` for an invalid draft.
- Store: `unpublish`, `discardDraft`, `retire`, `restore` and `rename` no longer throw, or roll back, when the document fails its schema. They validate nothing and return it as stored.
- A `conflict` on a document failing its schema now carries `current`, as stored.
- `POST discard` honoured no `expectedVersion`; it now accepts it and answers `409 conflict` when stale (`DiscardRequestSchema`).
- Client: `publish(key, { at?, expectedVersion? })`, `unpublish(key, { expectedVersion? })`, `restoreRevision(key, revisionId, { expectedVersion? })` and `discard(key, { expectedVersion? })` can send `expectedVersion`.
- **Breaking:** `DocumentResponse` is `{ document }` again, as it was before 0.4.0. `GET document` and `client.documentForPublish` use the new `DocumentForPublishResponse`, `{ document, publishedPayload }`.
- Chrome: a field save queued behind Publish, Discard, Unpublish or Restore no longer conflicts with the editor's own write. The lifecycle result is applied before the document's write chain releases, including when Discard deletes the document.
- Chrome: Publish can no longer overwrite a change the editor hasn't seen. It sends the version whose diff the sheet showed, moved forward only by the editor's own accepted writes from that version. On a conflict nothing is published, the sheet says so and reloads that document's diff, and there is no overwrite. **Publish now** follows the same rule and opens the sheet on a conflict.
- Chrome: Unpublish, Restore and Discard send the session's known version. On a conflict a toast says the document changed and the session and page catch up; nothing else happens.
- Chrome: a document failing in a bulk Publish or Discard no longer stops or misreports the others. Those that failed stay in the sheet with the reason, and a toast counts both.
- Chrome: reopening a field whose save failed and leaving it resends the value, for text, popover and host widgets. A truly untouched field still writes nothing. Discard and Restore drop failed values.
- Chrome: Unpublish, and a Restore that leaves the draft as it was, keep the document in the Publish sheet, across a reload too, so it can go live again. The bar counts such a document as one change.
- Chrome: any widget starts from the newest value committed for its path, so a popover reopened while a save is queued or in flight shows that value, and changing it back is saved rather than dropped.
- Chrome: a popover waiting on its fetch is cancelled by opening a sheet, panel or the revisions drawer, or by starting a lifecycle action, and doesn't open on a document deleted during the wait.
- Chrome: a document with an invalid draft stays repairable. The page, bar and revisions drawer load, Restore and Discard work and repaint, the publish sheet says it couldn't load that document only, and publishing it reports the validation error.
- Chrome: opening a sheet or panel commits a widget still open first, and the default text widget now commits when the chrome closes it (it has `handle.commit`), as popovers already did.
- `restoreRevision`, `writeField` and `arrayOp` no longer fail on a valid draft when the published payload is malformed or `migrate` throws on it. The published column stays as stored.
- `GET document` no longer fails when the published payload is malformed or `migrate` throws. `publishedPayload` is `null` only when nothing is published; an unparseable column comes back as its stored text (a string).
- `publishDue` stops only on database-wide SQLite errors such as `SQLITE_BUSY` or `SQLITE_IOERR*`. Per-document errors such as `SQLITE_CONSTRAINT*` report that document and continue. When a run stops, `onFailure` also runs for every remaining due document, so `failed` in `publish-due` is complete.
- Chrome: Cancel, Close or Esc during a bulk Publish or Discard stops documents not yet started. The one in flight finishes on its reviewed version, and a toast says how many finished.
- Chrome: a bulk run can no longer be submitted twice through the "Publish at" input, which is disabled during the run.
- Chrome: `api.refresh()` no longer moves a document's version backwards and causes a self-conflict.
- Chrome: the Publish sheet never shows or adopts a stale or mismatched diff. An unreadable published version, or a read that keeps being overtaken, shows "Couldn't load the changes", never the first-publish wording.

### Changed

- Chrome: the Discard sheet warns on each document with nothing published that discarding deletes it and its revision history. New `defaultStrings` keys: `bulkStopped`, `changesKeptMoving`, `changesUnreadable`, `discardDeletes`.
- **Breaking:** the Publish sheet's "Publish at" input is off by default. Pass `mountEditor({ scheduling: true })` to show it, and only if the host runs `publish-due` on a schedule and reads `failed` from the response, because otherwise a scheduled draft silently never publishes. An existing `scheduledAt` still shows in the bar with Publish now, and `api.publish(key, { at })` still schedules.
- With `scheduling` on, past times are refused: the input has a `min`, the time is checked again at Confirm, and the button is disabled with a line saying why.
- `WidgetContext` gains `unsaved`, true while `value` failed to save. A host widget that cancels when left untouched should commit instead while it is true. `value` is now the newest committed value rather than always the stored one.
- Chrome strings: new `actionConflict`, `publishConflict`, `reviewChanges`, `bulkDone`, `bulkPartial` and `scheduleInPast`. `firstPublish` and `discardedNeverPublished` are reworded, because a document with nothing live may have been unpublished rather than never published.
- **Breaking:** `POST publish-due` responds `{ documents, failed }`, where `failed` is `{ key, code, message }[]`, and `client.publishDue(now?)` returns that object rather than `WireDocument[]`. This changes a method added in 0.4.0.

### Added

- `ReadOptions.unvalidated` on `get` and `list`: the requested view as stored, with no schema validation, no `onReadIssue`, and no failure from `migrate`. Custom stores should implement it: the contract suite covers it, and without it a document failing its schema still answers `422` on every HTTP route.

## [0.4.0] - 2026-11-05

### Added

- HTTP: `GET document?key=` returns `{ document, publishedPayload }`, gated by `canEdit`: one document (draft view, retired included) and the payload published now, or `null` when it has none. A published payload that fails the current schema does not fail the route. Client `document(key)` and `documentForPublish(key)`.
- HTTP: `POST unpublish` (`canPublish`) and `POST restore-revision` (`canEdit`, draft only); client `unpublish(key)` and `restoreRevision(key, revisionId)`. `onChange` gains the `unpublish` and `restore_revision` actions.
- HTTP: `POST publish` accepts an optional ISO `at` to schedule the draft; client `publish(key, { at })`.
- HTTP: `POST publish-due` publishes every scheduled draft that is due and fires one `publish` change per document. It is off unless the host passes `publishDue: { authorize(locals) }`; client `publishDue(now?)`.
- HTTP: `publish`, `unpublish` and `restore-revision` accept an optional `expectedVersion` and answer `409 conflict` when it is stale.
- Stable-key path segments `name[_key=<id>]` (e.g. `sections[_key=a].items[_key=b].title`). `getAt`, `setAt` and `applyArrayOp` find the array item by `_key`, so a save still hits the right item after a concurrent reorder (#4).
- `formatPath(segments)`, the inverse of `parsePath`.
- `itemPath(base, item, index)` builds the keyed path when the item has a `_key` and falls back to the index path otherwise.
- docs/paths.md covers the grammar and the `_key` convention. Index paths are unchanged; `diffPayloads` still emits index paths.
- Chrome: a Restore action with a confirm step on each revision (with `access.edit`) copies it into the draft and repaints the page's fields.
- Chrome: the publish sheet fetches each document afresh on every opening and lists its changes against the published payload with `diffPayloads`, or says it is a first publish.
- Chrome: an optional "Publish at" input schedules the publish; the bar shows "scheduled for <time>" with Publish now.
- Chrome: an Unpublish action with a confirm step in the revisions drawer (with `access.publish`).
- Chrome: `EditorApi` gains `unpublish(key)`, `restoreRevision(key, revisionId)` and `publish(key, { at })`; `DocumentState` gains `publishedAt` and `scheduledAt`; new `defaultStrings` keys (see docs/chrome.md).

### Changed

- **Breaking for code that calls it:** `SchemaRegistry.entries()` is now optional. The library never calls it; it is kept for back-office listing (#7). Custom registries may drop it.
- The store contract suite checks `entries()` only when the registry implements it.
- A keyed segment that matches no item throws `PathError`, and a path part containing a malformed `[_key=` is now rejected.
- Chrome: non-text widgets start from the stored value, fetched once per document per session with `GET document` and replaced by each write's result and each opening of the publish sheet. Publish, discard and the new lifecycle actions run on the document's write chain.
- Chrome: leaving a popover widget untouched writes nothing, even when the stored value is missing.
- Chrome: for non-text widgets, `data-edit-value` is now used only when the stored value is missing: the path is not in the document, or the fetch failed. In 0.3.0 it applied until a write returned the document, so it could win over the stored value. `text` and `richtext` still open without a fetch and use it until the document's payload is known.
- Chrome: leaving the default text widget with its text unchanged writes nothing, even when the starting value differs from the rendered text. In 0.3.0 that sent a write.
- `ContentClient`, `EditorApi` and `DocumentState` gain required members. This affects only hosts that hand-implement or mock them.
- Chrome: non-text widgets need the `GET document` route, unless the field carries `data-edit-value`, which they fall back to when the fetch fails.

### Removed

- Chrome: a non-text field's value is no longer read from its rendered text.

### Fixed

- `GET documents` no longer fails the whole request with `422` when one document has a stale published payload and no draft, which stopped the chrome loading. That document is summarised from the published view, as `GET document` already did; its access verdicts are still asked. A draft that fails its schema still fails the request.

## [0.3.0] - 2026-11-04

### Added

- Schema evolution: `RegistryEntry` takes `version` (default 1) and `migrate(fromVersion, payload)`. Migration
  `0003_payload_version.sql` adds `documents.payload_version`; apply it before upgrading a SQLite store.
- `createSqliteContentStore` takes an `onReadIssue(key, issues)` option.
- Store verbs: `restoreRevision(key, revisionId)` copies a revision into the draft (never the published payload);
  `unpublish(key)` returns a published document to draft-only; scheduled publish via `publish(key, { at })` and
  `publishDue(now?)`. Custom `ContentStore` implementations must add them.
- `StoredDocument` and `WireDocument` gain `scheduledAt`; revision actions gain `restore_revision` and `unpublish`.
- Migration `0004_lifecycle.sql` adds `documents.scheduled_at` and rebuilds `revisions` to widen its action CHECK;
  apply it before upgrading a SQLite store.

### Changed

- Public reads (`draft: false`) no longer throw when a stored payload fails the current schema: they serve it and call
  `onReadIssue` (default: `console.warn` once per key). Editor reads and writes still throw `ContentValidationError`.
- `discardDraft` clears `scheduled_at`.
- Migrations: run 0003 and 0004 before upgrading a SQLite store.

## [0.2.1] - 2026-11-04

### Fixed

- Bulk Discard lists touched documents by `access.edit`, matching the server's gate, with its own "needs edit access"
  copy.
- Publish and Discard wait for the document's in-flight field writes, so a confirmed publish cannot race (and 409)
  the last edit.
- A popover edit (url, tags, and the other form widgets) is committed instead of dropped when another field is
  opened, the page is refreshed, or the editor is exited or destroyed.
- A toggle opens with its current value rather than always unchecked.
- Discarding a never-published document detaches its fields and says "it had never been published" instead of
  asking for a reload.
- Malformed touched-document data in session storage is ignored instead of breaking every refresh.
- GET documents caps `?keys=` at 100 and reads the misses in parallel.
- `onChange` notification no longer delays the write response.
- The revisions route returns `Revision` rows directly.

## [0.2.0] - 2026-11-04

### Breaking

- `Access.canEdit(locals, doc)` and `Access.canPublish(locals, doc)` take the document (`{ type, key }`) and return an
  `AccessVerdict` instead of a boolean from the request alone.
- `ContentStore` is async: every method returns a `Promise`.
- Store writes take an optional `WriteContext`: `actor` is recorded on the revision, and `expectedVersion` makes the
  write fail with a conflict when the document has moved on.
- Migration `0002_version_and_actor.sql` adds `documents.version` and `revisions.actor`. Apply it before upgrading a
  SQLite store.
- `zod` is a peer dependency (`^4`) instead of a dependency, so the host and the package share one copy.
- Exports point at compiled `dist/` instead of `src/*.ts`.

### Added

- Build output on release tags: `src/` compiles to `dist/` (JavaScript, declarations and source maps), committed on
  the tag only, so the package installs as a git dependency with no install scripts. Node does not strip types inside
  `node_modules`. Pin a tag, never a branch.
- `npm run release -- vX.Y.Z`: verifies, builds and tags a release commit carrying `dist/`.
- `@yl/editor/contract`: the `ContentStore` lifecycle suite and its registry, for running against a host's own store.
  `vitest` is an optional peer, needed only here.
- `@yl/editor/access`: permission atoms, a catalogue, a role engine and `documentAccess()`, which adapts atoms to the
  `Access` seam.
- `@yl/editor/http`: `createContentHandlers()`, framework-neutral `Request` to `Response` handlers for the edit
  endpoints, and a matching client.
- `@yl/editor/chrome` and `@yl/editor/chrome/chrome.css`: the in-page editing island, `mountEditor()`.
- `editable()` takes a third argument of extra attributes for a field.
- ESLint, Prettier and a CI workflow running `verify` and `build`.
- Requires Node 24 or later.

## [0.1.0]

### Added

- First release: `ContentStore` seam, `SchemaRegistry`, path operations, `editable()` addressing, `Access` seam and the
  SQLite store.

[Unreleased]: https://github.com/Forne14/yl-editor/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/Forne14/yl-editor/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/Forne14/yl-editor/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/Forne14/yl-editor/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/Forne14/yl-editor/compare/v0.6.0...v1.0.0
[0.6.0]: https://github.com/Forne14/yl-editor/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/Forne14/yl-editor/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/Forne14/yl-editor/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/Forne14/yl-editor/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Forne14/yl-editor/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/Forne14/yl-editor/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Forne14/yl-editor/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Forne14/yl-editor/releases/tag/v0.1.0
