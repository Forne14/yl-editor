import { z } from "zod";

/** One step of a parsed path: a property name or an array index. */
export type PathSegment = string | number;

const index = z.number().int().nonnegative();

/** The zod schema of an array operation: `insert` at an index, `move` between indexes, or `remove` an index. */
export const ArrayOpSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("insert"), index, value: z.unknown() }),
  z.object({ kind: z.literal("move"), from: index, to: index }),
  z.object({ kind: z.literal("remove"), index }),
]);
/** An array operation as `ContentStore.arrayOp` and the `array` route take it: `insert`, `move` or `remove`. */
export type ArrayOp = z.infer<typeof ArrayOpSchema>;

/** One document type: its name, the collection its keys live under, and the zod schema its payload must match. */
export interface RegistryEntry {
  type: string;
  collection: string;
  schema: z.ZodType;
  /**
   * A rule the payload must pass to go live, on top of `schema`. Parsed against the whole, migrated payload that would
   * become the published one, and only when publishing (`publish`, `publish` with `at`, `publishDue`, `publishPaths`):
   * never on reads or draft writes, so a live document that fails it still serves and can be edited. A refine-only rule
   * is `z.any().superRefine(...)`. A failure is a `PublishRuleError`. Custom stores call `publishIssues`.
   */
  publishSchema?: z.ZodType;
  /** The payload shape version this entry's schema describes. Defaults to 1. Bump it when the schema changes shape. */
  version?: number;
  /**
   * Upgrades a payload stored under an older version to the current one. Runs on read before validation, and on the
   * next draft write before the migrated payload is persisted. Must be pure; it may be called many times per document.
   */
  migrate?(fromVersion: number, payload: unknown): unknown;
}

/**
 * The host's list of document types. The store and the handlers look entries up by type or by collection.
 *
 * @see docs/store.md → Schema evolution
 */
export interface SchemaRegistry {
  entry(type: string): RegistryEntry | undefined;
  byCollection(collection: string): RegistryEntry | undefined;
}

/** The smallest description of a document an access check needs. */
export interface DocumentRef {
  type: string;
  key: string;
}

/** The answer to an access question: allowed, or denied with a short reason an editor can read. */
export type AccessVerdict = { allowed: true } | { allowed: false; reason: string };

/** A value, or a promise of it. Lets a host callback be sync or async. */
export type MaybePromise<T> = T | Promise<T>;

/** Trailing argument on every write. */
export interface WriteContext {
  /** Who made the change, as the host names them. Recorded on lifecycle revisions; null when absent. */
  actor?: string;
  /** The version the caller last read. When present and stale, the write throws ConflictError and changes nothing. */
  expectedVersion?: number;
}

/** One entry of `ContentStore.publishPaths`: a path, and optionally the value that goes live at it. */
export interface PublishPathEntry {
  /** A path in the `docs/paths.md` grammar, keyed item paths included. */
  path: string;
  /**
   * The value to put live at `path`, and into the draft when there is one. With the key left out, the draft's value
   * at `path` goes live, which needs a draft. A `value` key holding `undefined` throws `PathError`.
   */
  value?: unknown;
}

/** One entry of `ContentStore.writeFields`: a path and the value written there. `value` is required: `undefined` is refused. */
export interface WriteEntry {
  /** A path in the `docs/paths.md` grammar, keyed item paths included. */
  path: string;
  value: unknown;
}

/** A document as a store keeps it: its identity, payload, publish state and version. `WireDocument` mirrors it. */
export interface StoredDocument {
  id: number;
  key: string;
  type: string;
  slug: string;
  payload: unknown;
  isDraft: boolean;
  publishedAt: string | null;
  draftUpdatedAt: string | null;
  previousSlugs: string[];
  retiredAt: string | null;
  /** Starts at 1 on create; increments on every draft write, publish, discard, retire, restore and rename. */
  version: number;
  /**
   * ISO time the draft is scheduled to publish at, or null. Cleared by publish, discardDraft, unpublish and every draft
   * write (writeField, writeFields, arrayOp, restoreRevision).
   */
  scheduledAt: string | null;
}

/** The zod schema of a `Revision`. */
export const RevisionSchema = z.object({
  id: z.number().int(),
  action: z.enum(["publish", "retire", "restore", "rename", "restore_revision", "unpublish"]),
  slug: z.string(),
  payload: z.unknown(),
  createdAt: z.string(),
  actor: z.string().nullable(),
  payloadVersion: z.number().int().nullable(),
});
/**
 * One entry of a document's history, written by publish, retire, restore, rename, restore of a revision and unpublish.
 * `payloadVersion` is read-only: the registry version the payload was written under, or null when unknown (a revision
 * from before the store recorded it). `payload` is as stored, never migrated.
 */
export type Revision = z.infer<typeof RevisionSchema>;

/** How a read looks at a document. Without options a read returns the published view only. */
export interface ReadOptions {
  /** Return the draft when one exists (editor reads). Default: published only. */
  draft?: boolean;
  includeRetired?: boolean;
  /**
   * Return the requested view as stored: no schema validation, nothing reported through `onReadIssue`, and a `migrate`
   * that throws leaves the stored payload instead of failing the read. For reading a document's identity (access
   * checks, summaries, repairs); never for rendering, since the payload may not match its schema.
   */
  unvalidated?: boolean;
}

/** Trailing argument of `publishDue`. */
export interface PublishDueContext extends WriteContext {
  /**
   * Called for each due document that could not be published. A `PublishRuleError` is reported once and the
   * document's schedule is cleared (a version bump, no revision): no retry could pass before a draft write, and a draft
   * write clears the schedule anyway. Any other failure leaves it scheduled and it is retried on the next run.
   * When a database failure stops the run, it is also called with that error for every document not reached. Without
   * it the store logs with `console.warn`.
   */
  onFailure?: (key: string, error: unknown) => void;
}

/**
 * Where documents live. Your own store implements this interface, and `runContentStoreContract` checks it. The shipped
 * SQLite store is `createSqliteContentStore` from `@yl/editor/sqlite`. Every method is async, and writes take a
 * `WriteContext` that names the actor and the version the caller last read.
 *
 * @see docs/store.md → The seam
 */
export interface ContentStore {
  create(type: string, slug: string, payload: unknown, context?: WriteContext): Promise<StoredDocument>;
  get(key: string, opts?: ReadOptions): Promise<StoredDocument | null>;
  list(type: string, opts?: ReadOptions): Promise<StoredDocument[]>;
  writeField(key: string, path: string, value: unknown, context?: WriteContext): Promise<StoredDocument>;
  /**
   * Writes every entry into the draft in one atomic step: all or nothing, validated once as a whole, one version bump,
   * the schedule cleared, no revision. Returns the draft view, as `writeField` does. Each path is resolved against the
   * payload as it was before the call, so entry order never changes the result. Throws `PathError` for an empty list,
   * a repeated or nested path, a path the payload cannot take, or an entry whose `value` is `undefined`;
   * `ContentValidationError` when the result fails the schema; `ConflictError` on a stale `expectedVersion`. A refusal
   * writes nothing. Optional until 3.0, when it becomes required. A custom store builds it from `applyWrites`.
   * @see docs/store.md → writeFields
   */
  writeFields?(key: string, entries: WriteEntry[], context?: WriteContext): Promise<StoredDocument>;
  arrayOp(key: string, path: string, op: ArrayOp, context?: WriteContext): Promise<StoredDocument>;
  /**
   * Promotes the draft. With `at` (ISO string) nothing is published yet: the time is stored, the version bumps, no
   * revision is written and the draft document is returned. `publishDue` does the promotion later. Throws
   * `PublishRuleError` (writing nothing, at schedule time too) when the draft fails the entry's `publishSchema`.
   */
  publish(key: string, context?: WriteContext & { at?: string }): Promise<StoredDocument>;
  /**
   * Publishes every document whose `scheduledAt` is at or before `now` (default: the store clock), each on its own, and
   * returns the ones published. One that fails the entry's `publishSchema` has its schedule cleared and is reported
   * once through `context.onFailure` with a `PublishRuleError`. Any other failure stays scheduled and is reported
   * (and retried next run). The others still publish, unless the database itself is failing, which stops the run and
   * reports the rest as failed too.
   */
  publishDue(now?: string, context?: PublishDueContext): Promise<StoredDocument[]>;
  /**
   * Puts the entries' values live without publishing the rest of the draft. The new published payload is the
   * published one with each path set, validated as a whole. One version bump, one `publish` revision, `publishedAt` set.
   * The values also go into the draft when there is one (validated only if the draft passed its schema before); the
   * draft is dropped, with its schedule, when it then equals the published payload, and otherwise kept with its
   * schedule. Returns the published view, as `publish` does: never draft content. Throws `PathError` for an empty list,
   * a duplicate or nested path, a path the published payload or an existing draft cannot take (a draft-only item), and
   * a no-value path undefined in the draft; `DocumentStateError` for a never-published document and for a no-value
   * entry with no draft; `ContentValidationError` when the published result fails the schema or a valid draft would
   * become invalid; `PublishRuleError` when the published result fails the entry's `publishSchema`. A refusal writes
   * nothing.
   *
   * Index paths: with a draft, every index step must land on items carrying the same `_key` in the published payload
   * and the draft, or the call throws `PathError` (an unkeyed item, a key on one side only, different keys). Publish a
   * plain array whole, or use a `[_key=…]` path. With no draft, index paths resolve against the published payload.
   *
   * Known limits: a draft that only fails the schema is tolerated (values set, stored as is). A draft that can't be read
   * or migrated, and a live result that fails the schema, refuse; the host fixes them with a migration.
   *
   * @see docs/store.md → publishPaths
   */
  publishPaths(key: string, entries: PublishPathEntry[], context?: WriteContext): Promise<StoredDocument>;
  /**
   * Published to draft-only, without retiring. Throws DocumentStateError when never published. Keeps an existing
   * draft, otherwise the published payload becomes the draft.
   */
  unpublish(key: string, context?: WriteContext): Promise<StoredDocument>;
  /**
   * Copies a revision's payload into the draft (never the published payload). A revisionId that does not exist, or
   * belongs to another document, throws DocumentNotFoundError for `key`. A revision whose `payloadVersion` is behind
   * the entry's version is migrated first (a `migrate` that throws passes its error on), then validated. One of
   * unknown version (null) is validated as stored; failing, it throws DocumentStateError. A refusal writes nothing.
   */
  restoreRevision(key: string, revisionId: number, context?: WriteContext): Promise<StoredDocument>;
  /**
   * Drops the draft and returns the published document. With nothing published, deletes the document with its
   * revisions and returns null. Whether the caller may delete history is the caller's question: the `discard` handler
   * asks `canPublish` first when the document has revisions.
   */
  discardDraft(key: string, context?: WriteContext): Promise<StoredDocument | null>;
  retire(key: string, context?: WriteContext): Promise<StoredDocument>;
  restore(key: string, context?: WriteContext): Promise<StoredDocument>;
  rename(key: string, newSlug: string, context?: WriteContext): Promise<StoredDocument>;
  revisions(key: string): Promise<Revision[]>;
  findByPreviousSlug(collection: string, slug: string): Promise<string | null>;
}

/** Host-supplied permission checks. `locals` stays opaque: the package never learns the host's user shape. */
export interface Access {
  canEdit(locals: unknown, doc: DocumentRef): MaybePromise<AccessVerdict>;
  canPublish(locals: unknown, doc: DocumentRef): MaybePromise<AccessVerdict>;
}

/** The field an upload is for: the document key and the field's path in it. */
export interface MediaFieldRef {
  key: string;
  path: string;
}

/**
 * Everything the chrome reads about a media item, in HTML's own vocabulary. The host builds it from its own variants in
 * its store. It is also the wire shape (`WireMediaRender` in `@yl/editor/http`, kept identical by a check in `wire.ts`).
 */
export interface MediaRender {
  kind: "image" | "video";
  /** A URL the browser can show at once: the preview and `<img src>`. */
  src: string;
  /** For `<img srcset>`. */
  srcset?: string;
  /** For `<picture><source type>`, best first. */
  sources?: { type: string; srcset: string }[];
  /** Intrinsic size, for `width`/`height` and the aspect ratio. Positive. */
  width: number;
  height: number;
  /** Video only. */
  poster?: string;
  /** For the publish diff and the popover. */
  filename?: string;
}

/** A stored media item. `variants` is the host's own shape: the package never reads it and never sends it. */
export interface ResolvedMedia<V = unknown> {
  id: string;
  render: MediaRender;
  variants: V;
}

/** What `MediaStore.upload` answers: stored now, or still processing under a job id the editor polls. */
export type MediaUploadAnswer<V = unknown> =
  { status: "ready"; media: ResolvedMedia<V> } | { status: "processing"; job: string; retryAfterMs?: number };

/** What `MediaStore.job` answers for a job it knows. `progress` is 0..1. */
export type MediaJobState<V = unknown> =
  | { status: "processing"; progress?: number; retryAfterMs?: number }
  | { status: "ready"; media: ResolvedMedia<V> }
  | { status: "failed"; reason: string; message?: string };

/** Why a media store refused a file: `too_large`, `unsupported`, `invalid` or `busy`. */
export type MediaRefusalCode = "too_large" | "unsupported" | "invalid" | "busy";

/**
 * Thrown by `MediaStore.accept` or `upload` to refuse a file. The handlers map it to a status: `too_large` 413,
 * `unsupported` 415, `invalid` 400 (`bad_request`), `busy` 503 with `Retry-After`. The message reaches the editor.
 */
export class MediaRefusal extends Error {
  override name = "MediaRefusal";
  readonly code: MediaRefusalCode;
  readonly detail: { limit?: number; retryAfterMs?: number };
  constructor(code: MediaRefusalCode, message: string, detail: { limit?: number; retryAfterMs?: number } = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * What the browser said about the file. All of it is untrusted: `filename` may hold path separators or control
 * characters, and `type` may claim anything (an SVG can carry script). `size` is the declared length, or null when the
 * request had none.
 */
export interface MediaFileInfo {
  filename: string;
  type: string;
  size: number | null;
}

/** The host's media storage. The package ships no implementation; `runMediaStoreContract` checks one. */
export interface MediaStore<V = unknown> {
  /** Before the body is read: refuse early on type or declared size by throwing `MediaRefusal`. Optional. */
  accept?(field: MediaFieldRef, file: MediaFileInfo, context: WriteContext): Promise<void> | void;
  /**
   * Reads `body` and stores it, or answers `processing` with a job id. When `signal` aborts, or the body stream
   * errors, it rejects and stores nothing. It must read `body` to the end or cancel it: cancelling never cancels the
   * request, it only says the store stopped, and the handlers read and throw away the rest before (or, after an
   * answer, once) it stops, so the browser sees the status. It may answer first and go on reading (a store handing it
   * to a background job gets every byte): the handlers never read while it may still pull. Known limit: one that
   * answers and neither reads nor cancels leaves the browser waiting. When it rejects, or the byte counter refuses,
   * the stream errors (its pending reads fail) and the handlers drain the rest.
   */
  upload(
    body: ReadableStream<Uint8Array>,
    file: MediaFileInfo,
    field: MediaFieldRef,
    context: WriteContext & { signal: AbortSignal },
  ): Promise<MediaUploadAnswer<V>>;
  /** Required when `upload` can answer `processing`. Null for an unknown job, or one that is another field's. */
  job?(job: string, field: MediaFieldRef): Promise<MediaJobState<V> | null>;
  cancelJob?(job: string, field: MediaFieldRef): Promise<void>;
  /** Batched. A missing id is left out of the map. */
  resolve(ids: readonly string[]): Promise<Map<string, ResolvedMedia<V>>>;
}

/** The stored value of a `media` field. `decorative: true` means the editor chose no alt text (`alt` is then ""). */
export interface MediaValue {
  id: string;
  alt: string;
  decorative?: boolean;
}

/**
 * The zod schema of a `media` field's value: `{ id, alt }`, or `{ id, alt: "", decorative: true }`. Alt text is
 * content, drafted and published with the page; the value never holds URLs or variants. Use `mediaValue().nullable()`
 * for a field that may be empty. Refuses `decorative: true` with alt text, and any other key.
 */
export function mediaValue(): z.ZodType<MediaValue> {
  return z
    .strictObject({ id: z.string().min(1), alt: z.string(), decorative: z.boolean().optional() })
    .refine((value) => value.decorative !== true || value.alt === "", {
      message: "A decorative image has no alt text",
      path: ["alt"],
    });
}

/** Thrown when a payload does not match its schema. `issues` holds the zod issues, with paths from the payload root. */
export class ContentValidationError extends Error {
  constructor(
    readonly key: string,
    readonly issues: z.core.$ZodIssue[],
  ) {
    super(
      `Document ${key} does not match its schema: ${issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
    this.name = "ContentValidationError";
  }
}

/**
 * Thrown when a payload that would go live fails its entry's `publishSchema`. A `ContentValidationError`, so existing
 * `instanceof` checks still catch it; on the wire it is the `validation` error with `rule: "publish"`.
 */
export class PublishRuleError extends ContentValidationError {
  constructor(key: string, issues: z.core.$ZodIssue[]) {
    super(key, issues);
    this.name = "PublishRuleError";
  }
}

/** Thrown for a malformed path, a forbidden segment, or a path that does not fit the payload. */
export class PathError extends Error {
  override name = "PathError";
}

/** Thrown when no document has the key, or a revision does not belong to it. */
export class DocumentNotFoundError extends Error {
  constructor(readonly key: string) {
    super(`No document ${key}`);
    this.name = "DocumentNotFoundError";
  }
}

/** Thrown when the document is in the wrong state for the call, such as unpublishing a document never published. */
export class DocumentStateError extends Error {
  override name = "DocumentStateError";
}

/** A write carried an `expectedVersion` that no longer matches the stored document. */
export class ConflictError extends Error {
  constructor(
    readonly key: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`Document ${key} is at version ${actual}, not the expected ${expected}`);
    this.name = "ConflictError";
  }
}

/** A slug that is not lower-case words joined by single hyphens. */
export class SlugError extends Error {
  constructor(readonly slug: string) {
    super(`Invalid slug ${JSON.stringify(slug)}: use lower-case letters and digits joined by single hyphens`);
    this.name = "SlugError";
  }
}
