# #102 field markers: build policy (ruled 2026-12-31)

Ticket: #102 (Chrome: field markers for publish readiness). The look and lifecycle were ruled on #84 (Store: publish-only
rules), board C of `artefacts/2026-12-publish-readiness.html`. This file adds what that board didn't cover: lists, tight
layouts, panels (#98) and stacked lists (#83). Ruled by Yassine
on 2026-12-31 from `artefacts/2026-12-102-field-markers.html`: Q1 **B** (one message, a small ! on the others), Q2 A,
Q3 A, Q4 A. Code reviews take every line below as settled.

Gate question: does anything finish later, or get shared? **Yes.** Saves, list writes, swaps and refreshes land after Go
to field, and the field's state, description and badge are shared with saves and uploads.

## What it is

After Go to field, every missing field of that document wears `data-cms-state="unready"` (solid warning outline). The
field the editor is on shows the host's message in the existing badge, in place of its label (**Q1**). The message is
also in the field's own description, which `aria-describedby` already names.

## Rules

Plan review 2026-12-31: 17 findings, 0 false positives, folded in (M1 to M17).

1. **Set only by Go to field.** The marks are resolved before the sheet closes and travel in the `goTo` event (M5). For
   each issue: the field at its path, else the nearest above, else every field under it. Only dressed, editable fields
   outside `hidden` and `inert` are chosen; every dressed copy of a chosen path is drawn. Each mark keeps the path of the
   issue it came from (M1). A second Go to field on the document replaces its marks. Go to field focuses the first copy
   in page order outside `hidden` and `inert` (M12, an existing bug). Between a refresh's scan and its dressing it does
   nothing and the sheet stays open (M11).
2. **Marks have their own map** in the core, per document. The sheet opening, closing or dropping a row never touches it,
   and `accessLost` (a row's check ending) never does either (M4, M5).
3. **The state is a rule, not an event.** `showField` decides a field's state. A marked field shows `unready` when its
   state would be `idle` or `saved`. Saving, failed, uploading and ready to save win while they last. Anything dressed
   for a marked path is drawn marked, so nothing re-applies marks after a swap.
4. **One redraw.** Whenever a document's marks change, the core emits one `redraw` effect: the shell calls `showField` on
   that document's dressed fields, then `syncBadge`. On Go to field it runs before the focus effect (M3).
5. **One badge, one function.** `syncBadge` works out the badge's field from the current drag, hover and focus, and every
   listener calls it (M6). Order: a file dragged over a field, the hovered field, the focused field if it is marked. After
   Go to field, hover counts only once the pointer has moved from where it was (M2). Its text is the first of: drop here,
   ready to save, the messages, the label. Unmarked fields keep today's behaviour: their label goes on a scroll and when
   the pointer leaves. A marked field's message moves with its field, stays inside the window while the field's box is in
   view, and hides otherwise. A long message wraps and long words break.
6. **One description.** One function writes a dressed field's description, media included: messages first, then today's
   text. No id is added to `aria-describedby` and no node to the page.
7. **Messages are the host's data** (M14). Blank ones are dropped and equal ones shown once, joined with " · ". With none
   left, the outline stays and the badge shows the label.
8. **A field save or panel write clears what it touches:** every mark whose path equals, contains or sits under a written
   path. An index in the written path is first turned into its item's key from the landed payload, then compared exactly
   (M13). The server isn't asked again.
9. **Lists (Q2).** A landed list write clears the marks whose issue is on that list or above it ("Add at least 3
   people"), and the marks that name its items by position (`team.0.photo`). A mark whose issue is inside a keyed item
   (`team[_key=a].photo`) stays with that item. A removed item's mark isn't shown, and shows again if Undo brings it back.
10. **The document moved on.** All its marks go on Discard, Restore, a document taken from another editor (`took`), a
    landed Publish or Publish at from any route, a check that answers ready (**Q3**), edit access lost, and the document
    gone.
11. **Refresh never waits for marks.** `api.refresh()` looks at every marked document, not only the sheet's rows, and
    clears its marks when `session.foreignVersion(key)` changed, with no exception and no wait.
12. **Done and `destroy()`** clear every mark before the fields are undressed. The host markup comes back exactly. While
    not editing there are no marks, and `goTo` does nothing.

Core events that carry this (M4): `goTo { marks }`, `saved { paths }`, `listWritten { path }`, `published`, `took`,
`discard`, `restore`, `editLost`, `gone`, `refreshed { foreign }`, `answered`, `done`, `destroy`. Today's `save`,
`catchUp` and `refresh` keep asking a listed row again as they do now.

13. **Signs (Q1 B).** Every marked field that shows `unready` and isn't the one whose message shows wears a small round
    "!" at its top right corner: one `aria-hidden`, `pointer-events: none` node per field in the chrome root, never in
    host markup. The words are in the field's description. Rules:
    - The set is worked out in one place, from the marks, the shown state and the badge's field, whenever any of them
      changes. A field shows its message or its sign, never both. Saving, failed and upload states show no sign.
    - Signs follow the page as the upload veils do (`Veils` in `media-drop.ts`): measured from the rendered box in one
      animation frame after a scroll in any container, a resize or a layout change, positioned with custom properties.
      Reuse that tracking, don't write a second one. Its listeners and observers exist only while a marked field does, as the message badge
      follows the same tracking.
    - Hidden while the field has no box, is in a slide that isn't on show, or its corner is outside the window. Kept
      wholly inside the window's sides.
    - Under the bar, sheets, popovers, toasts and the message badge. Never over a showing item toolbar or a phone's item
      chip: a sign that would overlap one is hidden until it doesn't.
    - Text and ground meet AA contrast in both schemes and under a host theme. No transition.

## Every event against a marked document

| Event                                                        | Marks                                       | Field shown                                       |
| ------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------- |
| Edit                                                         | none exist                                  | -                                                 |
| Done, `destroy()`                                            | all cleared                                 | host markup restored                              |
| Widget opens, or closes unchanged                            | stay                                        | message badge where the label shows today         |
| Save sent                                                    | stay                                        | saving                                            |
| Save lands                                                   | the ones it touches go                      | saved                                             |
| Save fails, or is held as a conflict                         | stay                                        | failed                                            |
| Keep mine, Take theirs: the held document is taken           | all go                                      | as today                                          |
| Keep mine, the session is already past it                    | a plain save: the ones it touches go        | as today                                          |
| Take theirs, the session is already past it                  | stay                                        | marked                                            |
| Panel write lands                                            | the ones it touches go                      | as today                                          |
| Panel write lands on another editor's version                | all go (`took`)                             | as today                                          |
| Panel write refused                                          | stay (a conflict with a document is `took`) | unchanged                                         |
| Upload running, failed, ready                                | stay                                        | the upload's state; marked again if it is dropped |
| Upload saved                                                 | the ones it touches go                      | saved                                             |
| Discard, Restore land                                        | all go                                      | as today                                          |
| Discard of a never-published document                        | all go                                      | undressed                                         |
| Discard, Restore refused or cancelled                        | stay (a conflict with a document is `took`) | unchanged                                         |
| Publish, Publish at land (sheet, `api.publish`, Publish now) | all go                                      | idle                                              |
| Publish refused                                              | stay; the sheet row shows the new issues    | unchanged                                         |
| Unpublish                                                    | stay                                        | unchanged                                         |
| Sheet opened, closed, a row leaves                           | stay                                        | unchanged                                         |
| Check answers ready                                          | all go                                      | idle                                              |
| Check answers not ready, or fails                            | stay until the next Go to field             | unchanged                                         |
| Item added, moved, removed, duplicated                       | rule 9                                      | follows its item                                  |
| Undo of a removal                                            | kept marks show again                       | marked                                            |
| List swapped or re-sorted from the page                      | stay                                        | drawn when dressed                                |
| Stacked list shows another slide                             | stay                                        | seen with its slide                               |
| `refresh()`, nothing foreign                                 | stay                                        | undressed, then drawn                             |
| `refresh()`, another editor's version                        | all go                                      | idle                                              |
| `refresh()` fails to load                                    | stay                                        | drawn again (M7)                                  |
| Edit access lost by a refresh                                | all go                                      | locked                                            |
| Edit access lost by a 403 or a conflict without `current`    | all go                                      | idle until the next refresh, as today (M10)       |
| Publish access lost only                                     | stay                                        | unchanged                                         |

## Who owns what

| Shared thing                       | Written by                                   | Let go            |
| ---------------------------------- | -------------------------------------------- | ----------------- |
| Marks, per document                | `readiness-core.ts` only                     | the events above  |
| `data-cms-state`, description text | `attach` (its first value), then `showField` | `detach`          |
| Floating badge                     | `syncBadge` only                             | Done, `destroy()` |

No new timer, request, string or export. Signs are the only new nodes, one per marked field element. The badge's scroll listener hears nested scrollers too, and one
resize listener re-places it, and one `mousemove` listener tells whether the
pointer moved since Go to field, all for the mount's lifetime. While marks stand, one MutationObserver on the scanned root
says when an item's toolbar shows or an item moves.

## Tests

- Core: one named row per cell above that changes marks, and the property test: marks only while editing; after a
  field save or panel write at p, no mark overlaps p; after a clearing event, none on that document.
- Happy-dom: state precedence, the description, the badge's precedence, markup restored, a refresh with a held write
  dresses without waiting for marks.
- e2e, three engines: Go to field marks both cover fields and shows the message after the scroll, with the
  pointer resting on another field; Tab moves the message;
  saving clears one; a keyed item keeps its mark through a move; Done restores the markup; axe on a marked page.

## Known limits

- A field clipped by a scrolling container of the host keeps its sign at its corner, as an upload veil does.
- A cross-field rule ("add one of these") clears field by field. The next Publish says what is left.
- A duplicate of a marked item isn't marked. The next Publish finds it.
- The index of a stacked list doesn't say which slides are missing something.
- On a touch screen another field's message shows when it is tapped, which also opens it.
- A refresh that reads our own write before its answer lands may clear the marks early. The next Publish lists them again.
- Two items with the same `_key` are both marked, and saving one clears both. The next Publish finds the other.
- A first copy hidden by CSS alone still takes Go to field: layout never decides.
- A host with `outline: none !important` loses the outline and keeps the badge and the description.
