# #87 `writeFields`: build policy

Ticket: #87 (Store: write several paths in one draft write). This policy builds on rulings R6–R8 in
`2026-12-v2.1.0-plan.md`. A plan review found 13 items, and Yassine ruled Q1–Q3 on 2026-12-15. Code reviews take
every line below as ruled and must not raise it again. A finding that contradicts a line goes to Yassine; nobody
patches around it.

Gate question: does anything finish later, or get shared? **No.** It is one synchronous transaction, with no timer, no
retry and no shared listener.

## Rulings (2026-12-15)

- **Q1, `writeField` and `undefined`: keep today's behaviour.** A direct `store.writeField(key, path, undefined)` call
  on SQLite still sets `undefined`, which removes an optional key (zod accepts it; `JSON.stringify` drops it). A SQLite
  test pins this, and the contract says nothing about it. Only `writeFields` and the exported `applyWrites` refuse
  `undefined`.
- **Q2, key paths: resolve first.** Every entry's path is resolved against the payload **as it was before the call**
  before anything is written. Each `[_key=…]` step becomes an index there, and every parent must exist there. Then all
  values are written. Order can't change the result, and every path refusal comes before any write. The same
  resolve-first rule goes into `publishPaths` in this PR, listed in the PR as a pre-existing bug.
- **Q3, scope: store, wire and client only.** The chrome is untouched. Panels writing through the session belong to #98
  (Chrome: panels can write fields through the editor's session), which gets a note that `EditorApi` should also offer
  `writeFields`.

## Store (`src/types.ts`, `src/sqlite-store.ts`)

- **S1** `ContentStore.writeFields?(key, entries: WriteEntry[], context?: WriteContext): Promise<StoredDocument>`, where
  `WriteEntry = { path: string; value: unknown }` and `value` is required. It returns the draft view, as `writeField`
  does. The method is optional; the changelog says it becomes required in 3.0.
- **S2** The base payload is the draft when there is one, otherwise the published payload, migrated (`currentPayload`).
  A retired document can be written, as with `writeField`. An unknown key is `DocumentNotFoundError`.
- **S3** Everything runs in one transaction: read the row, check `expectedVersion`, apply with `applyWrites`, validate
  the whole result once, write through `writeDraft`. `writeDraft` stamps `payload_version`, migrates the published
  column in the same statement, clears `scheduled_at`, bumps the version by one and sets `draft_updated_at`. No
  revision is written and `publishSchema` is never checked.
- **S4** A draft that failed its schema before the call is validated like any other result: the call is refused if the
  result is still invalid. One call can repair a draft that is broken in two places.
- **S5** An entry whose value equals the current one still counts, and the version still bumps.
- **S6** SQLite's `writeField` and `writeFields` share the apply and storage code. `writeField` goes through an internal
  path that skips the `undefined` refusal (Q1). Its error messages stay byte-identical: `docs/paths.md` documents
  `No item with _key=<id>`.
- **S7** Refusals win in this order: `DocumentNotFoundError`, then `ConflictError`, then `PathError` (the list's shape,
  then whether each path fits the payload), then `ContentValidationError`. That follows `writeField`; `publishPaths`
  checks the list shape before reading the row. Every refusal writes nothing.
- **S8** A base that can't be read behaves as `writeField` does (`docs/store.md`, Schema evolution):
  - a column of invalid JSON is `ContentValidationError` (422 on the wire);
  - a `migrate` that throws on the base passes its error on (500 `internal`);
  - a published column that can't be migrated, under a draft that can, lets the write succeed and leaves that column as
    stored.

## `applyWrites` (`src/path.ts`, exported from `@yl/editor`)

- **A1** `applyWrites<T>(payload: T, entries: readonly WriteEntry[]): T` is pure. It clones the payload once, writes
  every entry into that clone and never mutates its input. Values are assigned as given, as `setAt` does: the result
  holds them by reference, and the docs say so. It uses no zod.
- **A2** It throws `PathError` before writing anything for:
  - an `entries` that isn't an array, or an empty one;
  - an entry that isn't an object, a path that isn't a string, or a path that doesn't parse;
  - `entry.value === undefined`, whether the key holds `undefined` or is missing;
  - two paths that repeat or contain one another, by the conservative `pathsOverlap` rule moved unchanged from
    `sqlite-store.ts` into `path.ts` (a `[_key=…]` step and an index step at the same depth count as the same step).
    `pathsOverlap` is internal, not exported.
- **A3** Resolve-first (Q2):
  - Each path is resolved against the input payload: `_key` steps become indices, intermediate containers must exist
    and be of the right kind, an index must be in range, and the last step follows `setAt`'s rules (it may add a
    missing key on an object).
  - All entries are resolved before any is written. A failure is `PathError` naming that entry's path, JSON-quoted,
    followed by `setAt`'s usual text.
  - Then the values are written at the resolved positions.
  - The store applies no upper limit on entries; the cap of 100 belongs to the wire.
- **A4** `publishPaths` uses the same resolver, run separately against the published payload and against the draft. This
  closes its aliasing hole (one entry rewriting a `_key` that a later entry's path relies on). All its other behaviour
  is unchanged, and its existing contract cases stay green.

## Wire (`src/http/wire.ts`, `wire-types.ts`, `limits.ts`, `handlers.ts`, `index.ts`)

- **W1** `POST {base}/fields { key, entries: [{ path, value }], expectedVersion? }` answers `200 { document }`.
  - `entries` holds 1 to `MAX_WRITE_PATHS` (100) items. `MAX_WRITE_PATHS` is internal, like `MAX_PUBLISH_PATHS`.
  - The schema refuses `value === undefined` explicitly, whatever the zod version; `null` is a legal value. Any other bad
    body is `400 bad_request`, and the store is never called.
  - The request schema is `FieldsRequestSchema` / `FieldsRequest`, exported from `src/http/index.ts`.
  - `WireWriteEntry` lives in `wire-types.ts`, with a `Same<WireWriteEntry, WriteEntry>` guard in `wire.ts`.
- **W2** The route is mounted only when `typeof store.writeFields === "function"` at `createContentHandlers` time.
  - It calls `store.writeFields(...)` on the store object, never a reference captured earlier, so class-based stores keep
    their `this`.
  - When the store lacks the method, `POST fields` is an unknown route (`404 route_not_found`) and warns once, as the
    unmounted media routes do.
  - The route's place in the route list is pinned by the existing order test.
- **W3** The route checks `canEdit` once and fires one change event, `{ action: "field", key, document }`.
- **W4** Errors map as `field`'s do: `PathError` is 400 `path`, `ContentValidationError` is 422 `validation`,
  `ConflictError` is 409 with `current`, and `DocumentNotFoundError` is 404.

## Client (`src/http/client.ts`)

- **C1** `ContentClient.writeFields(key, entries: WireWriteEntry[], options?: WriteOptions): Promise<WireDocument>`.
  - It never splits a request.
  - An entry with `value === undefined` rejects with a `TypeError` before any request.
  - The server enforces the length limit (400), as with `publishPaths`.
  - Against a store without the method it rejects with `route_not_found`, and never falls back to several `field` calls.
  - It stays free of zod (`client-isolation.test.ts`).

## Contract (`src/contract.ts`)

- **K1** The `writeFields` block decides at run time, in its own `beforeEach`. When
  `typeof store.writeFields !== "function"` it calls `skip("store has no writeFields (required in 3.0)")`. A store
  returned by `reopen` that lacks the method while the base store has it fails, and is not skipped.
- **K2** Cases that run on every store with the method:
  - All or nothing: a `PathError` in the last entry, a `ContentValidationError`, and a stale `expectedVersion` each leave
    the document unchanged.
  - A call with N entries bumps the version once; a matching `expectedVersion` succeeds; the schedule is cleared; no
    revision is written; `draftUpdatedAt` is set; the published payload is untouched; the draft view is returned; a
    draft is started from the published payload.
  - Refusals: an empty list, a duplicate, nested paths in both orders, an index and a key at the same depth (`tags.0`
    with `tags[_key=a]`), a forbidden or malformed path in a non-first entry, `{ path, value: undefined }`, and
    `{ path }`. Siblings succeed.
  - An unknown key is `DocumentNotFoundError`; a never-published draft and a retired document can be written.
- **K3** Cases that need `reopen`, and are skipped without it. They use note variants; `contractRegistry` and `note`
  don't change.
  - **Validated once, proven by outcome:** a two-entry call succeeds where each `writeField` alone is
    `ContentValidationError`, under a cross-field refine. Never count schema calls: SQLite parses twice per write.
  - A draft invalid in two places is repaired by one call, and refused when only one of the two entries is sent (S4).
  - A keyed path to an item, and Q2's aliasing cases (an entry rewriting a `_key` that another entry's path relies on),
    give the same result in both orders. This needs an items entry.
  - A stale payload is migrated and persisted, and an unmigratable published column leaves a valid draft writable (S8).
- **K4** The `publishPaths` aliasing fix (A4) gets a contract case for it too.
- **Accepted gap (known limit):** without `reopen`, a store that validates after each entry inside one transaction passes
  K2. The docs recipe (`applyWrites`, then validate) is what makes this right.

## Out of scope (known limits; not to be raised in review)

- The chrome (Q3, #98). Per-path access (R7: one `canEdit` per call). Removing a key through `writeFields` (Q1).
- On a `z.strictObject` union, switching variants means writing the parent whole: a stale variant key is refused, not
  stripped. Under `z.object` zod strips it. The docs say so.
- The overlap rule is conservative: `items.0.x` with `items[_key=b].y` is refused even when they name different items.
- `PathError` gets no new property and the wire no new field to say which entry failed: the message names it. #98 can
  add one.

## Docs and changelog (lead, after the build)

- `docs/store.md`: the method, the custom-store recipe (`writeField` with `applyWrites` where `setAt` was: read, apply,
  validate, save, in one transaction), the note that it becomes required in 3.0, and the strict-union note. Every list
  of draft writes gains `writeFields`.
- `docs/http.md`: the route table, gating, the repair table and the client table.
- `docs/paths.md`: `applyWrites` and resolve-first.
- `CHANGELOG.md` under [Unreleased]:
  - **Added:** `writeFields`, `applyWrites`, `POST fields` and `ContentClient.writeFields`.
  - **Fixed:** `publishPaths` aliasing.
  - A note that upgrading with the SQLite store mounts a new `canEdit` write route with no opt-in, so a host that wraps
    `writeField` on a spread store (sanitising, auditing, per-path rules) must wrap `writeFields` too, or delete it.
