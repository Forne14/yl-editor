# #83 stacked lists: build policy (ruled 2026-12-16)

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

## Rulings on the open questions (Yassine, 2026-12-16)

Addendum: `docs/specs/artefacts/2026-12-stacked-lists-addendum.html` (https://claude.ai/artifact/NHmWxQiyWZoQcuBKZsictC).
These supersede P8, P9, P14, P15, P20, P23, P26, P27 and P4 where they differ.

- **Q1 Static editor markup.** The documented host contract: when the server renders for an editor, the host renders
  every item paintable and not `inert`/`aria-hidden` (no `display: none`, `opacity: 0`, `visibility: hidden` or
  `pointer-events: none` on inactive items), puts the first item on top with its own CSS, and runs no autoplay and no
  slide navigation of its own. The chrome hides the inactive items while editing. This survives a list swap, because
  the swapped-in server HTML is the same editor markup. P9/F11's warning stays for a host that breaks it.
- **Q2 Current on Edit:** the item holding a focused field, else the first.
- **Q3 Phone tools: T1.** The tools replace the chip row inside the strip; a × (accessible name "Close actions",
  approved copy) returns to the chips. The strip keeps its height; nothing moves.
- **Q4 Strip over a low field: D3.** When the strip at the bottom would cover a field of any item, the strip docks at
  the top of the frame instead. Decided once per list per paint from the fields' rendered boxes, not per item, so it
  never jumps between items. (Placement only: it never changes what is dressed.)
- **Q5 Touch:** no chip drag on touch (`pointerType` touch); reorder by Earlier/Later. Mouse and pen drag a chip, with a
  movement threshold so a click still shows the item; the drag moves chips only and calls `drop` on release.
- **Q6 Scroll:** the strip is pinned to the viewport's bottom (or top under D3) inside the visible part of the list
  (P14); when that part is shorter than the strip, it sits at the list's edge and scrolls away with it.
- **Q7 Fade cue:** subtle, 20 px, with the current chip scrolled in so the previous one peeks out (about 46 px).
- **Q8 Tag:** inside the frame at its top inline end. A field in that corner sits under it: known limit.
- **Q9 Discard of a never-published document:** undressed, as Done (today's code). P23's "frame and Add" is dropped.
- **Q10 Undo:** an Undo button sits in the strip after Add while a removal can be undone. A stack variant of
  `itemRemoved` says where it is: "{item} removed. {count} left. Undo: press {shortcut}, or find the Undo button in the
  strip." (new key `itemRemovedStack`).
- **Q11 Tab:** the strip is one Tab stop (chips, Add, Undo and tools in one toolbar, roving tabindex, arrows move
  inside, Home/End to the ends); Enter or Space on a chip shows its item; Enter on the current chip focuses its first
  field.
- **Q12** The "items don't overlap" warning is dropped (P4). **Q13** A value list or an unknown layout value ignores the
  layout with the existing once-per-list warning (P1).

## Strip state policy (after code review round 1, 2026-12-16)

Round 1 found six bugs, all in the strip shell (`list-stack.ts`), all one class: several writers of the strip's state
drift apart (tab stop, `aria-expanded`, tools open, empty, click suppression, focus after a write). Re-plan rule: the
strip's state gets one policy, and the shell is reworked against it.

- **S1 One writer.** The strip's view state is `{ compact, toolsOpen, currentId, canAct }`. One `render()` derives and
  writes every strip attribute from it: `data-compact`, `data-tools-open`, `data-empty`, `aria-expanded` on `···`, each
  tool's `aria-disabled` and label, `hidden` on parts not offered, and the roving `tabindex`. Nothing else writes them.
  `render()` runs after every input that changes the state: attach, a switch, tools open or closed, and a paint that
  flips `compact`.
- **S2 Reachable is derived.** Chips: unless compact with the tools open. Add and Undo: when offered, and not compact with the tools open (T1 replaces that row). `···`: only when
  compact, the tools are closed, there is a current item and `canAct`. Tools: only when there is a current item, `canAct`,
  and (not compact, or the tools are open). Close: only when compact and the tools are open.
- **S3 Exactly one Tab stop.** After each `render()`, if the roving button isn't reachable, the stop moves to the current
  chip when reachable, else the first reachable button. There is always exactly one `tabindex="0"` in the strip.
- **S4 Tools need something to act on.** A list without `canAct` has no `···` and no tools. The core refuses `openTools`
  without a current item or without `canAct`, so the core and the shell never disagree.
- **S5 Empty.** With no current item, the tools group is hidden and unreachable, and `toolsOpen` is false.
- **S6 Click after a drag.** Only a pointer click that follows a drag's pointerup on that chip is swallowed. A keyboard
  activation (`click` with `detail === 0`) is never swallowed, and any keydown clears the flag. No timer.
- **S7 Focus after a write that doesn't take the current item.** Focus stays where the editor put it. Only when focus
  was lost to `body` (the pressed button was replaced by the re-dress) does it go to the same control in the strip
  (F3).

## Rulings after review round 3 (Yassine, 2026-12-19)

Rounds 1–3 found 6, 4 and 6 bugs (0 false positives). Half of them were one kind: the strip losing state when a
rebuild (a write, or a layout flip between the phone row and the wide row) restores what it held. Decision page:
`docs/specs/artefacts/2026-12-stacked-lists-review-rounds.html`. These supersede F3, F5 and S1 where they differ.

- **D1 What survives a rebuild: the item, not the view.** Kept: the current item, and the phone tools stay open across a
  write started from the tools (pressing Earlier three times works). Reset: a layout flip (compact to wide or back)
  closes the phone tools. After any rebuild the chips scroll to show the current chip, with the one before it peeking
  (Q7). No scroll offset is saved. Focus is as S7.
- **D2 Copies share one current item.** State is keyed by the list's document and path only (`docKey:path`). Choosing an
  item in one copy shows it in every copy; an Add, Duplicate or Undo epoch is per list, not per copy.
- **D3 A frame too narrow for the phone tools:** the tools row scrolls, with the same fade cue at the scrolled edge as
  the chips (Q7).

## Rulings after review round 5 (Yassine, 2026-12-19)

Rounds 2–5 each found another CSS case where the chrome mis-computed which ancestors clip the list. Decision page §4:
`docs/specs/artefacts/2026-12-stacked-lists-review-rounds.html`.

- **D4 Draw inside the list's own box.** Supersedes R2's and P12/P13/F7's "clamped inside every clipping ancestor".
  The frame sits inside the list's padding box, inset by `--cms-list-pad` and the list's own border radius (P13's
  0.3 × radius rule, the list's radius only). The strip is placed in the part of that box on screen: the viewport less
  the safe area, above the bar (P14, D3 docking and pinning unchanged). There is no ancestor walk: no clipping-ancestor
  detection, no containing-block rules, no other element's radius or scale. Host contract: the list's box is the
  visible slideshow, i.e. the list fills the box that clips it. Known limit: a list larger than what clips it gets a
  cut frame and strip.
- **D5 A pen is like touch.** Amends Q5: only a mouse drags a chip. A pen or a finger reorders with Earlier and Later.
  No pen-specific switch.

## Ruling after review round 6 (Yassine, 2026-12-19)

- **D6 Copies render the same items.** Host contract: every copy of a stacked list renders the same items in the same
  order. A copy that renders fewer or different items is a known limit: the shared current item (D2) may move.

Open, before any more fixes: Yassine asked for a hi-fi page explaining the scaled-list bug, and named the real gap. Six
rounds (6, 4, 6, 4, 5, 5) point at a product decision nobody ruled: **where the strip lives.** Today it is a node
inside the host's list: host CSS reaches it (clips, transforms, scale, stacking, scrollbars), and every write's swap
destroys it, so it must carry state across. Decision page: `docs/specs/artefacts/2026-12-stacked-lists-where-the-strip-lives.html`.

## D7: the slide index lives in the editing bar (Yassine, 2026-12-19)

Decision page: `docs/specs/artefacts/2026-12-stacked-lists-where-the-strip-lives.html` (P1 picked, N1–N7 as
recommended). Six rounds traced most findings to the strip living inside the host's list. D7 moves it out.

**Supersedes:** R2's "one strip docked at the bottom centre"; Q4 and D3's docking; Q6 and P14 pinning; P12–P14 and
P15 for the strip; F3's focus-across-a-re-dress for the strip; S1–S7 where they assume the strip is rebuilt; P6's
"children: the frame and one strip" (the list gets the frame and the N3 skip button only). R9 holds by construction.
**Unchanged:** the frame and tag (Q8, D4, P13), the hide rule (R3), the core's current-item rules (P20–P23, F4, F5,
D2, D6, the epoch), T1 on the phone, chips, Add, Undo, tools, Q11's one Tab stop inside the row, D5 mouse-only drag.

- **B1 The row.** A row in the editing bar (owned by mount, never a child of a host list) holds the chips, Add, Undo
  and the current item's tools, exactly as the strip did. Its node lives as long as the bar: a swap never rebuilds it;
  only its chips are refreshed from the swapped-in list, and the pressed button keeps focus.
- **B2 Which list (N1).** The row shows one stacked list: the one holding focus, else the one with the most of its box
  on screen. Its frame gets a solid ring (proposed look on the board); others keep the dashed frame. Focusing or
  clicking in another switches. Copies of one list count as one (D2).
- **B3 When it shows (N2).** While at least 1/4 of a stacked list's box is on screen, or focus is inside it. It leaves
  when under 1/10 is on screen and focus is outside. Two thresholds, so no flicker. No animation under reduced motion.
  The current item is kept per list, so the row comes back on the same item.
- **B4 Keyboard (N3).** After the current item's last field, a visually hidden "Go to slide index" button (proposed
  copy, new string), shown on focus, in a plain role-less `li`/`div` child of the list. Enter moves focus to the
  current chip. Esc, or Shift+Tab from the row's first stop, returns to the field it came from. Enter on the current
  chip focuses its first field (Q11).
- **B5 Frame (N4).** The frame and tag stay in the host list as built (D4).
- **B6 Phone (N5).** The bar grows by the row's height (about 61 px) while the row shows. Accepted.
- **B7 Name (N6).** The row starts with the list's own label as a chip-sized label only when the page has two or more
  stacked lists.
- **B8 Copy (N7).** `itemRemovedStack` becomes "{item} removed. {count} left. Undo: press {shortcut}, or find the Undo
  button in the editing bar."
- **B9 Lifecycle.** Edit: the row appears if a stacked list passes B3; current per Q2. Done and `destroy()`: the row
  goes with the bar; frame, classes, skip button and hide rule come off the host list (P24); observers released. A swap
  (Add, Move, Duplicate, Remove, Undo), Discard, Restore, catch-up, Take theirs, refresh: the row stays, chips refresh,
  current on its key else the nearest (P21–P23); F4 for Add, Duplicate, Undo. A never-published list emptied by
  Discard is undressed and leaves the row (Q9). A width flip re-renders the row and closes the phone tools (D1). A save
  after `destroy()` writes content only (existing rule).

### D7 plan review (14 items, 0 false positives on the lead's spot checks) and rulings (Yassine, 2026-12-19)

Rulings:

- **B10 Frame is the list's box (review 6).** The frame is the list's own box inset by the pad (P13 radius rule); it
  scrolls with the page. No viewport or bar clamp, no scroll listener, no bar subscription, no probe. Supersedes D4's
  "cut to the viewport less the safe area, above the bar" for the frame.
- **B11 Undo keeps the row (review 9).** While a removal from list X can be undone, the row stays on X: B2 doesn't
  switch away and B3 doesn't hide it. It moves on once Undo expires or is used.
- **B12 Typing on a phone (review 10, WCAG 2.4.11).** On the phone layout the row hides while a text field has focus
  and returns when it loses focus.
- **B13 Always name the list (review 14).** The row always starts with the list's own label. Supersedes B7/N6.

Rules the lead adds:

- **B14 Free focus (review 1).** For F4, focus inside the row while it shows list X counts as free for X.
- **B15 Focused button gone (review 2).** When a `render()` makes the focused row button unreachable, focus goes to the
  row's S3 stop, else the bar's first action. One rule replaces `focusStrip` and the stack branches of `focusTools`.
- **B16 Drag across a swap (review 3).** A dress of the dragged list cancels the chip drag and announces `listBusy`. Row
  handlers resolve the live record by id when they fire, never a captured one.
- **B17 Done (review 4).** Done empties the row (chips, roving stop, ring, drag) and disconnects B3's observer; the bar
  is hidden, not removed. The next Edit refills it. `destroy()` removes it.
- **B18 Sheets (review 5).** Mount writes `--cms-bar-h` from its bar ResizeObserver; `.cms-sheet` and any other surface
  that sits above the bar use it. The schedule line's existing gap is listed as pre-existing.
- **B19 B3 measure (review 7).** On screen means against the full viewport (the bar doesn't count). The threshold is a
  fraction of min(list height, viewport height). Copies use the highest ratio.
- **B20 Engagement (review 8; clarified after Brief A).** Focus in the row or in the open widget of a field in X counts
  as X's. B2 is sticky to the last list engaged (a focus or click inside it) while that list passes B3. When it stops
  passing B3 and focus is outside it (and B11 doesn't hold it), the choice falls back to the list with the most of its
  box on screen that passes B3, else none. A focus or click inside another stacked list switches at once.
- **B21 Skip button (review 11).** Absolutely positioned inside the frame's box, never in flow; not rendered when the row
  would have no button; its accessible copy uses `{noun}` (proposed: "Go to {noun} index"). It is a list child: its
  `:last-child` effect is documented.
- **B22 Esc and return (review 12).** Esc closes the phone tools first. The return target is held only when focus
  entered through the skip button; if its item isn't current, focus goes to the current item's first field. No
  Shift+Tab override.
- **B23 Hide and compact (review 13).** Hiding the row closes the tools. Compact comes from `matchMedia` of the bar's
  breakpoint, never from the row's geometry.
- **B24 Deletions (review 14).** The persistent row makes the tools-hold unnecessary: delete `held`, `toolsPress` and
  `toolsWritten` (a dress no longer closes the tools). Delete `placeStrip`, `chooseDock`, `topClear`, `fieldBoxes`,
  `data-dock`, the `--cms-strip-*` variables and positioning CSS, the strip's ResizeObserver, `WIDE_FALLBACK`,
  `chipsSize`/`painted`/`layout()`, and with B10 the frame's `frameArea` viewport/bar parts and its probe. Kept:
  `chipCues`, `scrollDelta`, `stackStep` (minus the hold events), `hostHides`.

- **B25 Skip button follows the chosen list (round 8).** The skip button is rendered only on the list the row has
  chosen (B2, B11, B20), not on every stacked list. It uses the chosen list, not the shown one, so B12's phone hide
  while typing never takes it out of the Tab order.
- **Known limit (round 9).** A stacked list nested in a plain list's item, with a list the editor can't edit between
  them, is still dressed (only the nearest outer list counts). Its current item's fields then lose their own outline
  (F2), because zero-specificity selectors can't tell the nearest item. Cosmetic, rare; accepted. `@scope` was tried
  and removed: it reorders the field cascade for every list.

## Rulings after review round 11 (Yassine, 2026-12-20)

- **D8 Undo is the notice and the shortcut.** Supersedes B11, the row's Undo (B1), B8 and the round 9–10 Undo hold.
  The row has no Undo button. A stacked list's removal is undone as any removal: the notice's Undo button and
  Ctrl/⌘+Z, which must work while focus is in the row (it undoes the list the row shows). `itemRemovedStack` becomes
  "{item} removed. {count} left. Undo: press {shortcut}, or use Undo in the notice." The row no longer stays on a list
  because a removal is undoable.
- **D9 One copy in the editor render.** Supersedes D2 and D6. Host contract: the editor's render has one copy of a
  stacked list (hosts with a desktop and a mobile copy render one in edit mode; they already branch on edit mode for
  Q1). If the chrome finds more than one copy of the same `docKey:path` declared `stack`, it dresses the first in markup
  order (markup decides, never layout) and leaves the others undressed, with one `console.warn` per list per mount.
- **Stop rule.** The PR merges once a review round finds nothing the reviewer rates "common" for a real host; "rare
  data" and "edge" findings become known limits or a follow-up issue, listed in the PR.
- **Known limit (round 11).** Dropping a chip next to a chip whose item repeats a `_key` places it by the first item
  with that key (F5).

## #106 follow-ups from review round 12 (Yassine, 2026-12-20)

- **E1 Undo from the notice lands on the stack.** The `landed` event of an undo goes to the dressed stack
  (`liveStack(listId)`), whichever copy the removal's write resolves.
- **E2 Host CSS that shows a hidden item's descendant: warn and document.** A descendant of an item that isn't current
  with its own computed `visibility: visible` (Tailwind's `visible`) paints over the current item and takes clicks and
  focus. The chrome writes nothing more to host markup (no `inert`, no `content-visibility`). At each switch it checks
  the hidden items for such a descendant and warns once per list per mount (`host-shows`), as `host-hides` does. Host
  contract: in edit mode, don't force `visibility` on a slide's descendants. Known limit: the stray paint stays.
- **E3 Enter on the current chip and the row's way back reach a dressed field.** They take the first dressed, editable field
  (`detach` set, as readiness's `focusTarget`, and not locked) of the current item in page order. With none, Enter leaves focus on the
  chip and the way back reports nothing to go back to (Escape falls through as with no held return).
- **E4 D9's first copy is chosen on settled nested status.** Each copy's nested status is worked out from the markup
  before the first copy is chosen, so a nested copy earlier in markup never refuses the top-level one.

## Rulings after #107 review round 2 (Yassine, 2026-12-20)

Artefact: `docs/specs/artefacts/2026-12-106-review-rounds.html`.

- **E5 D9 ranks copies by markup alone.** Supersedes E4. Among a stacked list's copies on the page, a copy not inside
  any list item (`[data-edit-item]`) always beats a copy inside one; markup order decides within each group. Access
  never changes which copy is the stack. An in-item copy is the stack only when the page has no top-level copy and it
  is dressed at all (its outer list isn't editable, #28); when its outer list becomes editable it is a cell and there
  is no stack. When the chosen copy is dressed, any other copy still dressed as the stack gives its markup back first.
  Known limit: two in-item copies with no top-level copy, whose outer lists' access changes, may re-pick.
- **E6 host-shows reads one event late.** Supersedes the transition wait added in round 1. At each switch and at Done,
  the check reads only the items that were hidden at the previous event and still are. No promises, no timers; nothing
  read after the first warning. Known limit: a switch or Done within a fade's duration can miss the warning, or warn
  about a descendant still fading (console only).
- **Round 2 finding 6 (fix).** When the stack takes an undo's landing, the announcement and focus follow the stack's
  restored item, not the copy the undo resolved.
