# The content store

`@yl/editor` owns the content model and its rules; the host owns storage. The two meet at one interface,
`ContentStore` (in `src/types.ts`). The package ships one implementation, `createSqliteContentStore` from
`@yl/editor/sqlite`, and a contract suite, `runContentStoreContract` from `@yl/editor/contract`, that any other
implementation must pass.

## The seam

```ts
interface ContentStore {
  create(type, slug, payload, context?): Promise<StoredDocument>;
  get(key, opts?): Promise<StoredDocument | null>;
  list(type, opts?): Promise<StoredDocument[]>;
  writeField(key, path, value, context?): Promise<StoredDocument>;
  writeFields?(key, entries, context?): Promise<StoredDocument>; // optional until 3.0
  arrayOp(key, path, op, context?): Promise<StoredDocument>;
  publish(key, context?: WriteContext & { at?: string }): Promise<StoredDocument>;
  publishPaths(key, entries: PublishPathEntry[], context?): Promise<StoredDocument>;
  publishDue(now?, context?: WriteContext & { onFailure? }): Promise<StoredDocument[]>;
  unpublish(key, context?): Promise<StoredDocument>;
  restoreRevision(key, revisionId, context?): Promise<StoredDocument>;
  discardDraft(key, context?): Promise<StoredDocument | null>;
  retire(key, context?): Promise<StoredDocument>;
  restore(key, context?): Promise<StoredDocument>;
  rename(key, newSlug, context?): Promise<StoredDocument>;
  revisions(key): Promise<Revision[]>;
  findByPreviousSlug(collection, slug): Promise<string | null>;
}
```

Every method is async. The SQLite store is synchronous underneath and simply resolves; a store on a network database
cannot be. Every write takes a trailing `WriteContext`:

```ts
interface WriteContext {
  actor?: string;
  expectedVersion?: number;
}
```

A store is built with a `SchemaRegistry`, which maps a document type to its collection and its zod schema. Documents
are keyed `collection/slug`. Slugs are lower-case letters and digits joined by single hyphens; anything else throws
`SlugError`. A registry implements `entry(type)` and `byCollection(collection)`.

Media files have a seam of their own, `MediaStore`, which the package also ships no implementation of. See
[Media](#media).

Every write of a payload is validated against the type's schema before it is stored (`ContentValidationError`), and
every read is validated again unless it asks for `unvalidated` (see [Schema evolution](#schema-evolution)), so a payload
that drifts from its schema fails loudly with the document's key rather than rendering half a page. Paths into a payload refuse `__proto__`, `prototype`, `constructor` and negative or non-integer indices
(`PathError`); a path that misses changes nothing.

## Drafts and publishing

A document has at most two payloads: the published one, which visitors see, and a draft, which editors see.

- `create` stores a draft only. Published reads do not see the document until it is published.
- `writeField`, `writeFields` and `arrayOp` edit the draft. When there is no draft yet, they start one from the published payload. The
  published payload is never touched.
- `get(key, { draft: true })` returns the draft when one exists and the published payload otherwise (the editor's
  view). Without `draft`, reads return published payloads only.
- `publish` copies the draft over the published payload, clears the draft and writes a `publish` revision. Publishing
  with no draft throws `DocumentStateError`.
- `discardDraft` drops the draft and returns the published document. On a document with nothing published it deletes
  the document and returns `null`, whether it was never published or was unpublished. Its revisions go with it. The
  store does not decide who may delete history: the `discard` handler asks `canPublish` as well as `canEdit` when the
  document has revisions (see [Gating](http.md#gating)). A host calling the store directly makes that check itself.
- `retire` hides a document from every read unless the caller passes `includeRetired`; `restore` brings it back. Both
  write a revision.
- `rename` moves the key, records the old slug in `previousSlugs` (unique, never the current slug) and writes a
  revision. `findByPreviousSlug` lets a host redirect an old URL; retired documents are not found.

### `writeFields`

`writeFields(key, entries, context?)` writes several paths into the draft in one step, validated once on the result.
Use it when fields must change together to stay valid: a union's discriminator and its payload, a start and end date, a
currency and an amount. Two `writeField` calls refuse both orders, because each leaves an invalid draft in between.
Each entry is `{ path: string; value: unknown }` (`WriteEntry`).

- **All or nothing.** The base is the draft, or the published payload when there is none (a draft is started from it),
  migrated. Every entry is applied, the result is validated as a whole, and it is stored with one version bump,
  `draftUpdatedAt` set and `scheduledAt` cleared, like every draft write. No revision is written, and `publishSchema` is
  not checked. A value equal to the current one still counts as a write. The draft view is returned.
- **Paths resolve first.** Each path is resolved against the payload as it was before the call, and only then are the
  values written. A `[_key=…]` step names the item that held that key before the call, so entry order never changes
  the result: an entry that rewrites an item or its `_key` can't redirect another entry's path.
- **Refusals, all writing nothing**, in this order: `DocumentNotFoundError` for an unknown key, `ConflictError` for a
  stale `expectedVersion`, then `PathError`, then `ContentValidationError` when the result fails the schema. `PathError`
  covers an empty list, an entry whose `value` is `undefined` (or missing), a malformed path, the same path twice or one
  inside another (judged as in `publishPaths`: `tags.0` and `tags[_key=a]` overlap), and a path the base can't take. Its
  message starts with the entry's path. A retired document can be written, as with `writeField`.
- **Repairs.** A draft that already fails its schema is validated like any result, so one call can fix it in two places
  where each alone would be refused.
- **No removal.** `writeFields` writes values; it can't delete a key. Under `z.object` a stale key from another union
  variant is stripped when the result is parsed. Under `z.strictObject` it is refused, so switch variants by writing
  the parent whole (`cover`, not `cover.format` and `cover.screens`). A direct `writeField(key, path, undefined)` on the
  SQLite store still removes an optional key, as before.
- **Optional until 3.0.** A store without the method keeps working: the `fields` route is not mounted and the
  contract's `writeFields` cases are skipped. It becomes required in 3.0.

A custom store builds it from its own `writeField`, with the exported pure `applyWrites(payload, entries)` where
`setAt` was. `applyWrites` does every rule that isn't storage: the list checks, overlap, resolve-first and the writes,
returning a new payload or throwing `PathError`. What stays is read, apply, validate, save, in one transaction:

```ts
import {
  applyWrites,
  ConflictError,
  ContentValidationError,
  DocumentNotFoundError,
  type ContentStore,
  type WriteEntry,
  type WriteContext,
} from "@yl/editor";

const store: ContentStore = {
  // ...your other methods
  async writeFields(key: string, entries: WriteEntry[], context: WriteContext = {}) {
    return db.transaction(async (tx) => {
      const row = await tx.documentForUpdate(key); // your own read, locking the row
      if (!row) throw new DocumentNotFoundError(key);
      if (context.expectedVersion !== undefined && context.expectedVersion !== row.version)
        throw new ConflictError(key, context.expectedVersion, row.version);
      const base = migrate(row, row.draft ?? row.published);
      const result = schemaFor(row.type).safeParse(applyWrites(base, entries));
      if (!result.success) throw new ContentValidationError(key, result.error.issues);
      return tx.saveDraft(row, result.data, { clearSchedule: true }); // version + 1, draftUpdatedAt, payload version
    });
  },
};
```

Validate the result once, after `applyWrites`, never after each entry: validating per entry refuses exactly the writes
this method exists for. The contract only proves that with `reopen`, so keep to the recipe.

### `publishPaths`

`publishPaths(key, entries, context?)` puts some values live and leaves the rest of the draft unpublished: the kill
switch for one field, with a pending draft and a schedule left alone. Each entry is `{ path: string; value?: unknown }`
(`PublishPathEntry`). It is a required method of `ContentStore`, so a custom store must implement it and passes the
contract's `publishPaths` cases.

- **What goes live.** The published payload with each entry's path set, validated against the schema as a whole
  (`ContentValidationError`, nothing written). With `value`, that value; without it, the draft's value at `path`. Paths
  use the [paths](paths.md) grammar, keyed item paths included, and are resolved separately against the published
  payload and the draft, each as it was before the call, so entry order never changes what an entry names. A path
  missing from the published payload behaves as `writeField` does on it.
- **Index paths need keyed items when there is a draft.** With a draft, every index step of every entry, with or
  without `value`, must land on items that carry the same `_key` in the published payload and the draft. An index
  alone can't tell that an item moved, was removed or was inserted, so it could name one item live and another in the
  draft (published `tags` `["x", "y"]`, draft `["y"]`: `tags.0` is a different tag on each side). An unkeyed item, a
  `_key` on one side only, or two different keys give `PathError`. For a plain array such as `tags`, publish the whole
  array (`tags`) or use a keyed path (`items[_key=a].title`). With no draft, index paths resolve against the published
  payload alone. `_key` segments match by key on each side, as before.
- **One write.** One version bump, `publishedAt` set, and one `publish` revision holding the new live payload, with
  `actor`. The revision does not record the paths (that needs a new column). `expectedVersion` gives `ConflictError`
  as usual. The returned document is the published view (`isDraft: false`), as `publish` returns: what went live,
  never draft content, so a host that rebuilds a cache from it serves nothing unapproved. Read the draft with
  `get(key, { draft: true })`.
- **The draft after.** An entry with `value` also sets it in the draft when there is one (`draftUpdatedAt` moves only
  if the draft changed). With no draft, none is created. The draft must take the path: a value whose path does not
  resolve in an existing draft is a `PathError`, because the draft must hold every value that went live, or the kept
  schedule would later undo it. The draft written is validated only when it passed its schema before the call: a value
  that makes a valid draft invalid is `ContentValidationError`, while a draft that already failed (after a schema
  change, say) is stored with the values set and stays unvalidated, so the kill switch still works around it. When the draft now deep-equals the published
  payload (compared structurally, not as JSON text) it is dropped, and its `scheduledAt` with it. Otherwise it is kept
  and so is `scheduledAt`: the rest of the draft is still as approved, and the published paths already match it, so the
  scheduled publish later carries the same values. This is the one write on a draft that does not clear the schedule.
- **Refusals, all writing nothing.**
  - `PathError`: an empty `entries` list; an entry whose `value` key holds `undefined` (leave the key out to take the draft's value); a malformed path; the same path twice, or one path inside another. Overlap is
    judged on the parsed segments, and an index segment and a `_key` segment at the same depth count as the same step
    (`tags.0` and `tags[_key=a]` overlap). An item that is only in the draft cannot go live this way (use `publish`):
    its path does not resolve in the published payload. A value whose path does not resolve in an existing draft. With
    a draft, an index step that does not land on same-`_key` items on both sides (see above). An entry without
    `value` whose path is not a defined value in the draft.
  - `ContentValidationError`: the new published payload fails the schema, or a value makes a valid draft invalid.
  - `DocumentStateError`: a never-published document (nothing live to merge into: use `publish`), an unpublished one
    likewise, and an entry without `value` when there is no draft.
  - A retired document is handled as `publish` handles one: it works, and the document stays retired.
- **Known limits: broken stored content.** A draft that only fails the schema is tolerated: the values are set in it
  and it is stored as is (above). Two cases refuse instead, writing nothing, and the host fixes them with a migration
  (a `migrate` on the registry entry, or a data fix):
  - a draft that can't be read or migrated: invalid JSON gives `ContentValidationError`, and a `migrate` that throws
    on it passes its error on;
  - a live result that fails the schema, for instance because the stored published payload no longer matches it:
    `ContentValidationError`.
  - `DocumentNotFoundError`, `ConflictError` as on every write.
- A stored payload behind the entry's `version` is migrated before the paths are set, and the kept draft is migrated
  with it, as `writeDraft` does, since one `payload_version` covers both columns.

### Publish-only rules (`publishSchema`)

A draft may be incomplete; going live may need more. A registry entry can declare `publishSchema`, a zod schema that
the whole payload must also pass to be published. The draft schema (`schema`) still decides what may be stored.

```ts
const projectSchema = z.object({ title: z.string(), cover: mediaSchema.optional() });

const entry: RegistryEntry = {
  type: "project",
  collection: "projects",
  schema: projectSchema,
  // Checked only when publishing. A refine-only rule is `z.any().superRefine(...)`.
  publishSchema: projectSchema.extend({ cover: mediaSchema }),
};
```

- **When it is checked.** On the payload that would go live, after `migrate` and after the draft schema: `publish`,
  `publish(key, { at })` (at schedule time), `publishDue` and `publishPaths` (on the merged live payload). A failure
  throws `PublishRuleError`, which extends `ContentValidationError`, so existing `instanceof` checks still catch it.
  Its `issues` are the zod issues, with their paths and the host's own messages. Nothing is written.
- **When it is not.** Reads and draft writes (`create`, `writeField`, `writeFields`, `arrayOp`, `restoreRevision`) never check it. A
  live document that already fails it keeps serving and can be edited, but every publish path refuses it until the
  draft passes. There is no "no new issues" exception: a typo fix on a live document that breaks the rule can't go
  live until the rule is met.
- **Scheduled documents.** A due document that fails the rule is not retried: see
  [When a due document fails](#when-a-due-document-fails).
- **Synchronous only.** Like `schema`, `publishSchema` is run with `safeParse`, so an async refinement throws instead
  of refusing.
- **Asking before publishing.** `publishIssues(entry, payload)` (from `@yl/editor`) is the pure check the store runs:
  it returns `[]` when the payload passes (or the entry has no `publishSchema`), else `[{ path, message }]`, with
  `path` the zod issue path (an array such as `["cover", "image"]`). The chrome asks the same question over HTTP with `POST publish-check` (see
  [http.md](http.md#wire-contract)).
- **Custom stores.** Call `publishIssues` (or parse `publishSchema` yourself) in `publish`, `publishDue` and
  `publishPaths`, and throw `PublishRuleError` with the issues. The contract suite's publish-rule cases run by default,
  so a store that skips the check fails them; the `publishDue` ones, and the case of a live document that already fails
  the rule, need `reopen` (a store reopened under a stricter registry), since a draft write clears the schedule. The
  rule the cases use is on `contractRegistry`'s `note` entry (a `wip` tag can't go live): if you pass your own
  registry, merge that entry as is.

### Unpublish, restore a revision, schedule

- `unpublish` takes a published document back to draft-only without retiring it. With no draft, the published payload
  becomes the draft; with a draft, the draft is kept and the published payload is dropped. It records an `unpublish`
  revision holding the previously published payload. A never-published document throws `DocumentStateError`.
- `restoreRevision(key, revisionId)` copies that revision's payload into the draft (validated like any draft write) and
  records a `restore_revision` revision holding the restored payload, at the entry's current version. It never touches
  the published payload; publish afterwards to make it live. A revision id that does not exist, or belongs to another
  document, throws `DocumentNotFoundError` for `key`. A revision written under an older schema is migrated first: see
  [Restoring an old revision](#restoring-an-old-revision).
- `publish(key, { at })` with an ISO string schedules instead of publishing: the draft is validated, `scheduledAt` is
  stored (normalised to UTC ISO), the version bumps, nothing is published and no revision is written. It returns the
  draft document. Scheduling needs a draft (`DocumentStateError` otherwise) and an `at` that parses
  (`DocumentStateError` otherwise). Scheduling again replaces the time.
- `publishDue(now?, context?)` runs a plain `publish` (one `publish` revision each, `actor` from the context) for every
  non-retired document whose `scheduledAt` is at or before `now` (default: the store clock), clearing `scheduledAt`,
  and returns the published documents. It ignores `expectedVersion`. The host calls it from a timer or cron. Each
  document is promoted in its own transaction, after re-checking that it is still due. See below for failures.
- A plain `publish`, `discardDraft`, `unpublish` and every draft write (`writeField`, `writeFields`, `arrayOp`,
  `restoreRevision`) clear `scheduledAt`. `publishPaths` keeps it unless it drops the draft. A schedule approves the draft as it was then, so a draft edited after it never goes live at the
  scheduled time: whoever may publish schedules it again.

#### When a due document fails

A due document that cannot be published (usually a draft that no longer matches its schema) changes nothing: it stays
scheduled, gets no revision, and is retried on every later run. Repairing it is a draft write, which clears the
schedule, so it publishes once someone schedules or publishes it again. The other due documents still publish. Each
failure goes to `context.onFailure(key, error)`, or to `console.warn` without one.

A due document that fails its [publish rule](#publish-only-rules-publishschema) is the exception: no retry can pass
until someone writes the draft, and a draft write clears the schedule anyway. So the run clears its `scheduledAt`
(the version bumps, no revision is written), reports the `PublishRuleError` once through `onFailure`, and does not
see it again. The owner sees it once in `publish-due`'s `failed` list and the document as no longer scheduled.
Known limit: the cleared schedule bumps the version, but `publish-due` notifies `onChange` only for the documents it
published, so a host's activity log does not see the clear, and an editor holding the old version gets a `conflict` on
its next write (the chrome's catch-up handles it). The `failed` entry, with `rule: "publish"`, is the record.

Failures of the document, including a `migrate` that throws or a per-document SQLite error such as `SQLITE_CONSTRAINT*`
or `SQLITE_TOOBIG`, do not stop the run. A database-wide failure does. In the SQLite store that is a `SqliteError` whose
`code` is `SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_IOERR`, `SQLITE_CORRUPT`, `SQLITE_FULL`, `SQLITE_NOTADB`,
`SQLITE_READONLY` or `SQLITE_CANTOPEN`, or an extended code of one of those (`SQLITE_IOERR_WRITE`). It is reported for
the document it hit and, with the same error, for every document not reached, so the failures list everything that did
not publish. The documents already published stay published and are returned, and the rest stay scheduled for the next
run. Carrying on would only repeat the failure, and throwing would lose the list of what did publish. A custom store
decides what counts as a database failure for its own driver, and reports the rest the same way.

Revisions record publish, retire, restore, rename, restore_revision and unpublish, each with the payload that was live at the time. Draft edits are
not revisions.

`revisions(key)` returns each revision as `{ id, action, slug, payload, createdAt, actor, payloadVersion }`, oldest
first. `payloadVersion` is read-only: the registry version the payload was written under, or `null` when it is unknown
(a revision from before migration `0005` that could not be dated). `payload` is as stored, never migrated. `publish`,
`publishPaths` and `restore_revision` record the entry's current version, since they write a payload they just
validated; `retire`, `restore`, `rename` and `unpublish` copy a stored payload and record the document's own payload
version.

## Versions and conflicts

Every document carries a `version`. It starts at 1 on `create` and increments by one on every draft write, publish,
discard, retire, restore, rename, unpublish, restoreRevision and scheduling, inside the same transaction as the write. Reads and refused writes leave it
alone.

A caller that passes `expectedVersion` gets optimistic concurrency: when the stored version differs, the store throws
`ConflictError` (carrying `key`, `expected` and `actual`) before writing anything. The usual pattern is for the editor
chrome to send the version it last rendered and, on a conflict, reload the document and show the editor what changed.
Omitting `expectedVersion` means last write wins.

## Who made the change

The store records `actor` on revisions when the host passes it; the host writes its own activity log around the call
for anything richer. `actor` is an opaque string the host chooses (a user id, an email address, a role); the package
never learns the host's user shape. It is stored on the publish, retire, restore and rename revisions and is `null`
when absent. `create`, `writeField`, `writeFields`, `arrayOp` and `discardDraft` accept it too, for symmetry, but write no revision.

## Running the contract against your own store

The contract registers the whole lifecycle as vitest tests. It assumes only the `ContentStore` interface and a registry
carrying one `note` type under the `notes` collection, `{ title: string (at least one character), tags: string[] }`.
`contractRegistry` is exported so you can build your store with it, or merge its entry into your own registry.

`makeStore` runs before every test and must return a store over empty storage: a fresh schema, a truncated table or a
transaction you roll back.

```ts
// src/lib/content/postgres-store.test.ts
import { contractRegistry, runContentStoreContract } from "@yl/editor/contract";
import { createPostgresContentStore } from "./postgres-store";
import { freshTestDatabase } from "./test-database";

runContentStoreContract(
  "postgres",
  async () => createPostgresContentStore(await freshTestDatabase(), contractRegistry),
  { registry: contractRegistry },
);
```

The contract also covers `unvalidated` reads, `publishDue` failures and [publish-only
rules](#publish-only-rules-publishschema) (on by default; the `publishDue` ones need `reopen`). The cases that need a payload failing its schema
run only when you pass `reopen`. With `reopen`, also pass `forgetRevisionVersions`, which sets every stored revision's
payload version to unknown (`NULL`, as `0005` leaves rows it cannot date); the restore of an unknown-version revision
needs it, and fails without it:

```ts
runContentStoreContract("postgres", makeStore, {
  reopen: (registry, hooks) => createPostgresContentStore(database, registry, hooks),
  forgetRevisionVersions: () => database.query("UPDATE revisions SET payload_version = NULL"),
});
```

A store that ignores `unvalidated` still works behind the HTTP handlers, but a
document failing its schema then answers `422` on every route as it did before, and cannot be repaired over HTTP.

Keep tests that depend on your storage (malformed rows, clock injection, migrations) in your own file next to the
contract call, as `src/sqlite-store.test.ts` does here.

## The SQLite store's options

```ts
createSqliteContentStore(db, registry, { clock?, onReadIssue? });
```

- `clock` returns the current time: timestamps on writes and revisions, and the cutoff of `publishDue()` without `now`.
  Defaults to `() => new Date()`. Tests and the demo pass their own.
- `onReadIssue(key, issues)` is called when a public read finds a payload that fails the current schema (see
  [Schema evolution](#schema-evolution)). Defaults to one `console.warn` per key per process.

### Transactions

The SQLite store runs every write in its own `IMMEDIATE` transaction: it takes the write lock before it reads, and waits
for another writer for up to the connection's busy timeout (better-sqlite3's `timeout` option, 5 seconds by default).

Inside your own `db.transaction()` the store's transaction becomes a savepoint, and yours decides the locking. **Start
yours as immediate**: a deferred one can fail at once with `database is locked`, whatever the timeout.

```ts
let saved: Promise<unknown> | undefined;
db.transaction(() => {
  recordAudit(db); // your own writes
  saved = store.writeField("pages/about", "title", "About us");
}).immediate();
await saved;
```

The function stays synchronous, so await the store's promise after it. A call the store refuses (a conflict, a payload
that fails its schema) rejects that promise and undoes only its own writes, so your transaction still commits. After a
failure of the database itself, such as a full disk, SQLite may have rolled back the whole transaction: check
`db.inTransaction` before you write more.

## Schema evolution

A registry entry may declare `version` (default 1) and `migrate(fromVersion, payload)`. Bump `version` when the schema
changes shape and have `migrate` return the payload in the new shape. The store records the entry's version in
`payload_version` on create, `writeField`, `writeFields`, `arrayOp` and `publish`.

- **Reads.** When a row's stored version is behind the entry's and `migrate` exists, it runs before validation. Reads
  never write: the migrated payload is persisted by the next draft write, which migrates first and stamps the new
  version. Because one version column covers both payloads, that write also migrates a stale published payload in
  place. A published payload that cannot be migrated (malformed JSON, or a `migrate` that throws on it) does not refuse
  the draft: the column stays as stored and the write goes through. The version column still moves, because the draft
  is at the new version, so a later read no longer migrates that published payload. Public reads serve it unmigrated,
  through `onReadIssue` if it fails the schema, until a publish replaces it, and fixing `migrate` afterwards does not
  reach it. Malformed JSON still throws on a validated read.
- **Public reads (`draft: false`).** Validated with `safeParse`. A payload that fails the current schema is still
  served as stored (after migrate), and `onReadIssue(key, issues)` is called. The default logs `console.warn` once per
  key per process. Pass your own in the store's options: `createSqliteContentStore(db, registry, { onReadIssue })`.
- **Editor reads (`draft: true`), draft writes and publishing** validate strictly and throw `ContentValidationError`.
  Publishing also checks the entry's `publishSchema`, if any (see
  [Publish-only rules](#publish-only-rules-publishschema)).
- **Unvalidated reads (`unvalidated: true`, on `get` and `list`).** Return the requested view with no schema validation
  and nothing sent to `onReadIssue`. `migrate` still runs; if it throws, the payload comes back as stored. Use them for
  a document's identity (access checks, summaries, repairs), never for rendering. `draft` and `includeRetired` mean
  what they always do. Columns other than the payload, such as `previous_slugs`, are still checked.

### Repairing a document that fails its schema

A document whose published payload or draft fails the current schema stays repairable. These writes apply:

| Write                                  | Validates              | With a stale published payload, no draft   | With an invalid draft                                            |
| -------------------------------------- | ---------------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| `writeField`, `writeFields`, `arrayOp` | The resulting draft    | Works if the result is valid               | Works if the result is valid                                     |
| `restoreRevision`                      | The revision's payload | Works if the revision is valid             | Works if the revision is valid                                   |
| `publish`, `publish({ at })`           | The draft              | `DocumentStateError`: no draft             | `ContentValidationError`: invalid content never goes live        |
| `discardDraft`                         | Nothing                | Works; the payload stays as stored         | Drops the draft, or deletes the document if nothing is published |
| `unpublish`                            | Nothing                | Works; the stale payload becomes the draft | Works if published, keeping the draft; else `DocumentStateError` |
| `retire`, `restore`, `rename`          | Nothing                | Works                                      | Works                                                            |

The writes that validate nothing only move stored payloads around, so they return the document validated when it can be
and as stored when it cannot. Taking a broken page offline with `unpublish` or `retire` must not depend on it being
valid. The result of `unpublish` on a stale payload is an invalid draft, which then behaves like any other: `publish` refuses
it until a draft write or a restored revision repairs it.

### Restoring an old revision

Each revision records the version its payload was written under (`payloadVersion`), so `restoreRevision` brings it up
to date before validating it:

- **Known version behind the entry's:** `migrate(payloadVersion, payload)` runs, then the result is validated against
  the current schema. A `migrate` that throws passes its error on, and nothing is written.
- **Known version, current:** validated as stored.
- **Unknown version (`null`):** validated as stored, never migrated, because the store cannot tell which migration
  would apply. If it fails the schema, the call throws `DocumentStateError` ("revision predates version tracking") and
  nothing is written.

A migrated payload that still fails the schema throws `ContentValidationError`, like any draft write. The new
`restore_revision` revision holds the migrated payload at the current version.

The draft writes depend only on their own result, never on the published payload. `restoreRevision` works whatever state
the published column is in. `writeField`, `writeFields` and `arrayOp` edit the draft when there is one, so they work too. With no draft
they edit the published payload, so they cannot start from one that cannot be read: malformed JSON throws
`ContentValidationError`, and a `migrate` that throws on it propagates that error.

`migrate` must be pure and cheap: it runs on every read of a stale row until a draft write persists the result.

## Media

The package owns the media seam and the editor's side of it; the host owns storage, processing and garbage collection.
`MediaStore<V>` (in `src/types.ts`) is what the [media routes](http.md#media) call:

```ts
interface MediaStore<V = unknown> {
  accept?(field: MediaFieldRef, file: MediaFileInfo, context: WriteContext): Promise<void> | void;
  upload(
    body: ReadableStream<Uint8Array>,
    file: MediaFileInfo,
    field: MediaFieldRef,
    context: WriteContext & { signal: AbortSignal },
  ): Promise<MediaUploadAnswer<V>>;
  job?(job: string, field: MediaFieldRef): Promise<MediaJobState<V> | null>;
  cancelJob?(job: string, field: MediaFieldRef): Promise<void>;
  resolve(ids: readonly string[]): Promise<Map<string, ResolvedMedia<V>>>;
}

interface MediaFieldRef {
  key: string;
  path: string;
} // the field the upload is for
interface MediaFileInfo {
  filename: string;
  type: string;
  size: number | null;
} // size: the declared length
interface ResolvedMedia<V> {
  id: string;
  render: MediaRender;
  variants: V;
}
type MediaUploadAnswer<V> =
  { status: "ready"; media: ResolvedMedia<V> } | { status: "processing"; job: string; retryAfterMs?: number };
type MediaJobState<V> =
  | { status: "processing"; progress?: number; retryAfterMs?: number } // progress 0..1
  | { status: "ready"; media: ResolvedMedia<V> }
  | { status: "failed"; reason: string; message?: string };
```

- **Streaming.** `upload` gets the request body as a stream, already passed through the handlers' byte counter, so it
  never holds a whole file it doesn't want to. Spool it to disk, pipe it to object storage, or buffer it. When the
  stream errors (the counter cut it off, the connection dropped) or `signal` aborts, `upload` rejects and stores
  nothing. `upload` must read the stream to its end or cancel it. Cancelling is fine: it never cancels the request,
  it only tells the handlers the store stopped, and they read and throw away the rest (up to 64 MiB and 10 s) before
  the answer goes, so the browser sees the status (a busy `503`, a `415`). The store may answer first and go on reading
  (`processing`, with the body piped to a background job), getting every byte: the handlers never read while it may
  still pull. When `upload` rejects, or the byte counter refuses (even after the answer), the stream errors (a read
  still pending fails) and the rest is drained. Known limit: a store that answers and neither reads nor cancels leaves
  the browser waiting for the answer.
- **Processing later.** A store that processes synchronously answers `ready`. One that needs time (a video, a large
  HEIC) answers `processing` with a job id, and must then implement `job`. `job` answers `null` for an unknown job and
  for a job that belongs to another field (another key or path), and keeps answering a settled job the same for a
  while, so a late or repeated poll still reads it. `cancelJob` is optional; after it, the job reads `null` or
  `failed`, never `ready`.
- **Render and variants.** `variants` is the host's own shape (`{ w, key }[]`, a crop, a poster), typed by `V`. The
  package never reads it and never sends it: the handlers send only `id` and `render`. `render` is in HTML's own
  vocabulary, built by the host from its variants once, in its store:

  ```ts
  interface MediaRender {
    kind: "image" | "video";
    src: string; // shown at once: the preview and <img src>; for video, the fallback file
    srcset?: string; // <img srcset>; ignored for video
    sources?: { type: string; srcset: string }[]; // <picture><source type>, best first; video: one URL in srcset
    width: number; // intrinsic size, a positive integer
    height: number;
    poster?: string; // video
    filename?: string; // for the publish diff and the popover
  }
  ```

  For `kind: "video"`, each `sources` entry is one file: its `srcset` holds a single URL, which the chrome writes as
  `<source src>`. `src` is a video URL too; when the host's `<video>` has `<source>` children, the chrome writes
  `sources` in order and then `src` as a last `<source>` unless it is already listed. `poster` is optional: without it
  the browser shows the first frame, and the chrome warns once.

- **Batched resolve.** `resolve(ids)` answers a `Map`; an id it doesn't know is left out.
- **Refusing.** Throw `MediaRefusal(code, message, detail?)` from `accept` or `upload`: `too_large` (with
  `detail.limit`), `unsupported`, `invalid` or `busy` (with `detail.retryAfterMs`). The message reaches the editor.
  `accept` runs before the body is read, so refusing on the declared type or size there costs no upload.
- **Untrusted input.** `filename` and `type` come from the browser. A filename can hold path separators, `..` and
  control characters: never use it as a path. A type can claim anything, and an SVG can carry script: decide the type
  from the bytes, and never serve an uploaded SVG from your own origin as `image/svg+xml`.
- **Nothing is ever deleted by the package.** Media that ends up unreferenced (a cancelled upload that finished
  anyway, a given-up job, a replaced image, a removed list item) is the host's to collect.

The stored value of a `media` field is `{ id, alt }`, or `{ id, alt: "", decorative: true }` for an image screen
readers should skip. Alt text is content: drafted, published and revisioned with the page. The value never holds URLs
or variants, which can change without a content write. `mediaValue()` from `@yl/editor` is its zod schema; use
`mediaValue().nullable()` for a field that may be empty. It refuses `decorative: true` with alt text, and any other
key.

```ts
const pageSchema = z.object({ hero: mediaValue(), gallery: z.array(mediaValue()) });
```

### Running the media contract

`runMediaStoreContract` from `@yl/editor/contract` registers the `MediaStore` contract as vitest tests, as
`runContentStoreContract` does for content:

```ts
import { runMediaStoreContract } from "@yl/editor/contract";

runMediaStoreContract("s3 media", () => createS3MediaStore(testBucket()), {
  sample: { bytes: readFileSync("fixtures/dot.png"), type: "image/png", filename: "dot.png" },
  processesAsync: false, // true when upload answers processing: the job tests run then
  maxBytes: 40_000_000, // the store's own limit, when it has one: enables the limit tests
  count: () => testBucket().objectCount(), // optional: enables the "stores nothing" checks
});
```

It checks: the sample uploads (ready, or processing then ready through `job`) with a `render` that has a kind, a `src`
and a positive integer size; a size of `null` still uploads; an erroring body stream, an aborted signal and a signal aborted
mid-body all reject and store nothing; bytes that aren't a file it takes are refused with a `MediaRefusal`; a filename
with path separators is stored safely or refused; a body past `maxBytes` is `too_large`, and so is a declared size
past it in `accept`; `resolve` answers what was uploaded, leaves unknown ids out and answers no ids with an empty map;
and, for an asynchronous store, a job stays readable after ready, an unknown job and another field's job read `null`,
and `cancelJob` behaves as above. The package's own tests run it against a small in-memory test store
(`src/media-test-store.ts`), which the demo site uses too.

## Migrations

The SQLite schema lives in `migrations/`, applied in name order:

| File                                | What it does                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `0001_documents.sql`                | The `documents` and `revisions` tables, with JSON checks and indexes.                      |
| `0002_version_and_actor.sql`        | Adds `documents.version` (default 0) and `revisions.actor` (nullable).                     |
| `0003_payload_version.sql`          | Adds `documents.payload_version` (default 1), the registry version of the payload.         |
| `0004_lifecycle.sql`                | Adds `documents.scheduled_at`; rebuilds `revisions` to widen the `action` CHECK.           |
| `0005_revision_payload_version.sql` | Adds `revisions.payload_version` (nullable), the registry version of a revision's payload. |

Rows written before `0002` read as version 0; their first mutation takes them to 1.

Existing rows read as payload version 1.

`0004` rebuilds `revisions` (create, copy, drop, rename, recreate the index) because SQLite cannot alter a CHECK;
revision ids and data are preserved. A host on another database only needs to widen its action constraint.

`0005` backfills only what is certain. A revision whose document is at payload version 1 gets 1: any write at version 2
or later moves the document to 2, so all of its revisions were written at 1. Every other existing revision stays
`NULL` (unknown), and restoring it validates it as stored. A host on another database adds the nullable column and runs
the same backfill.

A host on another database translates these files into its own dialect (for example `TEXT` JSON columns become
`jsonb`, `json_valid` checks become type constraints) and keeps the same columns and meanings. The contract suite is
the test that the translation is faithful.
