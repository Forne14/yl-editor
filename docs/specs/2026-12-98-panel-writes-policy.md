# #98 panel writes: build policy (ruled 2026-12-30)

Ticket: #98 (Chrome: panels can write fields through the editor's session, so panel edits count in Publish).
Gate question: does anything finish later, or get shared? **Yes, both.** The write lands after the click, and it shares
the document's write chain, the session's version and the page's fields with every other write.

## Spike, 2026-12-30 (happy-dom, both designs in `mount.ts`, a stub server with versions; deleted)

| Story                                    | Today (own HTTP call)            | Slot: `session.save`                          | Action: one guarded write on the chain                  |
| ---------------------------------------- | -------------------------------- | --------------------------------------------- | ------------------------------------------------------- |
| Bar count after a panel save             | 0, and still 0 after `refresh()` | 1                                             | 1                                                       |
| Page save right after it                 | false conflict, nothing stored   | saved                                         | saved                                                   |
| Server refuses the value                 | host's own words                 | promise **resolves**; toast offers Retry      | rejects `validation`; toast                             |
| Another editor changed the document      | host's own words                 | promise **resolves**; Keep mine / Take theirs | rejects `conflict`; page catches up; saving again works |
| Same field open on the page              | not run                          | the page's text wins later                    | page edit goes first, the panel wins                    |
| Page commits 1, 2, panel, then 3 at once | not run                          | 3 stored                                      | **panel stored: the later page edit is lost**           |
| Panel's text is older than a refresh     | not run                          | overwrites the other editor's change unseen   | the same                                                |
| Document not on the page                 | not run                          | sent with **no version check**, not counted   | the same                                                |

The last three rows are why rules 5, 6 and 7 exist. The slot design needs a promise that tells the truth, a slot for a
path with no field, and a second meaning of Keep mine for text that lives in a panel, so this policy takes the action.

## API (additive)

```ts
interface PanelWriteOptions {
  basedOn?: number;
}
interface EditorApi {
  document(key: string): Promise<WireDocument>;
  writeField(key: string, path: string, value: unknown, options?: PanelWriteOptions): Promise<void>;
  writeFields(key: string, entries: { path: string; value: unknown }[], options?: PanelWriteOptions): Promise<void>;
}
```

## Rules

Ruled by Yassine on 2026-12-30 (`artefacts/2026-12-98-panel-writes.html`): Q1 A, Q2 A, Q3 A, Q4 A, Q5 A, Q6 A, Q7 **B**,
Q8 A. Code reviews take every line below as settled.

Plan review 2026-12-30: 15 findings, 0 false positives, folded in (P1 to P15).

1. **One request, one answer.** The call joins the document's chain synchronously (P1) and sends at most one write, after
   every write queued before it. No retry, no timer, no cancel, nothing held by the editor. `writeFields` is all or
   nothing and never falls back to several writes: a store without it rejects `route_not_found`. It uses `Session.run`
   with `guarded`, not `lifecycle()`, which would cancel any popover still opening and has other words (P10).
2. **The promise is the state** (Q2). It resolves once the write is in the draft and the session and page show it. It
   rejects with the `ContentRequestError` (or what `fetch` threw) otherwise. The bar says Saving… then Draft saved.
3. **Refused:** the toast "Not saved: {message}", with no Retry (the panel holds the text). Nothing on the page changes.
   Every rejection after "Saving…" replaces it with an error toast (P15).
4. **Conflict** (Q3, Q7): nothing is written; the session catches up, the page repaints, the document's Undo windows go
   (P15) and the toast says so. Its text is the new string `panelConflict`: "Not saved: {key} changed since this page
   loaded. The page now shows the latest version." The panel keeps its text. To save again it calls `document(key)`, shows or merges what is
   there, and sends that version as `basedOn`; the old one is refused again (P7). `error.current` may be missing.
5. **Same field on the page** (Q4). Paths overlap when equal or one contains the other. At the call, an overlapping open
   widget is committed first; one still opening is given up, others are not. Until the call settles, an overlapping field
   doesn't open ("Saving…"), and a ready upload for it is kept back. When the write lands, a page value that had
   **failed** is dropped, with its toast, only if the written path equals or contains its path (P6); one whose Retry or
   Keep mine is already queued stays, and wins (P3). Fields that don't overlap are left alone, an open one included.
6. **A panel that is behind** (Q5). `basedOn` is the version the panel's values came from. If the session has taken another
   editor's document since, the call is refused as a conflict without a request. If `basedOn` is newer than the session's
   version, it is what the write sends, and the answer is taken as another editor's document, page repainted (P8).
   Without `basedOn`, only the session's version is checked.
7. **Scope** (Q1). The document must be one the page has loaded, else the call rejects `not_found`. A path that equals,
   contains, or is one whole item of a list on the page rejects `bad_request`: the page couldn't redraw it. A field
   inside an item (`artists[_key=a].bio`) is fine. Both reject before any request, with a `console.warn` for the developer.
8. **After a write lands:** the session takes the answer, the paths count as changed, an open Publish sheet asks again and
   overlapping fields repaint (`cms:change` included). A date-ordered list around the path goes through the existing
   background refresh, never an immediate swap (P2). When a call settles, whatever waited on the document is checked
   again (`queueRecheck`, `offerPending`, `updateBar`, P15). Focus never moves.
9. **Bad calls** reject before any request and before any widget is touched, with no toast: a key or path that isn't a
   string, no entries, a bare number as options, a value JSON can't carry, any call after `destroy()`. Values are copied
   at the call by a JSON round trip (P14).
10. **`document(key)`** gives the draft as the session has it after queued writes, as a copy.
11. **No zod:** the overlap check is a small non-throwing copy in a zod-free chrome module, with a parity test against
    `path.ts` (P14). A malformed path overlaps nothing and the server refuses it.

## Every state against every event

| Event                                       | Queued behind other writes                                                                             | On the wire                                        | Refused / conflict (settled)                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------- |
| Panel closes                                | goes on; toast still tells                                                                             | the same                                           | the text is gone with the panel; the toast said it wasn't saved |
| Edit / Done                                 | goes on; Done doesn't wait, as for a field save                                                        | lands, content repainted, no chrome dressed        | nothing left                                                    |
| `destroy()`                                 | goes on, version checked; promise settles; content only: no chrome, toast, page request or focus (P13) | the same                                           | nothing left                                                    |
| Discard / Restore pressed after             | runs after it and replaces it                                                                          | the same                                           | nothing left                                                    |
| Discard queued before, document deleted     | rejects `not_found`, nothing sent                                                                      | can't happen (one chain)                           | –                                                               |
| Publish pressed after                       | waits for it, publishes it                                                                             | the same; the sheet's review moves forward with it | publishes without it                                            |
| Publish / Unpublish / Restore queued before | lands on the new version, as a new draft change                                                        | can't happen                                       | –                                                               |
| List change queued before                   | an item path that has gone is refused (`path`)                                                         | can't happen                                       | –                                                               |
| List change pressed after                   | reads the stored list after it                                                                         | the same                                           | unaffected                                                      |
| Another panel write                         | each in call order; same path: the last call wins                                                      | the same                                           | unaffected                                                      |
| Overlapping field pressed                   | doesn't open: "Saving…"                                                                                | the same                                           | opens, on the stored value                                      |
| Overlapping Retry / Keep mine               | goes after it, so it wins: the later action                                                            | the same                                           | sends as today                                                  |
| Overlapping upload becomes ready            | kept back, offered once it settles                                                                     | the same                                           | offered                                                         |
| Catch-up by an earlier write                | sent on the new version; with `basedOn`, refused                                                       | can't happen                                       | –                                                               |
| `refresh()`                                 | the load waits for it                                                                                  | the same                                           | loads                                                           |
| Access lost                                 | the server refuses, 403: rule 3                                                                        | the same                                           | –                                                               |
| Network drops                               | rejects; if it was stored, saving again is a conflict that shows it                                    | the same                                           | –                                                               |
| Page reload                                 | may be lost, as a field save is                                                                        | may land; counted, as the page loads the document  | –                                                               |

## Who owns what

| Shared thing                             | Written by                                                                                                                                                                                                                               | Read by                                         | Let go                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Write chain, per document                | field saves, list writes, lifecycle writes, panel writes                                                                                                                                                                                 | all, `load`, sheets                             | when each write settles; a failure never blocks the next |
| Session version                          | the answer of a write on the chain, or a catch-up                                                                                                                                                                                        | every write as `expectedVersion`                | never guessed by a panel                                 |
| Last foreign version, per document (new) | every place the session takes another editor's document: `take`, `load`, `catchUpWithoutCurrent`, a publish at a reviewed version that differs. An own write whose answer is the version `load` just recorded puts the old one back (P9) | `basedOn` check, on the chain                   | with the document                                        |
| Paths on their way, per document (new)   | the panel call, added at the call, in the same step that joins the chain (P1)                                                                                                                                                            | `openField`, the ready-upload check, `isSaving` | `finally` of the same call, success or not               |
| Saving / saved toast                     | whoever wrote last                                                                                                                                                                                                                       | –                                               | as today                                                 |
| The panel's text                         | the panel only                                                                                                                                                                                                                           | the panel                                       | the panel's `destroy`                                    |

## Known limits

- A document deleted and recreated while a panel is open restarts at version 1: `basedOn` can't tell.
- The overlap rule is conservative: an index and a key at one depth count as the same item. It decides what waits,
  never what is lost: a failed page value is dropped only where the written path surely names it, else it is kept.
- A refusal's toast can be replaced at once by the toast of the write before it; the promise still rejects.
- Closing a panel while its save is refused loses the text, unless the panel keeps it.
- No list operations, whole lists or documents the page hasn't loaded (Q1, Q6).
