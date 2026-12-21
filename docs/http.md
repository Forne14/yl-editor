# HTTP: content handlers and client

`@yl/editor/http` puts a `ContentStore` on the network behind an `Access` gate. It has no framework in it: the handlers
take a Web standard `Request` and return a `Response`, so they mount in anything that speaks the Fetch API.
`@yl/editor/client` is a small typed client that speaks the same wire contract, without zod, for the browser.

```ts
import { createContentHandlers } from "@yl/editor/http";

const handlers = createContentHandlers({
  store, // any ContentStore
  registry, // your SchemaRegistry
  access, // your Access: canEdit / canPublish verdicts
  locals: (request) => sessionFor(request), // resolve your session; the package never looks inside it
  actor: (locals) => (locals as Session | null)?.user.email, // recorded on revisions
  onChange: (event) => activityLog.record(event), // optional
});
```

| Option         | Default        | Meaning                                                                         |
| -------------- | -------------- | ------------------------------------------------------------------------------- |
| `store`        | required       | The `ContentStore` to expose.                                                   |
| `registry`     | required       | Used by `create` to turn a type into its collection.                            |
| `access`       | required       | `canEdit` and `canPublish`, called with whatever `locals` returns.              |
| `locals`       | required       | `(request) => session`. May be async.                                           |
| `actor`        | none           | `(locals) => string \| undefined`, passed to the store as `WriteContext.actor`. |
| `base`         | `/api/content` | Path prefix, matched against the request URL's pathname.                        |
| `sameOrigin`   | `true`         | Refuse requests whose `Origin` or `Sec-Fetch-Site` shows another site.          |
| `onChange`     | none           | Called after every successful write, after the response (errors are logged).    |
| `publishDue`   | none           | `{ authorize(locals) }` enables `POST publish-due`; see below.                  |
| `media`        | none           | `{ store, maxBytes }` enables the [media routes](#media).                       |
| `maxJsonBytes` | `1048576`      | Most bytes a JSON body may have; see [Body size](#body-size).                   |

`handlers.handle(request)` always resolves. `handlers.routes` lists every route as `{ method, name }`, one entry per
method, such as `{ method: "POST", name: "field" }`.

## Wire contract

All bodies are JSON. `{base}` is the configured base.

| Method | Path                        | Body                                     | Success                                            |
| ------ | --------------------------- | ---------------------------------------- | -------------------------------------------------- |
| GET    | `{base}/documents?keys=a,b` | none                                     | `200 { documents: { [key]: summary } }`            |
| GET    | `{base}/document?key=k`     | none                                     | `200 { document, published }`                      |
| GET    | `{base}/revisions?key=k`    | none                                     | `200 { revisions: [revision] }`                    |
| POST   | `{base}/field`              | `{ key, path, value, expectedVersion? }` | `200 { document }`                                 |
| POST   | `{base}/fields`             | `{ key, entries, expectedVersion? }`     | `200 { document }`                                 |
| POST   | `{base}/array`              | `{ key, path, op, expectedVersion? }`    | `200 { document }`                                 |
| POST   | `{base}/publish`            | `{ key, at?, expectedVersion? }`         | `200 { document }`                                 |
| POST   | `{base}/publish-paths`      | `{ key, entries, expectedVersion? }`     | `200 { document }`                                 |
| POST   | `{base}/publish-check`      | `{ key }`                                | `200 { ready, issues? }`                           |
| POST   | `{base}/unpublish`          | `{ key, expectedVersion? }`              | `200 { document }`                                 |
| POST   | `{base}/restore-revision`   | `{ key, revisionId, expectedVersion? }`  | `200 { document }`                                 |
| POST   | `{base}/publish-due`        | `{}`                                     | `200 { documents: [document], failed: [failure] }` |
| POST   | `{base}/discard`            | `{ key, expectedVersion? }`              | `200 { document }` or `200 { document: null }`     |
| POST   | `{base}/retire`             | `{ key, expectedVersion? }`              | `200 { document }`                                 |
| POST   | `{base}/restore`            | `{ key, expectedVersion? }`              | `200 { document }`                                 |
| POST   | `{base}/rename`             | `{ key, slug, expectedVersion? }`        | `200 { document }`                                 |
| POST   | `{base}/create`             | `{ type, slug, payload }`                | `201 { document }`                                 |

- `fields` writes several paths into the draft in one step, validated once (`store.writeFields`, see
  [store.md](store.md#writefields)). It is mounted only when the store has `writeFields`, which is optional until 3.0.
  Without it, `POST fields` is `404 route_not_found`, with one `console.warn` per handler. `entries` is 1 to 100 items
  (none or more is `400 bad_request`), each `{ path, value }`. `value` is required: a missing one is `400 bad_request`
  and `null` is a value. As with `field`, the store checks the paths (`400 path`). The route checks `canEdit` once, for
  the document, and notifies `onChange` once with `action: "field"`. `ContentClient.writeFields` sends one request,
  never splits it, and rejects an entry whose `value` is `undefined` with a `TypeError` before sending.
- Upgrading with the SQLite store mounts `fields` with no opt-in. A host that wraps `writeField` on its store (to
  sanitise, audit or check paths) must wrap `writeFields` too, or leave it out of the store it passes.
- `publish-paths` puts some values live without publishing the rest of the draft (`store.publishPaths`, see
  [store.md](store.md#publishpaths)). `entries` is 1 to 100 items (`MAX_PUBLISH_PATHS`; none or more is `400 bad_request`),
  each `{ path, value? }`: with `value` that value goes live (and into the draft), without it the draft's value at `path`
  does. Paths are not parsed by the route: like `field`, the store checks them (`400 path`). It answers the published
  document, as `publish` does, never draft content, and notifies `onChange` with `action: "publish"` and that same
  document, so a host's cache rebuild still runs and serves only what went live. A
  never-published document, or an entry without `value` and no draft, is `409 state`. JSON cannot carry `undefined`,
  so `ContentClient.publishPaths` rejects an entry whose `value` key holds `undefined` with a `TypeError` before
  sending: on the wire it would read as "take the draft's value".
- `publish`, `publish-paths` and `publish-due` refuse a payload that fails the entry's `publishSchema`
  ([store.md](store.md#publish-only-rules-publishschema)) with `422 validation`, `issues`, and `rule: "publish"` in
  the error envelope, so a client can tell "not ready to go live" from "not valid to store". On `publish` with an
  `expectedVersion` matching the stored draft, each issue also carries `field`, as in `publish-check`; without one the
  draft may have moved before the store read it, so issues carry `path` only. `publish-paths` never names `field` (its
  payload mixes draft and published content).
- `publish-check` asks whether the document's draft view would pass its publish rule, without writing:
  `{ ready: true }` or `{ ready: false, issues: [{ path, field, message }] }`, `path` the zod issue path (an array, as in
  a `422`'s `issues`), `field` the same path as a [path](paths.md) string in keyed form wherever a step lands on an
  item with a `_key` (`team[_key=a].photo`), so a client can find the field without the payload, and `message` the
  host's zod message. A draft that fails its own schema answers
  `ready: false` with those issues; with no draft, the published payload is checked. `ready` speaks for the rules only (the
  draft schema and `publishSchema`), not for the document's state: a document with no draft, or a retired one, can
  answer `ready: true` and still be refused by `publish` with `409 state`. It needs `canEdit` or
  `canPublish` on the document (both denied is `403` with the `canPublish` reason). An unknown key is
  `404 not_found`. One key per request.
- A `publish-due` `failed` entry refused by the publish rule carries `rule: "publish"`: its schedule was cleared and it
  is not retried ([store.md](store.md#when-a-due-document-fails)).
- `op` is `{ kind: "insert", index, value }`, `{ kind: "move", from, to }` or `{ kind: "remove", index }`.
- `document` is the `StoredDocument` as JSON:
  `{ id, key, type, slug, payload, isDraft, publishedAt, draftUpdatedAt, previousSlugs, retiredAt, version, scheduledAt }`.
- `document` reads one document with the same view as `documents` (draft, retired included), whole, payload and all.
  An unknown key is `404 not_found`. `published` beside it is the payload published now, as one of three states:
  `{ state: "none" }` when the document has none (never published, or unpublished), `{ state: "ok", payload }`, or
  `{ state: "unreadable", text }`. A retired document keeps its published payload, so it reports that payload, even
  though public reads hide it.
- A payload that fails the current schema does not fail `document` when it is the published one: it comes back as
  stored in `published` (state `ok`), and also as `document` (with `isDraft: false`) when there is no draft. A draft that
  fails its schema is still `422 validation`, after the `canEdit` verdict, so that a publish sheet reports it instead
  of comparing against it. See [Repairing a document](#repairing-a-document).
- `published` is `none` only when nothing is published. A published column the store cannot read (unparseable JSON)
  is `{ state: "unreadable", text }`, with its stored text, so a client never reads it as a first publish. With no
  draft, `document.payload` is that same text. The handlers tell it apart by the store's validated read failing and the
  stored value being a string; payloads are parsed JSON and schemas are objects. A stored JSON `null` is
  `{ state: "ok", payload: null }`. A `migrate` that throws on a payload does not fail `document` either: as `document`,
  that payload comes back as stored, unmigrated. As `published`, it is `{ state: "unreadable", text }`, with `text` the
  stored payload as JSON: it is not in the current shape, so a publish sheet must not compare a draft against it. `published` is `ok` only when the store's validated read produced it.
- A `documents` summary is `{ key, type, version, isDraft, draftUpdatedAt, publishedAt, access: { edit, publish } }`.
  Unknown keys are left out, and so are keys the caller can neither edit nor publish unless the document is live
  (published and not retired): the answer is the same as for a key that does not exist, so it tells such a caller
  nothing about a draft, an unpublished or a retired document. A live document is public anyway, so it keeps its
  summary with `access: { edit: false, publish: false }`, and the chrome can say why its fields are locked. Keys are deduped, and more than 100
  distinct keys is a `400 bad_request`. Reads use the draft view and include retired documents, because the editor
  needs to see what it is editing.
- A payload that fails the current schema does not fail `documents`: summaries read no payload, so a stale published
  payload or an invalid draft is summarised like any other document and its verdicts are asked as usual.
- A revision is `{ id, action, slug, payload, actor, createdAt, payloadVersion }`. `payloadVersion` is the schema version its payload was written under, or `null` when unknown (a row from before migration 0005); `payload` is returned as stored, never migrated.
- `discard` returns `null` when nothing was published (never published, or unpublished), so discarding its draft
  removed the document and its revisions. Deleting a document that has revisions also needs `canPublish`
  (see [Gating](#gating)).
- `publish` with `at` (an ISO 8601 datetime with `Z` or an offset, such as `2030-01-01T09:00:00+02:00`) does not publish:
  it validates the draft and sets `scheduledAt`, and `publish-due` promotes it later. Anything else in `at` is a
  `400 bad_request`. The change it fires is `schedule`, carrying the draft; `publish-due` fires `publish` when it comes due.
- `unpublish` takes a published document back to draft-only without retiring it. The published payload becomes the
  draft unless a draft already exists. A document that was never published is a `409 state`.
- `restore-revision` copies the payload of revision `revisionId` (an `id` from `revisions`) into the draft; the
  published payload is untouched. A revision that does not exist, or belongs to another document, is `404 not_found`.
- `publish-due` publishes every scheduled draft whose `scheduledAt` is at or before the store's clock, and returns
  them in the order they were due, possibly `[]`. The body is `{}`. The request cannot move the cutoff: a `now` field,
  like any field a body schema does not name, is dropped without an error, so an older client that still sends one gets
  the store's clock. A document that cannot be published stays scheduled and appears in `failed` as
  `{ key, code, message }`, with the code and message the [error table](#errors) gives it, so an unexpected error is
  logged and reads `internal`, "Internal error". The status is `200` whatever `failed` holds, so a scheduler should
  read it. A database-wide failure stops the run: the document it hit and every document not reached appear as
  `internal` entries and stay scheduled, so `failed` lists everything due that did not publish.
- Pass `expectedVersion` on `field`, `fields`, `array`, `publish`, `unpublish`, `restore-revision`, `discard`, `retire`,
  `restore` and `rename` to get optimistic concurrency: a stale version is a `conflict`, and nothing is written.
- Every body schema drops fields it does not name instead of refusing them.

`@yl/editor/http` exports the zod schemas for every body and query (`FieldRequestSchema`, `ArrayRequestSchema`,
`KeyRequestSchema`, `PublishRequestSchema`, `UnpublishRequestSchema`, `DiscardRequestSchema`,
`RestoreRevisionRequestSchema`, `PublishDueRequestSchema`, `PublishCheckRequestSchema`, `RenameRequestSchema`, `CreateRequestSchema`,
`DocumentsQuerySchema`, `DocumentQuerySchema`, `RevisionsQuerySchema`, and for media `MediaFieldQuerySchema`,
`MediaJobQuerySchema`, `MediaQuerySchema`), the request types parsed from the bodies (`FieldRequest`, `ArrayRequest`,
`KeyRequest`, `PublishRequest`, `UnpublishRequest`, `DiscardRequest`, `RestoreRevisionRequest`, `PublishDueRequest`,
`RenameRequest`, `CreateRequest`), and `ErrorCode` and `ErrorEnvelope`.

`@yl/editor/client` exports the plain types of the wire, so a client of your own can share them without zod:
`WireDocument`, `DocumentSummary`, `DocumentsResponse`, `DocumentResponse` (`{ document }`, the POST routes),
`DocumentForPublishResponse` (`{ document, published }`, `GET document`), `WirePublished`, `DiscardResponse`,
`WireRevision`, `RevisionsResponse`, `WireArrayOp`, `PublishDueResponse`, `PublishDueFailure`, `PublishCheckResponse`,
`PublishCheckIssue`, `ErrorCode`,
`ErrorEnvelope`, `WireMediaField`, `WireMedia`, `WireMediaRender`, `MediaUploadReadyResponse`,
`MediaUploadProcessingResponse`, `MediaUploadResult`, `MediaJobResponse` and `MediaResolveResponse`, with the
`UPLOAD_FILENAME_HEADER` and `MAX_MEDIA_IDS` constants and the `isErrorEnvelope`, `parseRetryAfter` and `mediaFilename`
helpers.

Inside the package the contract is split in two. `wire-types.ts` holds the types, the header constants, the
code-to-status map and the `isErrorEnvelope` guard, and imports nothing. `wire.ts` holds the zod schemas and re-exports
everything from `wire-types.ts`. The `@yl/editor/client` entry imports only the client and `wire-types.ts`, so a browser
bundle that uses it carries neither zod nor the core; a test walks every file the entry reaches and checks this. `WireDocument`, `WireArrayOp`, `WireMediaRender` and `WireMediaField`
mirror `StoredDocument`, `ArrayOp`, `MediaRender` and `MediaFieldRef`, and a compile-time check in `wire.ts` fails the
build if they drift apart.

## Gating

| Route                                          | Verdict                                                                               | Document the verdict is about                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `documents`                                    | `canEdit` or `canPublish`                                                             | Each listed document; `access.edit` and `access.publish` report |
| `document`, `revisions`                        | `canEdit`                                                                             | The stored row                                                  |
| `field`, `fields`, `array`, `restore-revision` | `canEdit`                                                                             | The stored row                                                  |
| `discard`                                      | `canEdit`; also `canPublish` when it would delete a document with history (see below) | The stored row                                                  |
| `publish`, `unpublish`, `retire`, `restore`    | `canPublish`                                                                          | The stored row                                                  |
| `publish-paths`                                | `canPublish`; also `canEdit` when any entry carries a `value`                         | The stored row                                                  |
| `rename`                                       | `canPublish`                                                                          | The stored row of the source key only                           |
| `create`                                       | `canEdit`                                                                             | `{ type, key: "<collection>/<slug>" }` from the body            |
| `publish-due`                                  | `publishDue.authorize`                                                                | None: it acts on whatever is due                                |
| `media`, `media-job` (every method)            | `canEdit`                                                                             | The stored row of the query's `key`                             |

The stored row is read with `{ draft: true, includeRetired: true, unvalidated: true }`, so its `type` comes from the
database rather than from the request, and neither the verdict nor the `403` depends on whether its payload is valid. A
key that does not exist is `404` before any verdict is asked for. `create` looks its type up in the
registry and answers `422 validation` "Unknown document type" when it is not there, then checks the slug (lower-case
words joined by hyphens, the rule the SQLite store applies) and answers `400 slug` before asking `canEdit`, so
`access` only ever sees a key the store would take.

Known limit: on the routes that name one document, a key that does not exist is `404` and one the caller may not use
is `403`, so a caller can learn that a key exists. `documents` does not tell them apart: it leaves both out.

`discard` on a document with nothing published deletes it, and its revisions with it. Nothing published means what the
store deletes on: the published view (`{ draft: false, includeRetired: true, unvalidated: true }`) reads `null`. A row
with `publishedAt` set and no published payload counts, and a published view the store cannot read counts as a delete
too. When the stored row has
revisions (it was published, then unpublished; or retired, then restored), deleting history is a publisher's call, so
`discard` asks `canPublish` after `canEdit` and answers `403 forbidden` with that verdict's reason when it is denied;
the row and its revisions stay as they were. A document never published and with no revisions needs `canEdit` only, and
so does one with a live version, whose discard only drops the draft. The verdicts answer for the row as read, so the
discard is pinned to that row's version: a write landing between the read and the discard, or an `expectedVersion` that
already differs from it, is a `409 conflict` and nothing is written. Without `expectedVersion` that is the only
conflict a discard can get.

The history check reads the document's revisions with the store's `revisions`. When that read fails (a revision whose
payload the store cannot parse), the document counts as having history: `canPublish` decides, and the discard is never a
`500`. Known limit: the check loads the document's whole history to learn whether it has any; the store has no count
method.

`rename` asks `canPublish` about the document under its current key, and about nothing else. The new key is the same
document under another slug, so no verdict is asked about it. An `Access` that grants by key prefix or by slug should
take that into account: whoever may publish a document may move it to any free slug in its collection.

`documents` lists a document the caller may edit or publish. A verdict that denies is reported as `false` in
`access`, so an editing interface can grey out what the caller may not do. A document the caller can neither edit nor
publish is left out unless it is live: its published view (`get(key, { unvalidated: true })`) reads a document, which
a visitor sees anyway. `publishedAt` alone does not make it live. When a verdict denies on any other route, its `reason` becomes the error `message`.

`restore-revision` needs only `canEdit` because it writes the draft, never the published payload. Scheduling with
`publish { at }` needs `canPublish`, like publishing now.

### Repairing a document

A document whose published payload or draft fails the current schema stays reachable, so an editor can repair it. Denied
callers get a plain `403` either way, with no payload or issues.

| Route                            | Stale published payload, no draft                 | Invalid draft                                        |
| -------------------------------- | ------------------------------------------------- | ---------------------------------------------------- |
| `GET documents`, `GET revisions` | `200`                                             | `200`                                                |
| `GET document`                   | `200`, served as stored                           | `422 validation`                                     |
| `field`, `fields`, `array`       | `200` if the result is valid, else `422` + issues | `200` if the result is valid, else `422` + issues    |
| `restore-revision`               | `200` if the revision is valid, else `422`        | `200` if the revision is valid, else `422`           |
| `discard`                        | `200`; the payload stays as stored                | `200`; the published document, or `null` if none     |
| `unpublish`                      | `200`; the payload becomes an invalid draft       | `200`, keeping the draft; `409 state` if unpublished |
| `retire`, `restore`, `rename`    | `200`                                             | `200`                                                |
| `publish`, `publish { at }`      | `409 state`: no draft                             | `422 validation`: never goes live                    |

The routes that answer `200` without validating only move stored payloads, so their `document` can carry a payload that
fails its schema. docs/store.md explains why. A `conflict` on such a document still carries `current`, as stored, to a
caller `canEdit` allows.

A published payload that cannot be read at all (malformed JSON, or a `migrate` that throws on it) behaves like a stale
one for `GET document` and `restore-revision`, and for `field`, `fields` and `array` over a draft. It stays as stored through those
writes. With no draft there is nothing to edit: `field`, `fields` and `array` answer `422` on malformed JSON and `500 internal` when
`migrate` throws. `restore-revision` works for a revision at the current version, or one that `migrate` can carry
forward. A revision behind the current version runs the same `migrate` (#86, restore migrates old revisions), so when
`migrate` throws on that version's payloads, restoring it answers `500 internal` too. The fix is a `migrate` that
handles the payload, deployed by the host.

### `publish-due` and its `authorize` option

`publish-due` publishes across every document at once, so there is no stored row to ask `canPublish` about. It is off
unless the host passes `publishDue`:

```ts
createContentHandlers({
  // ...
  publishDue: {
    // (locals: unknown) => AccessVerdict | Promise<AccessVerdict>
    authorize: (locals) =>
      (locals as Session | null)?.isCron ? { allowed: true } : { allowed: false, reason: "Cron only" },
  },
});
```

Without the option every call is `403 forbidden` ("publish-due is not enabled"), before the body is read. With it,
`authorize` gets whatever `locals` returned; a denying verdict is `403` with its reason. A scheduler that already has a
store at hand can call `store.publishDue()` directly instead and skip HTTP. See [Host
responsibilities](#host-responsibilities) for how to gate it with a secret.

## Media

With `media: { store, maxBytes }` (a [`MediaStore`](store.md#media) and a byte limit), four routes join the others,
behind the same base, guard, `locals`, access and error envelope. Without the option they are
`404 route_not_found`, and the first request to one logs a `console.warn` naming the option.

```ts
createContentHandlers({ store, registry, access, locals, media: { store: mediaStore, maxBytes: 40_000_000 } });
```

| Method | Path                                  | Body                                                                                       | Success                                                                                                                            |
| ------ | ------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `{base}/media?key=k&path=p`           | The raw file; `Content-Type` its type, `Content-Length`, `X-Upload-Filename` (URI-encoded) | `201 { media: { id, render } }` or `202 { job, retryAfterMs? }`                                                                    |
| GET    | `{base}/media-job?key=k&path=p&job=j` | none                                                                                       | `200 { status: "processing", progress?, retryAfterMs? }`, `{ status: "ready", media }` or `{ status: "failed", reason, message? }` |
| DELETE | `{base}/media-job?key=k&path=p&job=j` | none                                                                                       | `204`                                                                                                                              |
| GET    | `{base}/media?key=k&id=a&id=b`        | none                                                                                       | `200 { media: { [id]: render } }`                                                                                                  |

Every one is gated by `canEdit` on the stored row of `key`, the document the field is in: whoever may edit the page
may put an image in it. A key that does not exist is `404 not_found`, as elsewhere. `path` is passed to the store, not
checked against the schema; the field write that follows is. A media id is not a secret, but `GET media` still asks
for a key so the same verdict applies. `media` and `media-job` each take two methods; any other method is `405` with
both in `Allow`.

- `POST media` checks, in order: the query, the verdict, `X-Upload-Filename` (URI-decoding that fails is
  `400 bad_request`; a missing or blank name becomes `image.<ext from type>`, `image` when the type is unknown, and a
  name past 200 characters is cut, keeping its extension; it is still untrusted), a declared `Content-Length` past `maxBytes` (`413 too_large`), then `store.accept`. All of that
  is decided before a byte of the body is read. Once the caller passed the `canEdit` gate, the request body is read only through one reader, and the
  handler drains the rest whenever the store isn't consuming it: before `store.upload` is called, after it rejects,
  after the store cancels its stream (whether it then answers or rejects), and when the counter refuses, even after
  the answer. The store's cancel never cancels the request. Before an answer the drain is awaited, so the answer goes
  after it; it runs once per request and stops at 64 MiB in all and after 10 s. The handler never reads while the
  store may still pull (it answered and hasn't cancelled), so a store may answer first and keep reading. Known limit:
  one that answers and neither reads nor cancels leaves the browser waiting. Browsers otherwise report an early answer on an upload still in
  flight as a network error, and lose the status. A body declared past 64 MiB, or still coming after 10 s, is
  cancelled, so that browser sees a network error. A failed gate or a bad query answers at once and reads nothing. The body then reaches `store.upload` through a byte counter that errors
  the stream past `maxBytes`, past the declared length, or short of it, and aborts the store's `signal`; the
  counter's verdict is the answer even when the store swallows the stream error. With no `Content-Length`, `size` is
  `null` and the counter alone enforces. A file of exactly `maxBytes` goes through. The type passed on is
  `Content-Type` without parameters, lower-cased (`""` when absent).
- `GET media-job` asks `store.job`. An unknown job, another field's job, or a store without `job` is
  `404 job_not_found`, which is not the `not_found` of a missing document.
- `DELETE media-job` calls `store.cancelJob` when the store has it and answers `204` either way: nothing to cancel is
  not an error.
- `GET media` takes repeated `id` params, not a comma list. They are deduped; more than 100 is `400 bad_request`; none
  answers `{ media: {} }` without asking the store. Ids the store doesn't know are left out, as are ids it answers that
  nobody asked for. An id such as `__proto__` is an ordinary key.
- Only `id` and the render's own keys (`kind`, `src`, `srcset`, `sources`, `width`, `height`, `poster`, `filename`)
  leave the server. `variants`, and anything else a store puts in `render`, never do.
- A `sources` entry with an empty `type` or `srcset` is dropped; the other entries are kept. For a video render each
  entry's `srcset` is one URL (`docs/store.md` → Media); the chrome skips one holding several, with a warning.
- A render that breaks its shape (a `kind` other than `"image"` or `"video"`, a `src` that is not a string or is blank,
  a `width` or `height` that is not a positive integer, or a wrong `srcset`, `sources`, `poster` or `filename`) is never sent.
  `GET media` leaves that id out, like an unknown one; `POST media` and `GET media-job` answer `500 internal` instead
  of a ready answer. The first one logs a `console.warn` per handlers instance.
- `onChange` is not fired: an upload changes no content. The field write that follows fires `field` as usual.

A `MediaRefusal` from the store maps to `too_large` 413 (with `limit` in the envelope when the refusal has one),
`unsupported` 415, `invalid` → `bad_request` 400 with the store's message, or `busy` 503 with a `Retry-After` header in
whole seconds (rounded up; 5 seconds when the refusal names no wait).

Numbers a store provides are checked before they go out: a `retryAfterMs` (on a refusal, a `202` or a job state) or a
`limit` that is not finite and positive is treated as absent, and a job's `progress` is clamped to 0..1, or left out
when it is not a finite number. A request whose signal has already aborted when the upload starts hands the store an
aborted `signal`.

Mounting is unchanged, except that an upload's body must reach the handlers as a stream: a server that buffers request
bodies with a cap of its own (the demo's 1 MB for JSON, a serverless platform's 4.5 MB) refuses large files before
the handlers see them. The demo site streams `POST media` and buffers everything else.

## The CSRF and same-origin guard

Hosts usually authenticate these routes with a session cookie, and a browser attaches cookies to any request to your
origin, including one a hostile page triggers. Two checks stop that:

1. **Every request must carry `X-Requested-With: yl-editor`.** An HTML form cannot set a custom header, and `fetch`
   from another origin cannot set one without the browser first sending a CORS preflight, which these handlers never
   approve. A request without the header is refused `403 forbidden`.
2. **With `sameOrigin` on (the default)**, a request whose `Sec-Fetch-Site` is `cross-site`, or whose `Origin` differs
   from the request URL's origin, is refused `403 forbidden`. This is a second line in case a CORS policy elsewhere in
   the host is looser than it should be.

The `Origin` check compares against `new URL(request.url).origin`. Behind a proxy that rewrites the host or the scheme,
make sure the `Request` your framework hands over carries the public URL, or turn `sameOrigin` off and rely on the
header and your proxy. Clients that are not browsers simply send the header.

Route and method are checked first, so an unknown path is `404` and a wrong method is `405` regardless of headers.

## Body size

Every JSON body, `publish-due` included, is capped at `maxJsonBytes` (default 1 MiB, 1048576 bytes) before it is
parsed. A declared `Content-Length` past the cap is `413 too_large` before a byte is read. Otherwise the body is read
through a counter, and the read stops at the first chunk that crosses the cap: the rest is cancelled and the answer is
`413 too_large`. A body with no `Content-Length`, or one that understates it, is counted the same way. The envelope
carries the cap as `limit`. A body of exactly the cap is read. Building the handlers with a `maxJsonBytes` that is not a
positive integer throws a `RangeError`.

Uploads are not JSON: `POST media` is capped by `media.maxBytes` alone (see [Media](#media)).

The cap protects the handlers, not your server: cap request bodies in the server or proxy in front of them too (see
[Host responsibilities](#host-responsibilities)).

## Errors

Every failure has the same shape:

```json
{ "error": { "code": "conflict", "message": "…", "issues": [], "current": {} } }
```

| Code                 | Status | When                                                                                                                          |
| -------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `forbidden`          | 403    | Missing header, cross-site request, or a denying verdict (reason in message)                                                  |
| `not_found`          | 404    | Unknown key                                                                                                                   |
| `route_not_found`    | 404    | Unknown route (the media routes when the `media` option is off)                                                               |
| `job_not_found`      | 404    | `media-job` for a job the store doesn't know, or another field's                                                              |
| `too_large`          | 413    | A JSON body past `maxJsonBytes`, an upload past `maxBytes` or the store's limit; `limit` when known                           |
| `unsupported`        | 415    | A file type the store doesn't take                                                                                            |
| `busy`               | 503    | The media store is busy; `Retry-After` header                                                                                 |
| `conflict`           | 409    | Stale `expectedVersion`; `current` holds the document as it is now, for a caller with `canEdit`                               |
| `validation`         | 422    | The payload fails its schema, or `create` names an unknown type; `issues`; `rule: "publish"` when the publish rule refused it |
| `path`               | 400    | A path the store cannot follow                                                                                                |
| `state`              | 409    | A lifecycle step that does not apply, such as retiring a retired document                                                     |
| `slug`               | 400    | A slug that is not lower-case words joined by hyphens                                                                         |
| `bad_request`        | 400    | Body that is not JSON, or fails the request schema (`issues`)                                                                 |
| `method_not_allowed` | 405    | A method the route does not take; `Allow` header lists the ones it does                                                       |
| `internal`           | 500    | Anything else. The message is always "Internal error"                                                                         |

A wrong method answers `405 method_not_allowed` with an `Allow` header. An unexpected error is logged with
`console.error` and never reaches the response, so a database message cannot leak a path or a query.

`current` on a conflict is the draft view of the document, so the client can offer to take the other person's version
or to reapply its own change on top with the new `version`. It is what `GET document` serves, so it is sent only when
`canEdit` allows the caller on that document: the routes gated by `canPublish` alone (`publish`, `unpublish`, `retire`,
`restore`, `rename`) ask it while answering the conflict. A caller it denies, or a verdict that throws, gets the `409`
without `current`; so does a conflict whose document can no longer be read. Clients must handle a conflict without
it.

## `onChange`: the activity-log seam

After every successful write the handlers call `onChange` with:

```ts
{ action: "create" | "field" | "array" | "publish" | "schedule" | "unpublish" | "discard" | "retire" | "restore" | "rename"
    | "restore_revision";
  key: string; document: StoredDocument | null; actor?: string }
```

`key` is the key the request named (for `rename`, the old key; `document.key` is the new one). `publish` with `at`
fires `schedule` with the scheduled draft (nothing went live, so it never fires `publish`), `fields` fires one `field`, `publish-paths` fires `publish` with the published document, and `publish-due` fires one `publish` per document it
published. Reads never fire it,
and neither do refused or failed writes. It runs after the response is built and is not awaited on the response path; its errors are logged with
`console.error`, not returned. The write's response is unchanged: the change has already happened, and a broken activity log must not tell the editor it
failed.

## Host responsibilities

The handlers check what they can see in a `Request`. The rest is the host's, and a site that skips it is open to the
attacks these checks assume are closed.

- **Session cookie.** Set the session cookie `SameSite=Lax` (or `Strict`), `Secure` and `HttpOnly`. The
  `X-Requested-With` header and the same-origin check stop cross-site writes; the cookie flags stop the session from
  leaking or riding along in the first place.
- **No CORS on `{base}/*`.** Never answer a CORS preflight for these routes, and never add
  `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials` to their responses, not even from a site-wide
  middleware. The `X-Requested-With` guard works only because a cross-origin page cannot get a preflight approved.
- **The public origin in `request.url`.** The same-origin check compares `Origin` with `new URL(request.url).origin`.
  Behind a proxy, the `Request` must carry the public scheme and host (see [the guard](#the-csrf-and-same-origin-guard)).
  Check the `Host` header against an allow-list of your own hostnames before the handlers run: a DNS rebinding page
  reaches your server with its own hostname in `Host`, and its `Origin` then matches a URL built from that header.
- **Body caps at the server.** `maxJsonBytes` and `media.maxBytes` stop the handlers from holding a large body, but the
  server or proxy in front of them should refuse an oversized request before it reaches your code, and time out a
  body that trickles in. Stream `POST media` (see [Media](#media)) and buffer the rest under a cap of your own.
- **A secret for `publish-due`.** A cron job has no session. Give it a long random secret in a header, and have
  `publishDue.authorize` (or `locals`) compare it with a constant-time comparison, such as Node's
  `crypto.timingSafeEqual` over equal-length buffers, never `===`. Keep the secret out of URLs and logs.
- **What a schedule publishes.** A scheduled document publishes its draft as it is when `publish-due` runs, not as it
  was when someone scheduled it. Any draft edit (`field`, `fields`, `array`, `restore-revision`) clears the schedule, so an edit
  made after scheduling never goes live without someone with publish rights scheduling or publishing again. Tell your
  editors, and run `publish-due` often enough for the times they pick.
- **Sanitise rich text when you render it.** A public read serves the stored payload even when it fails the current
  schema (a stale payload, a hand edit in the database, an older version of the sanitiser). Run `sanitizeRichText`
  on every rich-text value you render as HTML (`set:html`, `innerHTML`, `{@html}`), with the field's headings, rather
  than trusting that the store holds clean HTML.
- **Uploaded media.** Decide a file's type from its bytes, never from `Content-Type` or the filename. Never serve an
  uploaded SVG, HTML or XML file from your own origin (serve it from another origin, as an attachment, or not at all),
  and send `X-Content-Type-Options: nosniff` with every media response.
- **Content Security Policy.** The chrome needs no `unsafe-inline` for scripts or styles: it sets no inline `style=`
  attributes and runs no inline scripts. Keep your policy strict. Media previews need `img-src blob:` (see
  docs/chrome.md → Media fields).

## Mounting

The handlers own everything under `base`, so mount them on a catch-all route at that prefix.

Astro, in `src/pages/api/content/[...route].ts`:

```ts
import type { APIRoute } from "astro";
import { handlers } from "../../../lib/content-handlers";

export const prerender = false;
export const ALL: APIRoute = ({ request }) => handlers.handle(request);
```

Astro resolves the session in middleware and puts it on `context.locals`, which the handlers cannot see from the
`Request` alone. Either keep it in a `WeakMap<Request, …>` from the middleware, as the SvelteKit sketch below does, or
build the handlers inside the route with `locals: () => context.locals`; construction is cheap.

SvelteKit, in `src/hooks.server.ts`:

```ts
import type { Handle } from "@sveltejs/kit";
import { createContentHandlers } from "@yl/editor/http";

const sessions = new WeakMap<Request, App.Locals>();
const handlers = createContentHandlers({ store, registry, access, locals: (request) => sessions.get(request) });

export const handle: Handle = async ({ event, resolve }) => {
  if (event.url.pathname.startsWith("/api/content/")) {
    sessions.set(event.request, event.locals);
    return handlers.handle(event.request);
  }
  return resolve(event);
};
```

Anything else that hands you a `Request` works the same way: a Node server through an adapter, Bun, Deno, or a worker.

## Client

```ts
import { createContentClient, ContentRequestError } from "@yl/editor/client";

const content = createContentClient(); // base "/api/content", global fetch

const summaries = await content.documents(["pages/home", "pages/about"]);
try {
  await content.field("pages/home", "hero.title", "Hello", { expectedVersion: summaries["pages/home"]?.version });
} catch (error) {
  // `current` is absent when the caller may not edit the document.
  if (error instanceof ContentRequestError && error.code === "conflict" && error.current) showTheirs(error.current);
  else throw error;
}
```

| Method                                                         | Returns                        |
| -------------------------------------------------------------- | ------------------------------ |
| `documents(keys)`                                              | `Record<key, DocumentSummary>` |
| `document(key)`                                                | `WireDocument`                 |
| `documentForPublish(key)`                                      | `DocumentForPublishResponse`   |
| `field(key, path, value, { expectedVersion? }?)`               | `WireDocument`                 |
| `writeFields(key, entries, { expectedVersion? }?)`             | `WireDocument`                 |
| `array(key, path, op, { expectedVersion? }?)`                  | `WireDocument`                 |
| `publish(key, { at?, expectedVersion? }?)`                     | `WireDocument`                 |
| `publishPaths(key, entries, { expectedVersion? }?)`            | `WireDocument`                 |
| `publishCheck(key, { signal? }?)`                              | `PublishCheckResponse`         |
| `unpublish(key, { expectedVersion? }?)`                        | `WireDocument`                 |
| `restoreRevision(key, revisionId, { expectedVersion? }?)`      | `WireDocument`                 |
| `publishDue()`                                                 | `{ documents, failed }`        |
| `discard(key, { expectedVersion? }?)`                          | `WireDocument \| null`         |
| `retire(key, { expectedVersion? }?)`                           | `WireDocument`                 |
| `restore(key, { expectedVersion? }?)`                          | `WireDocument`                 |
| `rename(key, slug, { expectedVersion? }?)`                     | `WireDocument`                 |
| `revisions(key)`                                               | `WireRevision[]`               |
| `create(type, slug, payload)`                                  | `WireDocument`                 |
| `uploadMedia(field, file, { onProgress?, onSent?, signal? }?)` | `MediaUploadResult`            |
| `mediaJob(field, job, { signal? }?)`                           | `MediaJobResponse`             |
| `cancelMediaJob(field, job, { signal? }?)`                     | `void`                         |
| `media(key, ids, { signal? }?)`                                | `Map<id, WireMediaRender>`     |

The client sends `X-Requested-With: yl-editor` and `credentials: "same-origin"` on every request. Any non-2xx response
throws a `ContentRequestError` with `status`, `code`, `message`, and `issues`, `rule` or `current` when the server sent them; a
response that is not an error envelope (a proxy's 502 page, say) throws with code `internal`. `documents([])` returns
`{}` without a request. `documentForPublish(key)` makes the same request as `document(key)` and also returns
`published`, for showing what a publish would change. Every write takes `expectedVersion` the same way, in an options
object last (`WriteOptions`; `publish` adds `at`, as `PublishOptions`); leave it out and the body carries none.
`publishDue()` sends `{}`: the store's clock decides what is due.

The media methods take `field` as `{ key, path }`.

- `uploadMedia` sends the `File` itself as the body of an `XMLHttpRequest`, which streams it from disk and is the only
  API with upload progress in every engine (fetch upload streaming is Chromium-only and reports none). It sets
  `Content-Type` to the file's type (none when the type is empty: the server decides) and `X-Upload-Filename` to its
  URI-encoded name, made well-formed first (a lone surrogate becomes U+FFFD, so encoding can't throw), named
  `image.<ext from type>` when empty (a pasted image), and cut to 200 characters keeping the extension
  (`mediaFilename(name, type)`, exported). `onProgress({ loaded, total })` reports bytes sent (`total` is `null` when the browser can't tell),
  `onSent()` fires once every byte is sent and the answer is still to come. It resolves `{ status: "ready", media }` on
  `201` and `{ status: "processing", job, retryAfterMs? }` on `202`. It rejects with a `ContentRequestError` for a
  non-2xx or unreadable answer, a `TypeError` when the network fails (as `fetch` does, including an abort the client
  didn't ask for), and the signal's reason (an `AbortError`) when `signal` aborts, after which no callback fires.
  There is no overall timeout and no automatic retry here: the chrome's upload task (`src/chrome/media-task.ts`, whose
  header states the poll and retry policy) owns that.
- `documents` dedupes `keys` and sends at most 100 and about 6 kB of encoded query per request (more are split over
  several, one after another), then merges the answers. `documents([])` makes no request.
- `mediaJob` is one poll. `progress` is clamped to 0..1 (a non-number is dropped).
- `media` dedupes `ids`, sends them as repeated `id` params, at most 100 and about 6 kB of encoded query per request
  (more are split over several), and answers a `Map`. `media(key, [])` makes no request.
- Bodies are hand-checked, not parsed with zod: a render needs `kind` `"image"` or `"video"`, a non-blank string `src`
  and a positive integer `width` and `height`, and is rebuilt with only its own keys; a `sources` entry with an empty
  `type` or `srcset` is dropped. In `media`, an unreadable render is
  left out of the map and the rest of the batch is kept; in `uploadMedia` and `mediaJob`, a ready answer with one, or
  any other unreadable body, is a `ContentRequestError` with code `internal`.
- A `Retry-After` header (delay-seconds or an HTTP date) is read into `retryAfterMs`, on the error for a `503` and on a
  `202` or a poll answer, where it wins over the body's `retryAfterMs`. `parseRetryAfter(value, now)` is exported.
- A `413`, `415` or `503` without our envelope (a proxy's or the platform's own page) maps to `too_large`,
  `unsupported` or `busy` by its status; any other envelope-less failure is `internal` as before. A `too_large`
  envelope's `limit` is on the error as `limit`.
- `route_not_found` (a route the server doesn't have, such as the media routes with the option off) logs one
  `console.warn` per client for the developer. The chrome's upload task treats it as a server failure.

Options are `base` (an absolute URL works, for use outside a browser), `xhr` (a factory for the request
`uploadMedia` sends, for tests: anything with `XMLHttpRequest`'s `open`, `setRequestHeader`, `send`, `abort`,
`status`, `responseText`, `getResponseHeader`, `addEventListener` and `upload.addEventListener`) and `fetch`, which
lets you add headers, run it in tests, or point it straight at the handlers:

```ts
const client = createContentClient({
  base: "http://localhost/api/content",
  fetch: (input, init) => handlers.handle(new Request(input, init)),
});
```
