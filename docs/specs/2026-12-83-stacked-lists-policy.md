# #83 stacked lists: build policy (draft, before plan review)

Ticket: #83 (Chrome: keyed lists on stacked, clipped or full-bleed hosts). Approved board:
`docs/specs/artefacts/2026-12-stacked-lists.html`, option **A1** with B's placement, picks recorded on the issue
(2026-12-15). This file turns the board's host contract (its §5) into build rules and lists what the board leaves open.
Code reviews take every **ruled** line as settled. A finding that contradicts one goes to Yassine; nobody patches around
it.

Gate question: does anything finish later, or get shared? **Yes, a little.** Later: Add, Duplicate, Remove, Move and a
drop are writes that land after the editor's action (today's list code), and the current item must follow them. Shared:
the strip is placed from the bar's box, the viewport and the clipping ancestor, all read by every stacked list; one
observer and one scroll listener per list. No timer, no retry, no upload.

## Ruled (the board and the picks)

- **R1 Declaration.** `edit.list(path, { layout: "stack" })` writes `data-edit-list-layout="stack"`. Markup decides that
  a list is stacked; the chrome never infers it from layout. A future `"track"` is reserved for transform sliders.
- **R2 One frame, one strip.** One dashed frame on the list's box, clamped inside the clipping ancestor, the viewport's
  safe area and above the bar. One strip docked at the bottom centre, above the bar: a chip per item (number and name),
  Add, and the current item's tools (earlier, later, duplicate, remove). No per-item tools, bands or separators in
  stack mode.
- **R3 Current item.** The chrome hides the inactive items while editing (a zero-specificity rule:
  `visibility: hidden` on items that aren't current). A host event comes later, only if a host needs it.
- **R4 Names, not pictures** in 2.1.0. Chip name from `itemLabel`, else `{noun} {position}` (`itemFallback`).
- **R5 Phone.** One row of chips that scrolls, Add at the end, tools from the current chip's `···`. A fade cue at each
  scrolled edge (the build fix: it opened on item 3 with no sign of items 1 and 2).
- **R6 Autoplay.** The host pauses its slideshow while editing, by documented contract. No new attribute.
- **R7 Halo.** A hairline halo beside the dashed frame on stacked lists only, behind `--cms-list-halo`.
- **R8 Group around the list.** A group that wraps a stack list is refused with a `console.warn`, once.
- **R9 Tools never cover the item's own fields** (the build fix: on the phone the open tools and the "3 of 5" tag sat on
  the caption). How is Q3 below.
- **R10 Model.** First brief on Sonnet (plan R9), review-fix rounds on Opus.

## Proposed rules (recommendations; each becomes ruled when Yassine accepts the batch)

### What the chrome dresses (contract line 1)

- **P1** A stacked list is a **keyed** list with `data-edit-list-layout="stack"`. On a value list (`keyBy: "value"`) the
  layout is ignored with the existing once-per-list "ignored attribute" warning, and it is dressed as a value list. An
  unknown layout value is ignored with a warning, dressed as a plain list.
- **P2** A stacked list whose items can't be tied to keys (`actions: false`) still gets the frame and the strip, so every
  item can be shown and edited; its chips have no tools, no drag and no Add.
- **P3** `order: "data"`: no Earlier, Later or chip drag; Duplicate, Remove and Add as today.
- **P4** The board's "items don't overlap → drawn as a plain list" warning is **dropped**: it lets layout decide what is
  dressed, which `CLAUDE.md` forbids. A declared stack is always dressed as a stack. (Q5.)
- **P5** Which item is current is the chrome's state, keyed by `docKey:path` and the item's `_key`, never by position.

### What it adds to host markup (line 2)

- **P6** On the list: `cms-list cms-list--stack`; children: the frame and one strip (`.cms-root.cms-list__index`),
  appended last, `li` in a `ul`/`ol`, else `div` (as the frame today). On items: `cms-item`; on the current one,
  `cms-item--current` and `aria-current="true"`. Done and `destroy()` remove all of it through
  `addHostClass`/`removeHostClass`, including a `class` attribute the host never had.
- **P7** `aria-current` is not written over a host's own `aria-current` on an item: if the item already has one, the
  chrome leaves it and marks current by class only.

### Host CSS and script it can't support (line 3)

- **P8** The host contract for a slideshow, documented in `docs/chrome.md`: in edit mode the host (a) stops autoplay,
  (b) renders **every** item paintable and not `inert` (no `display: none`, `opacity: 0`, `inert` or `aria-hidden` on
  inactive items), and (c) lets the chrome choose which one shows. This is the only way R3 works on the portfolio hero,
  which hides inactive slides with `opacity: 0` and `inert` from its own script. (Q1.)
- **P9** A host that keeps hiding inactive items in edit mode gets one warning per list per mount when the current item
  renders with no box or `opacity: 0` or is `inert`, measured after the chrome's classes are on. The editor still has
  the strip; the shown item may be blank. (Q1.)
- **P10** The host's stacking rule must select items (`[data-edit-item]` or its own class), not `> *`: the frame and
  strip are list children too. Documented, not guarded.
- **P11** `overflow-clip-margin` is treated as clipping anyway (WebKit ignores it); `pointer-events: none` on items
  leaves fields uneditable, as today; a transform-slid track (not stacked in one box) still gets frame and strip, and
  showing the current item is then the host's (known limit).

### Placement (geometry)

- **P12** The place to draw is the list's padding box ∩ the nearest clipping ancestor's padding box (computed overflow
  other than `visible`, `contain: paint|strict|content`, `clip-path` other than `none`, `content-visibility: auto`,
  counted only if the list's containing block is inside it) ∩ the viewport less `max(gap, env(safe-area-inset-*))` on
  edges it touches ∩ above the bar's box. All from rendered boxes, scale divided out (`rect.width / offsetWidth`).
- **P13** Inset `max(--cms-list-pad, 0.3 × the clip's border-radius)` on a rounded clip.
- **P14** The strip follows the viewport: re-measured on scroll (one passive listener per list), resize, rotation, the
  bar's size and the list's and clip's boxes (one `ResizeObserver` per list), coalesced into one paint per frame. When
  the visible part of the list is shorter than the strip (the list is mostly scrolled away or under 240px), the strip
  sits at the list's bottom edge inside the clip and scrolls away with it. (Q4.)
- **P15** The frame's tag (`{label} · {count} of {max}`) sits inside the frame, at its top inline end, not on the bottom
  edge as for other lists, so it never meets the strip. (Q3, with the tools.)

### Interactions (line 4)

- **P16** Fields: only the current item's fields are reachable (others are `visibility: hidden`, so out of Tab order and
  hit-testing). Fields outside the list are untouched.
- **P17** Go to field (#84 readiness) on a field in an inactive item makes that item current first, then focuses the
  field. Same for any programmatic focus the chrome makes into a list item (restore after a widget closes, an error
  focus). A `focusin` the host causes inside an inactive item makes it current too.
- **P18** Switching the current item while a field widget (media, rich text, tags) of the old item is open closes that
  widget the way an outside click does today (its usual commit or cancel), then switches.
- **P19** A keyed list inside a slide is dressed as today (it may be clipped: known limit). A stack inside a stack: the
  outer wins, the inner is dressed as a plain list, one warning. Two stacks in one clipping box overlap their strips:
  known limit. A group inside a slide works; a group wrapping the list: R8.

### Lifecycle (line 5)

- **P20** Edit: current is the item holding the focused field if any, else the **first** item. (Q2.)
- **P21** Add: the new item becomes current when its write lands, if the editor hasn't switched since pressing Add;
  otherwise current stays. Duplicate: the copy becomes current on the same rule. Remove of the current item: the next
  item becomes current, else the previous, else none (frame and Add only). Move and drop: current stays on its key.
  Undo of a remove: the restored item becomes current.
- **P22** A refused or failed write puts the order back with today's toast; current stays on its key if the key still
  exists, else the nearest index.
- **P23** Discard, Restore, catch-up, Take theirs, list swap, refresh: current stays on its key if it exists, else the
  nearest index (clamped), else none. A never-published list emptied by Discard shows the frame and Add only.
- **P24** Done and `destroy()`: strip, frame, classes and `aria-current` removed; observers and listeners released; the
  host's own state comes back untouched (the chrome never changed it). A save that lands after `destroy()` writes
  content only and shows no toast (existing rule).
- **P25** Locked field or a document the store doesn't return: as today for plain lists.

### Keyboard, touch, focus (WCAG 2.2 AA)

- **P26** The strip is one toolbar: Tab enters it once (roving tabindex on the chips), ← → move between chips (mirrored
  in RTL), Home/End to the ends, Enter or Space shows the chip's item, the tools follow in the same Tab stop sequence.
  Showing an item keeps focus on its chip; Tab from the strip goes to the current item's first field? (Q6.)
- **P27** Chips are 44 px tall on touch; drag a chip to reorder (pointer, maps to `drop(item, place, putBack)`); every
  move also works without a drag (Earlier, Later).
- **P28** Each switch announces `{item}, {position} of {count}` through the chrome's live region.

### Warnings (line 6)

- **P29** At most one `console.warn` per list per mount: a stack inside a stack; a value list or unknown value declaring
  a layout (P1); a host that hides the current item (P9); a group wrapping a stack (R8); items addressed by position
  (existing).

### Strings

- **P30** New `defaultStrings` keys, copy lifted from the board: the strip's accessible name, Earlier and Later (visible
  words on the phone tools), the chip's `···` button, the switch announcement. Existing keys reused: `listAdd`,
  `listFull`, `itemFallback`, `itemDuplicate`, `itemRemove`. Final list in the brief.

### Known limits (line 7; reviews must not re-raise)

- iOS notch and home indicator are unproven on a device; the demo doesn't set `viewport-fit=cover`.
- A list under about 240 px can't hold the strip.
- Marks over photos have no guaranteed contrast; the halo token covers most.
- Nested lists inside a slide keep today's chrome and can be clipped.
- Two stacks in one clipping box collide.
- Thumbnails come in a later minor.
- Chrome tests run in happy-dom; geometry, focus, keyboard and touch are proven only by `e2e/lists-stack.spec.ts`.

## Plan review round 1 (2026-12-16): rules folded in

A reviewer attacked this policy against the code; 11 items, 0 false positives on the lead's spot checks. These
supersede the lines they name.

- **F1 (P6, P7)** `aria-current` goes on the chip, never on host markup. Host items get `cms-item` and
  `cms-item--current` only.
- **F2 (P6)** In a stack, `cms-item` keeps its stacking context and the group crossing exemption (`groups.ts`), but
  `.cms-item .cms-field { outline: none }` does not apply: the current item's fields keep their own outline (board §3).
  The brief lists which `.cms-item` rules a stack opts out of.
- **F3 (focus across a re-dress)** Every write detaches and re-dresses the list (`mount.ts` swap). After Earlier,
  Later, Remove, Undo and Add, focus returns to the same tool in the strip (the opposite one at an end), else the current
  chip; the strip's scroll offset is kept and the current chip scrolled into view. `focusTools` gains the strip as a
  target.
- **F4 (P21, P17)** Automatic switches never take the item from under the editor: Add, Duplicate and Undo make the new
  item current only when focus is free and there has been no switch or Edit since the action (`editEpoch`). Remove of
  the current item always switches. `openFirstField` after Add is skipped when the new item isn't current. A
  write-caused switch makes no P28 announcement (the action's own announcement already says where the item is).
- **F5 (P5, P2)** Current is keyed by `_key`, or by item path in an unkeyed list; with duplicate keys the first match
  wins. Each dressed copy of a list has its own current item.
- **F6 (P19, P29)** Corrected against the code: a group inside an item is already dropped at scan with a warning; a
  list inside a dressed list's item is undressed. So "a stack inside a stack" and "a list inside a slide" are both
  undressed, with today's warnings. A stack nested in a plain list's item is undressed too and never gets the hide rule.
  R8's warning is today's group-around-a-list warning, not a second one. Warnings are once per kind per list per mount.
- **F7 (P12, P14)** Intersect every clipping ancestor, not only the nearest; one clip predicate shared with
  `groups.ts`. The scroll listener is one capture listener on `document`. A zero box draws nothing and is measured
  again on the next paint; no division by zero.
- **F8 (gate tables)** The bar's box is read by mount, once, and handed to every stack list through one subscription
  (mount owns it; lists only read). The brief carries the state × event table for late writes (F4 is its rule).
- **F9** Chip names are read again whenever the label field renders, not only at attach; a chip's width is capped and
  its name ellipsised.
- **F10 (P17)** The host-`focusin` clause is dropped: a hidden item can't take focus.
- **F11 (P9)** The check for a host that hides the current item reads computed `visibility`, `opacity`,
  `pointer-events`, and `inert`/`aria-hidden` on the item and its ancestors, at each switch, once per kind.

## Open questions for Yassine

- **Q1** The host's part in showing the current item (P8, P9). The portfolio hero hides inactive slides with
  `opacity: 0` and `inert` from its script, so R3 alone shows a blank, unreachable slide there.
- **Q2** Which item is current on Edit (P20): the first, or the one the host was showing?
- **Q3** Where the phone tools and the frame's tag go so they never cover the item's fields (R9, P15), and what the strip
  does when it covers a field at rest. Needs a rendered addendum to the board.
- **Q4** The strip following the viewport while the hero is scrolled (P14).
- **Q5** Dropping the "items don't overlap" warning (P4).
- **Q6** Where Tab goes after the strip.
