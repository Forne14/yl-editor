// Route invariants this file keeps (see docs/http.md):
// - Every route that names one document reads the stored row unvalidated first, so its verdict and its 404/403 never
//   depend on the payload.
// - `GET document`: `published` is `ok` only with the payload the validated read gave. When that read throws (an
//   unparseable column, a `migrate` that throws) it is `unreadable` with the payload as stored, so a client never diffs
//   an unmigrated payload against a migrated draft, and never reads it as a first publish (`none`).
// - `discard`: `canEdit` always; `canPublish` too when the discard deletes and the document may have history. It deletes
//   when the published view (`draft: false, includeRetired, unvalidated`) reads null: the fact the store deletes on (no
//   published payload), never `publishedAt`. A published view or history it cannot read counts as a delete and as
//   history. The write is pinned to the version of the row the verdicts answered for, so a read that saw a later row
//   can only make the write a 409.
// - `documents`: a caller with neither verdict sees a document only when it is live, read from the published view
//   (`get(key, { unvalidated: true })` non-null), never from `publishedAt`. A view it cannot read is not live.
// - A conflict carries `current` (the draft view) only to a caller whose `canEdit` allows that document, the verdict
//   `GET document` asks before serving the same view. A verdict that denies or throws leaves it out; the 409 stands.
import type { z } from "zod";
import {
  ConflictError,
  ContentValidationError,
  PublishRuleError,
  type RegistryEntry,
  DocumentNotFoundError,
  DocumentStateError,
  MediaRefusal,
  PathError,
  SlugError,
  type Access,
  type AccessVerdict,
  type ContentStore,
  type MaybePromise,
  type MediaFileInfo,
  type MediaRender,
  type MediaStore,
  type ResolvedMedia,
  type SchemaRegistry,
  type StoredDocument,
  type WriteContext,
} from "../types.ts";
import {
  ArrayRequestSchema,
  CreateRequestSchema,
  DEFAULT_BASE,
  DiscardRequestSchema,
  DocumentQuerySchema,
  DocumentsQuerySchema,
  ERROR_STATUS,
  FieldRequestSchema,
  FieldsRequestSchema,
  KeyRequestSchema,
  MAX_MEDIA_IDS,
  MediaFieldQuerySchema,
  MediaJobQuerySchema,
  mediaFilename,
  MediaQuerySchema,
  PublishCheckRequestSchema,
  PublishDueRequestSchema,
  PublishPathsRequestSchema,
  PublishRequestSchema,
  RenameRequestSchema,
  REQUESTED_WITH_HEADER,
  REQUESTED_WITH_VALUE,
  RestoreRevisionRequestSchema,
  RevisionsQuerySchema,
  UnpublishRequestSchema,
  UPLOAD_FILENAME_HEADER,
  type DocumentForPublishResponse,
  type DocumentSummary,
  type ErrorCode,
  type ErrorEnvelope,
  type MediaJobResponse,
  type MediaResolveResponse,
  type MediaUploadProcessingResponse,
  type MediaUploadReadyResponse,
  type PublishCheckIssue,
  type PublishCheckResponse,
  type PublishDueFailure,
  type WireMedia,
  type WireMediaRender,
  type WirePublished,
} from "./wire.ts";
import { MAX_DOCUMENT_KEYS } from "./limits.ts";
import { SLUG } from "../keys.ts";
import { publishIssues } from "../publish-rule.ts";
import { isKeyId } from "../path.ts";

/**
 * What a successful write did. `field` and `array` are draft edits, the rest are document lifecycle steps.
 * `schedule` is `publish` with `at`: nothing went live, and its `document` is the scheduled draft. `publish` always
 * means content went live, from `publish`, `publish-paths` or `publish-due`.
 */
export type ChangeAction =
  | "create"
  | "field"
  | "array"
  | "publish"
  | "schedule"
  | "unpublish"
  | "discard"
  | "retire"
  | "restore"
  | "rename"
  | "restore_revision";

/**
 * What `onChange` receives after a successful write. `document` is null when the write left no document, such as a
 * discard that deleted it.
 */
export interface ChangeEvent {
  action: ChangeAction;
  key: string;
  document: StoredDocument | null;
  actor?: string;
}

/**
 * Everything `createContentHandlers` needs. `store`, `registry`, `access` and `locals` are required. `publishDue` and
 * `media` switch on more routes.
 */
export interface ContentHandlerOptions {
  store: ContentStore;
  registry: SchemaRegistry;
  access: Access;
  /** Resolves the host's session for a request. The package passes it to `access` untouched. */
  locals: (request: Request) => MaybePromise<unknown>;
  /** Names the actor recorded on revisions (`WriteContext.actor`). */
  actor?: (locals: unknown) => string | undefined;
  /** Path prefix the routes live under, matched against the request URL's pathname. Default `/api/content`. */
  base?: string;
  /** Refuse requests whose `Origin` or `Sec-Fetch-Site` shows a cross-site caller. Default true. */
  sameOrigin?: boolean;
  /** Called after every successful write: the activity-log seam. Errors are logged, never surfaced. */
  onChange?: (event: ChangeEvent) => MaybePromise<void>;
  /**
   * Enables `POST publish-due`. That route publishes whatever is due across every document, so no per-document verdict
   * can gate it; `authorize` decides instead (typically: a cron secret or an admin session). Without it the route
   * answers `forbidden`.
   */
  publishDue?: { authorize: (locals: unknown) => MaybePromise<AccessVerdict> };
  /**
   * Enables `POST media`, `GET media`, `GET media-job` and `DELETE media-job`, gated by `canEdit` on the document the
   * field is in. `maxBytes` caps an upload: a larger declared length is refused before the body is read, and a body
   * that grows past it is cut off. Without the option those routes are `404`.
   */
  media?: { store: MediaStore; maxBytes: number };
  /**
   * Caps every JSON body, `publish-due` included, in bytes. Default 1 MiB (1_048_576). A declared `Content-Length` past
   * it is `413 too_large` before the body is read; a body that grows past it is cut off at the cap with the same answer.
   * Uploads are capped by `media.maxBytes` instead. Must be a positive integer.
   */
  maxJsonBytes?: number;
}

/** The content API as a Web `Request` handler. Mount `handle` on a catch-all route under `base`. */
export interface ContentHandlers {
  /** Routes by pathname and method. Always resolves; never throws. */
  handle(request: Request): Promise<Response>;
  /** Every route the handlers answer, one entry per method. */
  routes: readonly { method: string; name: string }[];
}

/** Thrown inside a handler to produce an error envelope. */
class HttpError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra: { issues?: unknown; current?: StoredDocument; limit?: number } = {},
  ) {
    super(message);
  }
}

interface RequestContext {
  request: Request;
  url: URL;
  locals: unknown;
  writeContext: (expectedVersion?: number) => WriteContext;
}

type Change = Omit<ChangeEvent, "actor">;

interface RouteResult {
  status?: number;
  /** Omitted for a `204`. */
  body?: unknown;
  change?: Change;
  /** Several changes from one request (`publish-due`), each notified on its own. */
  changes?: Change[];
}

type Method = "GET" | "POST" | "DELETE";
type Run = (context: RequestContext) => Promise<RouteResult>;
/** One route name, with a handler per method it takes. */
type Route = Partial<Record<Method, Run>>;

/** The view an editor works on: the draft when there is one, retired documents included. */
const DRAFT_VIEW = { draft: true, includeRetired: true };

/** The wait a `busy` refusal advertises when the store names none. */
const DEFAULT_BUSY_RETRY_MS = 5000;

/** The route names that exist only with the `media` option. */
const MEDIA_ROUTES = new Set(["media", "media-job"]);

/** The route that exists only when the store has `writeFields`. */
const FIELDS_ROUTE = "fields";

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

type ErrorExtra = Pick<ErrorEnvelope["error"], "issues" | "rule" | "current" | "limit">;

const errorResponse = (
  code: ErrorCode,
  message: string,
  extra: ErrorExtra = {},
  headers: Record<string, string> = {},
): Response => json(ERROR_STATUS[code], { error: { code, message, ...extra } } satisfies ErrorEnvelope, headers);

const methodNotAllowed = (method: string, allowed: string): Response =>
  errorResponse("method_not_allowed", `Method ${method} not allowed`, {}, { Allow: allowed });

const trimTrailingSlash = (path: string) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

/** True when the request plainly comes from another site. */
function isCrossSite(request: Request, url: URL): boolean {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "cross-site") return true;
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== url.origin) return true;
  return false;
}

const REFUSAL_CODES: Readonly<Record<MediaRefusal["code"], ErrorCode>> = {
  too_large: "too_large",
  unsupported: "unsupported",
  invalid: "bad_request",
  busy: "busy",
};

/**
 * A number a store provides (a wait, a limit) that may go on the wire: finite and positive. Anything else (NaN,
 * Infinity, zero, negative, a non-number from a JS store) is treated as absent.
 */
const isUsableNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

interface DescribedError {
  code: ErrorCode;
  message: string;
  extra?: ErrorExtra;
  headers?: Record<string, string>;
}

const MAX_RETRY_AFTER_S = 86_400;

/**
 * An issue path as the field path a page writes (docs/paths.md), for `publish-check` and a publish refusal (review
 * round 4 of #101, ruling 2A). Both name it from one payload, the stored draft read unvalidated (migrated, its
 * `_key`s kept even where the schema strips them; review round 5), so they always agree. A step that lands on an item carrying a usable `_key` in `payload` is written keyed
 * (`team[_key=a].photo`); every other step by index or name (`team.1.photo`), as is a key the grammar can't spell
 * there (first, or right after another key). The root is "". Reads own properties only and never throws: a step the
 * payload doesn't have is written by index or name.
 */
function issueField(path: readonly PropertyKey[], payload: unknown): string {
  let field = "";
  let node = payload;
  let keyedLast = false;
  for (const step of path) {
    const child =
      node !== null && typeof node === "object" && Object.hasOwn(node, step)
        ? (node as Record<PropertyKey, unknown>)[step]
        : undefined;
    const id =
      typeof step === "number" && child !== null && typeof child === "object" && Object.hasOwn(child, "_key")
        ? (child as { _key?: unknown })._key
        : undefined;
    if (field !== "" && !keyedLast && isKeyId(id)) {
      field += `[_key=${id}]`;
      keyedLast = true;
    } else {
      field += field === "" ? String(step) : `.${String(step)}`;
      keyedLast = false;
    }
    node = child;
  }
  return field;
}

/**
 * A publish refusal with each issue's `field` named from `payload`, the draft it refused as the gate read it
 * (unvalidated); any other error as is. Only for a request whose `expectedVersion` is the gate's read's version
 * (review round 7): then the store refused that very draft.
 */
function withFields(error: unknown, payload: unknown): unknown {
  if (!(error instanceof PublishRuleError)) return error;
  return new PublishRuleError(
    error.key,
    error.issues.map((issue) => ({ ...issue, field: issueField(issue.path, payload) })),
  );
}

/** The code and message a thrown error has on the wire. Unexpected errors are logged and never leak their message. */
function describeError(error: unknown): DescribedError {
  if (error instanceof HttpError) return { code: error.code, message: error.message, extra: error.extra };
  if (error instanceof MediaRefusal) {
    const code = REFUSAL_CODES[error.code];
    const described: DescribedError = { code, message: error.message };
    if (code === "too_large" && isUsableNumber(error.detail.limit)) described.extra = { limit: error.detail.limit };
    if (code === "busy") {
      const wait = isUsableNumber(error.detail.retryAfterMs) ? error.detail.retryAfterMs : DEFAULT_BUSY_RETRY_MS;
      // Capped at a day: a larger number would print in exponent form, which no Retry-After reader takes.
      const seconds = Math.min(MAX_RETRY_AFTER_S, Math.max(1, Math.ceil(wait / 1000)));
      described.headers = { "Retry-After": String(seconds) };
    }
    return described;
  }
  if (error instanceof DocumentNotFoundError) return { code: "not_found", message: error.message };
  if (error instanceof ConflictError) return { code: "conflict", message: error.message };
  if (error instanceof PublishRuleError)
    return { code: "validation", message: error.message, extra: { issues: error.issues, rule: "publish" } };
  if (error instanceof ContentValidationError)
    return { code: "validation", message: error.message, extra: { issues: error.issues } };
  if (error instanceof PathError) return { code: "path", message: error.message };
  if (error instanceof DocumentStateError) return { code: "state", message: error.message };
  if (error instanceof SlugError) return { code: "slug", message: error.message };
  console.error("[@yl/editor/http] unexpected error", error);
  return { code: "internal", message: "Internal error" };
}

const tooLarge = (limit: number) => new MediaRefusal("too_large", `The file is over ${limit} bytes`, { limit });

const isPositiveInteger = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const isOptionalString = (value: unknown) => value === undefined || typeof value === "string";

/**
 * Only the render's own keys, so nothing else a store puts there (variants, storage keys) reaches the wire. Undefined
 * when the store's render breaks its shape (a store in plain JS, or a cast): a kind other than image or video, a
 * `src` that is not a string or is blank, a width or height that is not a positive integer, or a wrong optional key. The client
 * checks the same rules, so such a render is never sent.
 */
function wireRender(render: MediaRender): WireMediaRender | undefined {
  const { kind, src, width, height, srcset, sources, poster, filename } = render as unknown as Record<string, unknown>;
  if (kind !== "image" && kind !== "video") return undefined;
  if (typeof src !== "string" || src.trim() === "" || !isPositiveInteger(width) || !isPositiveInteger(height))
    return undefined;
  if (!isOptionalString(srcset) || !isOptionalString(poster) || !isOptionalString(filename)) return undefined;
  const wire: WireMediaRender = { kind, src, width: width as number, height: height as number };
  if (typeof srcset === "string") wire.srcset = srcset;
  if (sources !== undefined) {
    if (!Array.isArray(sources)) return undefined;
    const wireSources: { type: string; srcset: string }[] = [];
    for (const source of sources as unknown[]) {
      const entry = (typeof source === "object" && source !== null ? source : {}) as Record<string, unknown>;
      if (typeof entry.type !== "string" || typeof entry.srcset !== "string") return undefined;
      // An entry with an empty type or srcset can't be a <source>: it is dropped, the others kept.
      if (entry.type.trim() === "" || entry.srcset.trim() === "") continue;
      wireSources.push({ type: entry.type, srcset: entry.srcset });
    }
    wire.sources = wireSources;
  }
  if (typeof poster === "string") wire.poster = poster;
  if (typeof filename === "string") wire.filename = filename;
  return wire;
}

/** The media type without parameters, lower-cased: `Image/PNG; charset=x` is `image/png`. */
const bareType = (header: string | null) => (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

/** A Content-Length that is a plain non-negative integer, else null (undeclared). */
function declaredLength(header: string | null): number | null {
  if (header === null || !/^\d+$/.test(header.trim())) return null;
  const length = Number(header.trim());
  return Number.isSafeInteger(length) ? length : null;
}

// The upload body (§8.8). Invariants (one rule for the stream, ruled by Yassine, round 4 on #60):
// - One reader. The request body is only ever read through `UploadBody`'s one reader, taken at the first read: the
//   counted stream the store reads pulls through it, and so does the drain. Nothing else locks the request body.
// - Counted. The counted stream errors past `limit` (`too_large`), past a declared length, or short of one
//   (`invalid`); `onRefuse` hears it first. It pulls one chunk per read of the store (high water mark 0), so nothing
//   is read ahead. A chunk that lands after the store stopped or the body was taken back is never counted: it is
//   thrown away, so it can't turn the store's own answer into a counter refusal.
// - The store's cancel never cancels the request body: it only marks that the store stopped consuming. So does the
//   counter's refusal, whenever it comes.
// - Who reads. The store may pull while `store.upload` runs, and once it resolved (with no counter refusal) until it
//   cancels or the counter refuses: the handler never reads then, even when it fails afterwards (a bad render). In every other case the store isn't consuming, and the
//   handler drains the rest:
//   - before `store.upload` is called (accept, the declared length, a bad filename refused);
//   - after it rejects (revoked first: the counted stream errors, so its pending and later pulls fail);
//   - after the store cancels the counted stream, whether it then answers or rejects;
//   - when the counter refuses, at any time, also after the store answered (revoked first, then drained).
//   Only for a caller allowed to edit: a failed gate or a bad query answers at once and reads nothing.
// - Once. One drain per request (`drainOnce` memoises it). Before the answer, the route awaits it, so the answer goes
//   after it. After the answer (a store that answered, then cancelled, or the counter refused its background read),
//   it runs then, with nobody waiting on it.
// - Known limit: a store that answers and neither reads to the end nor cancels may still pull, so nothing drains, and
//   the browser waits for its answer until the store reads (documented in `MediaStore.upload`).
// - Bounds: the drain reads at most UPLOAD_DRAIN_CAP_BYTES in all (counted bytes included) and runs at most
//   UPLOAD_DRAIN_DEADLINE_MS, with one timer, cleared when it ends; past either, or for a body declared past the cap,
//   the source is cancelled. A client that goes away ends it (its read rejects). The drain never rejects.

/**
 * An early answer reaches a browser only once it has sent its body: Chromium, Firefox and WebKit all stall, and never
 * see the status, when the server answers and stops reading (§8.8, checked against the demo server). So before a POST
 * media answer, up to this many bytes left unread are read and thrown away. A longer body (declared past it, or found
 * past it) is cancelled instead, and that browser sees a network error.
 */
const UPLOAD_DRAIN_CAP_BYTES = 64 * 1024 * 1024;
/** The drain's own time bound: a body that trickles or stalls is cancelled after this, and the answer goes. */
const UPLOAD_DRAIN_DEADLINE_MS = 10_000;

class UploadBody {
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  private read = 0;
  private finished = false;
  private readonly declared: number | null;
  /** The counted stream's controller, and whether the handler took the body back from the store (`revoke`). */
  private controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  private revoked = false;
  /** The store stopped consuming: it cancelled the counted stream, or the counter refused. */
  private stopped = false;
  /** The route has answered or thrown, for a caller allowed to edit: a later stop drains at once. */
  private settled = false;
  private draining: Promise<void> | undefined;
  private storeResolved = false;

  constructor(
    private readonly body: ReadableStream<Uint8Array> | null,
    declared: string | null,
  ) {
    this.declared = declaredLength(declared);
    if (body === null) this.finished = true;
  }

  /** Whether the store may still pull (see the invariants): the route then leaves the body alone. */
  get storeConsuming(): boolean {
    return this.storeResolved && !this.stopped && !this.revoked;
  }

  /** `store.upload` resolved with no refusal. Before that (refused early, rejected) the store isn't consuming. */
  resolved(): void {
    this.storeResolved = true;
  }

  private source(): ReadableStreamDefaultReader<Uint8Array> | undefined {
    if (this.finished) return undefined;
    if (!this.reader) {
      if (!this.body || this.body.locked) {
        this.finished = true;
        return undefined;
      }
      this.reader = this.body.getReader();
    }
    return this.reader;
  }

  /** The next chunk, or undefined at the end. */
  private async next(): Promise<Uint8Array | undefined> {
    const reader = this.source();
    if (!reader) return undefined;
    const { done, value } = await reader.read();
    if (done) {
      this.finished = true;
      return undefined;
    }
    this.read += value.byteLength;
    return value;
  }

  /** Only the drain's bounds cancel the request body. */
  private async cancelSource(): Promise<void> {
    this.finished = true;
    const reader = this.reader ?? (this.body && !this.body.locked ? this.body.getReader() : undefined);
    await reader?.cancel().catch(() => {});
  }

  /** The store stopped consuming. Once the route has settled, nobody else will drain: drain now. */
  private stop(): void {
    this.stopped = true;
    if (this.settled) void this.drainOnce();
  }

  /** The body for the store, counted against `limit` and the declared length. */
  counted(limit: number, onRefuse: (refusal: MediaRefusal) => void): ReadableStream<Uint8Array> {
    let count = 0;
    const declared = this.declared;
    const refuse = (controller: ReadableStreamDefaultController<Uint8Array>, refusal: MediaRefusal) => {
      onRefuse(refusal);
      controller.error(refusal);
      this.stop();
    };
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: async (controller) => {
          if (this.revoked || this.stopped) return;
          let chunk: Uint8Array | undefined;
          try {
            chunk = await this.next();
          } catch (error) {
            if (!this.revoked && !this.stopped) controller.error(error);
            return;
          }
          // Taken back, or the store stopped (cancelled, or the counter refused), while this read was on its way: the
          // chunk is the drain's to throw away, and it never counts (a late chunk can't refuse the store's answer).
          if (this.revoked || this.stopped) return;
          if (!chunk) {
            if (declared !== null && count < declared)
              return refuse(controller, new MediaRefusal("invalid", "The body is shorter than its Content-Length"));
            controller.close();
            return;
          }
          count += chunk.byteLength;
          if (count > limit) return refuse(controller, tooLarge(limit));
          if (declared !== null && count > declared)
            return refuse(controller, new MediaRefusal("invalid", "The body is longer than its Content-Length"));
          controller.enqueue(chunk);
        },
        // The store doesn't want the rest. The request body is never cancelled for it: the handler drains it.
        cancel: () => this.stop(),
      },
      { highWaterMark: 0 },
    );
  }

  /**
   * The route has answered or thrown. A store that isn't consuming has its body drained now, awaited, so the answer
   * goes after it; one that still may pull is left alone, and drained if it stops later.
   */
  async settle(): Promise<void> {
    if (!this.storeConsuming) await this.drainOnce();
    this.settled = true;
  }

  /** Takes the body back from the store (it rejected, or it stopped), then drains the rest. At most once. */
  drainOnce(): Promise<void> {
    this.draining ??= this.revokeAndDrain();
    return this.draining;
  }

  private async revokeAndDrain(): Promise<void> {
    if (!this.revoked) {
      this.revoked = true;
      try {
        this.controller?.error(new Error("The upload body was taken back: the store stopped or the upload failed"));
      } catch {
        // Already errored or closed (the counter refused, or the store read it all).
      }
    }
    await this.drain();
  }

  /** Reads and discards what is left, within the cap and the deadline; past either, cancels. Never rejects. */
  private async drain(): Promise<void> {
    if (this.finished) return;
    if (this.declared !== null && this.declared > UPLOAD_DRAIN_CAP_BYTES) return this.cancelSource();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), UPLOAD_DRAIN_DEADLINE_MS);
    });
    try {
      for (;;) {
        const chunk = await Promise.race([this.next(), late]);
        if (chunk === undefined) return;
        if (chunk === "late" || this.read > UPLOAD_DRAIN_CAP_BYTES) return await this.cancelSource();
      }
    } catch {
      // The client went away: nobody is left to answer.
      this.finished = true;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The JSON body cap when `maxJsonBytes` is not given: 1 MiB. */
const DEFAULT_MAX_JSON_BYTES = 1_048_576;

const jsonTooLarge = (limit: number) =>
  new HttpError("too_large", `The request body is over ${limit} bytes`, { limit });

/**
 * A JSON body's text, read through a byte counter (M1 on #31). Bounds: a declared `Content-Length` past `limit` is
 * refused before anything is read, and the count stops the read at the first chunk that crosses `limit`, then cancels
 * the body, so at most `limit` bytes plus one chunk are ever held. A body with no `Content-Length`, or one that
 * understates it, is counted all the same. A body that fails to read is `bad_request`, like one that is not JSON.
 */
async function readJsonText(request: Request, limit: number): Promise<string> {
  const declared = declaredLength(request.headers.get("Content-Length"));
  if (declared !== null && declared > limit) throw jsonTooLarge(limit);
  if (request.body === null) return "";
  // Something in front of the handlers read it already: as `Request.json()` would, refuse it as unreadable.
  if (request.body.locked) throw new HttpError("bad_request", "Request body could not be read");
  const reader = request.body.getReader();
  // UTF-8 with the BOM stripped and bad bytes replaced, as `Request.json()` decodes.
  const decoder = new TextDecoder();
  let text = "";
  let count = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      throw new HttpError("bad_request", "Request body could not be read");
    }
    if (chunk.done) return text + decoder.decode();
    count += chunk.value.byteLength;
    if (count > limit) {
      // Not awaited: the answer does not wait on a caller's stream to wind down.
      reader.cancel().catch(() => {});
      throw jsonTooLarge(limit);
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

type Gate = (context: RequestContext, key: string, check: "canEdit" | "canPublish") => Promise<StoredDocument>;
type ParseQuery = <Schema extends z.ZodType>(url: URL, schema: Schema) => z.infer<Schema>;

/** `media` (GET, POST) and `media-job` (GET, DELETE), each gated by `canEdit` on the field's document. */
function mediaRoutes(
  { store, maxBytes }: NonNullable<ContentHandlerOptions["media"]>,
  gate: Gate,
  parseQuery: ParseQuery,
): Record<string, Route> {
  // One warning per handlers instance, however many bad renders the store answers: it is the host developer's bug.
  let warnedRender = false;
  const badRender = (id: string) => {
    if (warnedRender) return;
    warnedRender = true;
    console.warn(
      `[@yl/editor/http] the media store answered an unusable render for ${id} (it needs kind "image" or "video", ` +
        "a string src and positive integer width and height); it was not sent. Further ones are not reported.",
    );
  };
  /** A ready answer's media for the wire. A bad render is a server error: the editor can't show it. */
  const wireMedia = (media: ResolvedMedia): WireMedia => {
    const render = wireRender(media.render);
    if (!render) {
      badRender(media.id);
      throw new HttpError("internal", "Internal error");
    }
    return { id: media.id, render };
  };

  return {
    media: {
      GET: async (context) => {
        const { key } = parseQuery(context.url, MediaQuerySchema);
        const ids = [...new Set(context.url.searchParams.getAll("id"))].filter((id) => id.length > 0);
        if (ids.length > MAX_MEDIA_IDS)
          throw new HttpError("bad_request", `Too many ids: at most ${MAX_MEDIA_IDS} per request`);
        await gate(context, key, "canEdit");
        if (ids.length === 0) return { body: { media: {} } satisfies MediaResolveResponse };
        const found = await store.resolve(ids);
        // fromEntries defines own properties, so an id such as `__proto__` stays an ordinary key. A bad render is left
        // out like an unknown id, so one broken item never hides the others.
        const media = Object.fromEntries(
          ids.flatMap((id) => {
            const entry = found.get(id);
            if (!entry) return [];
            const render = wireRender(entry.render);
            if (!render) {
              badRender(id);
              return [];
            }
            return [[id, render] as const];
          }),
        );
        return { body: { media } satisfies MediaResolveResponse };
      },
      POST: async (context) => {
        const { request } = context;
        const upload = new UploadBody(request.body, request.headers.get("Content-Length"));
        let allowed = false;
        try {
          const field = parseQuery(context.url, MediaFieldQuerySchema);
          await gate(context, field.key, "canEdit");
          allowed = true;
          const header = request.headers.get(UPLOAD_FILENAME_HEADER) ?? "";
          let decoded: string;
          try {
            decoded = decodeURIComponent(header);
          } catch {
            throw new HttpError("bad_request", `${UPLOAD_FILENAME_HEADER} is not URI-encoded`);
          }
          const type = bareType(request.headers.get("Content-Type"));
          // An empty name (a pasted image has none) is named from the type, a long one is cut. Still untrusted.
          const filename = mediaFilename(decoded, type);
          const size = declaredLength(request.headers.get("Content-Length"));
          if (size !== null && size > maxBytes) throw tooLarge(maxBytes);
          const file: MediaFileInfo = { filename, type, size };
          const write = context.writeContext();
          await store.accept?.(field, file, write);

          const abort = new AbortController();
          const onRequestAbort = () => abort.abort(request.signal.reason);
          request.signal.addEventListener("abort", onRequestAbort);
          // A listener added after the abort never fires: pass an abort that already happened on now.
          if (request.signal.aborted) abort.abort(request.signal.reason);
          let refusal: MediaRefusal | undefined;
          const body = upload.counted(maxBytes, (refused) => {
            refusal = refused;
            abort.abort(refused);
          });
          try {
            const answer = await store.upload(body, file, field, { ...write, signal: abort.signal });
            // The counter's verdict wins: a store that swallowed the stream error must not answer as if it stored.
            if (refusal) throw refusal;
            // Resolved: the store may go on pulling, until it cancels or the counter refuses.
            upload.resolved();
            if (answer.status === "ready")
              return { status: 201, body: { media: wireMedia(answer.media) } satisfies MediaUploadReadyResponse };
            const processing: MediaUploadProcessingResponse = { job: answer.job };
            if (isUsableNumber(answer.retryAfterMs)) processing.retryAfterMs = answer.retryAfterMs;
            return { status: 202, body: processing };
          } catch (error) {
            throw refusal ?? error;
          } finally {
            request.signal.removeEventListener("abort", onRequestAbort);
          }
        } finally {
          // For a caller allowed to edit: drained now unless the store may still pull (UploadBody's invariants).
          if (allowed) await upload.settle();
        }
      },
    },
    "media-job": {
      GET: async (context) => {
        const { key, path, job } = parseQuery(context.url, MediaJobQuerySchema);
        await gate(context, key, "canEdit");
        const state = store.job ? await store.job(job, { key, path }) : null;
        if (!state) throw new HttpError("job_not_found", `No job ${job} for this field`);
        let body: MediaJobResponse;
        if (state.status === "ready") body = { status: "ready", media: wireMedia(state.media) };
        else if (state.status === "failed") {
          body = { status: "failed", reason: state.reason };
          if (state.message !== undefined) body.message = state.message;
        } else {
          body = { status: "processing" };
          // Progress is 0..1: a finite value is clamped into it, anything else is left out.
          if (typeof state.progress === "number" && Number.isFinite(state.progress))
            body.progress = Math.min(1, Math.max(0, state.progress));
          if (isUsableNumber(state.retryAfterMs)) body.retryAfterMs = state.retryAfterMs;
        }
        return { body };
      },
      DELETE: async (context) => {
        const { key, path, job } = parseQuery(context.url, MediaJobQuerySchema);
        await gate(context, key, "canEdit");
        // A store without cancelJob has nothing to cancel: that is still a success.
        await store.cancelJob?.(job, { key, path });
        return { status: 204 };
      },
    },
  };
}

/**
 * Puts your store on the network behind `Access`. You need to mount `handle` on a catch-all route under `base` (default
 * `/api/content`) and resolve the signed-in person in `locals`. Every request needs the header
 * `X-Requested-With: yl-editor`, and a cross-site request is refused unless `sameOrigin` is off.
 *
 * @example
 * ```ts
 * import { createContentHandlers } from "@yl/editor/http";
 *
 * export const handlers = createContentHandlers({
 *   store,
 *   registry,
 *   access,
 *   locals: (request) => sessionOf(request), // your sign-in; may be async
 *   actor: (locals) => (locals as Session | null)?.actor, // recorded on revisions
 * });
 *
 * // In the route table: if (pathname.startsWith("/api/content/")) return handlers.handle(request);
 * ```
 * @see docs/http.md → Mounting
 */
export function createContentHandlers(options: ContentHandlerOptions): ContentHandlers {
  const { store, registry, access } = options;
  const base = trimTrailingSlash(options.base ?? DEFAULT_BASE);
  const sameOrigin = options.sameOrigin ?? true;
  const maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
  // A cap that is NaN or Infinity would let every body through: refuse it where the host can see it.
  if (!Number.isSafeInteger(maxJsonBytes) || maxJsonBytes <= 0)
    throw new RangeError(`maxJsonBytes must be a positive integer, got ${maxJsonBytes}`);

  const deny = (verdict: AccessVerdict) => {
    if (!verdict.allowed) throw new HttpError("forbidden", verdict.reason);
  };

  /**
   * The stored row that gates a request; 404 when absent. Read unvalidated, so access checks and the document's
   * identity never depend on its payload: a document that fails its schema must stay repairable.
   */
  const existing = async (key: string): Promise<StoredDocument> => {
    const document = await store.get(key, { ...DRAFT_VIEW, unvalidated: true });
    if (!document) throw new HttpError("not_found", `No document ${key}`);
    return document;
  };

  const gate = async (context: RequestContext, key: string, check: "canEdit" | "canPublish") => {
    const document = await existing(key);
    deny(await access[check](context.locals, { type: document.type, key: document.key }));
    return document;
  };

  /**
   * What `publish` would find in the draft view of `key`, without writing: a draft that fails its schema is not ready
   * either, with the schema's issues. One draft read and one parse, no more. `stored` is the route's own unvalidated
   * read: each issue's `field` is named from it, as a publish refusal's is, when it is the version the issues came
   * from. A write between the two reads (review round 8) names `field` from the checked draft's own payload instead,
   * so it never names another item than the issue's path. A draft that fails its schema gives no version to compare:
   * `stored` names it, as before.
   */
  const publishCheck = async (
    key: string,
    entry: RegistryEntry,
    stored: StoredDocument,
  ): Promise<PublishCheckResponse> => {
    let issues: z.core.$ZodIssue[];
    let named: unknown = stored.payload;
    try {
      const document = await store.get(key, DRAFT_VIEW);
      if (!document) throw new HttpError("not_found", `No document ${key}`);
      if (document.version !== stored.version) named = document.payload;
      issues = publishIssues(entry, document.payload);
    } catch (error) {
      if (!(error instanceof ContentValidationError)) throw error;
      issues = error.issues;
    }
    if (issues.length === 0) return { ready: true };
    return {
      ready: false,
      issues: issues.map((issue): PublishCheckIssue => ({
        path: issue.path.map((step) => (typeof step === "number" ? step : String(step))),
        // Named from the stored draft read unvalidated (migrated), as a publish refusal is (review round 5): a schema
        // that strips `_key` from its items would otherwise name `team.0` where the page and the refusal say `team[_key=a]`.
        field: issueField(issue.path, named),
        message: issue.message,
      })),
    };
  };

  const parseBody = async <Schema extends z.ZodType>(request: Request, schema: Schema): Promise<z.infer<Schema>> => {
    const text = await readJsonText(request, maxJsonBytes);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError("bad_request", "Request body is not valid JSON");
    }
    const result = schema.safeParse(body);
    if (!result.success)
      throw new HttpError("bad_request", "Request body is malformed", { issues: result.error.issues });
    return result.data;
  };

  const parseQuery = <Schema extends z.ZodType>(url: URL, schema: Schema): z.infer<Schema> => {
    const result = schema.safeParse(Object.fromEntries(url.searchParams));
    if (!result.success) throw new HttpError("bad_request", "Query is malformed", { issues: result.error.issues });
    return result.data;
  };

  /** A lifecycle write gated by `check` on the stored row. */
  const keyedWrite =
    (
      action: ChangeAction,
      check: "canEdit" | "canPublish",
      write: (key: string, context: WriteContext) => Promise<StoredDocument>,
    ): Run =>
    async (context) => {
      const { key, expectedVersion } = await parseBody(context.request, KeyRequestSchema);
      await gate(context, key, check);
      const document = await write(key, context.writeContext(expectedVersion));
      return { body: { document }, change: { action, key, document } };
    };

  const routeTable: Record<string, Route> = {
    documents: {
      GET: async (context) => {
        const { keys } = parseQuery(context.url, DocumentsQuerySchema);
        const unique = [...new Set(keys.split(",").map((part) => part.trim()))].filter((part) => part.length > 0);
        if (unique.length > MAX_DOCUMENT_KEYS)
          throw new HttpError("bad_request", `Too many keys: at most ${MAX_DOCUMENT_KEYS} per request`);
        const documents: Record<string, DocumentSummary> = {};
        const summaries = await Promise.all(
          unique.map(async (key): Promise<[string, DocumentSummary] | null> => {
            // Unvalidated: one document with a bad payload must not hide the page the editor would repair it from.
            const document = await store.get(key, { ...DRAFT_VIEW, unvalidated: true });
            if (!document) return null;
            const ref = { type: document.type, key: document.key };
            const [edit, publish] = await Promise.all([
              access.canEdit(context.locals, ref),
              access.canPublish(context.locals, ref),
            ]);
            // A caller who may do nothing with a document that isn't live learns nothing about it: left out, like an
            // unknown key (M2). A live one is public anyway, and its summary lets the chrome say why it is locked. Live
            // is what a visitor reads, the published view, never `publishedAt`; a view that cannot be read is not
            // live. Bound: one unvalidated read per key, only for a caller with neither verdict.
            if (!edit.allowed && !publish.allowed) {
              const live = await store.get(key, { unvalidated: true }).then(
                (published) => published !== null,
                () => false,
              );
              if (!live) return null;
            }
            return [
              key,
              {
                key: document.key,
                type: document.type,
                version: document.version,
                isDraft: document.isDraft,
                draftUpdatedAt: document.draftUpdatedAt,
                publishedAt: document.publishedAt,
                access: { edit: edit.allowed, publish: publish.allowed },
              },
            ];
          }),
        );
        for (const entry of summaries) if (entry) documents[entry[0]] = entry[1];
        return { body: { documents } };
      },
    },
    document: {
      GET: async (context) => {
        const { key } = parseQuery(context.url, DocumentQuerySchema);
        const stored = await gate(context, key, "canEdit");
        // A draft failing its schema is reported, not served. Anything else that stops the validated read is a payload
        // to show as stored, such as a `migrate` that throws. The unvalidated read does not run into those, so if it
        // fails too then the store is failing, and that stays `internal`.
        const document = await store.get(key, DRAFT_VIEW).catch((error: unknown) => {
          if (stored.isDraft && error instanceof ContentValidationError) throw error;
          return store.get(key, { ...DRAFT_VIEW, unvalidated: true });
        });
        if (!document) throw new HttpError("not_found", `No document ${key}`);
        // `includeRetired`: retiring hides a document from visitors but keeps its published payload.
        const view = { draft: false, includeRetired: true };
        let published: WirePublished;
        try {
          // A published view failing its schema still reads (reported through `onReadIssue`): it is a payload to compare.
          const live = await store.get(key, view);
          published = live ? { state: "ok", payload: live.payload } : { state: "none" };
        } catch {
          // The validated read could not run: an unparseable column, or a `migrate` that throws. Either way there is no
          // payload to compare in the current shape, so it is `unreadable`. As stored, text is the column it could not
          // parse (payloads are parsed JSON, and schemas are objects), or the unmigrated payload as JSON.
          const stored = await store.get(key, { ...view, unvalidated: true });
          published = !stored
            ? { state: "none" }
            : {
                state: "unreadable",
                text: typeof stored.payload === "string" ? stored.payload : JSON.stringify(stored.payload),
              };
        }
        const body: DocumentForPublishResponse = { document, published };
        return { body };
      },
    },
    revisions: {
      GET: async (context) => {
        const { key } = parseQuery(context.url, RevisionsQuerySchema);
        await gate(context, key, "canEdit");
        const revisions = await store.revisions(key);
        return { body: { revisions } };
      },
    },
    field: {
      POST: async (context) => {
        const body = await parseBody(context.request, FieldRequestSchema);
        await gate(context, body.key, "canEdit");
        const document = await store.writeField(
          body.key,
          body.path,
          body.value,
          context.writeContext(body.expectedVersion),
        );
        return { body: { document }, change: { action: "field", key: body.key, document } };
      },
    },
    // Mounted only when the store has `writeFields` at construction (#87 W2); see the spread below.
    ...(typeof store.writeFields === "function"
      ? {
          fields: {
            POST: async (context: RequestContext) => {
              const body = await parseBody(context.request, FieldsRequestSchema);
              await gate(context, body.key, "canEdit");
              // Called on the store, never through a captured reference: a class-based store keeps its `this`.
              const document = await (store.writeFields as NonNullable<ContentStore["writeFields"]>)(
                body.key,
                body.entries,
                context.writeContext(body.expectedVersion),
              );
              return { body: { document }, change: { action: "field" as const, key: body.key, document } };
            },
          },
        }
      : {}),
    array: {
      POST: async (context) => {
        const body = await parseBody(context.request, ArrayRequestSchema);
        await gate(context, body.key, "canEdit");
        const document = await store.arrayOp(body.key, body.path, body.op, context.writeContext(body.expectedVersion));
        return { body: { document }, change: { action: "array", key: body.key, document } };
      },
    },
    publish: {
      POST: async (context) => {
        const body = await parseBody(context.request, PublishRequestSchema);
        const draft = await gate(context, body.key, "canPublish");
        const write = context.writeContext(body.expectedVersion);
        // A refusal names each issue's field from the gate's read only when that read is the draft the store refused:
        // with `expectedVersion` equal to it, the store refused that same version or answers a 409 (review round 7).
        // Without it the draft may have moved between the two reads, so the issues carry `path` only and the chrome
        // falls back to matching it.
        const sameDraft = body.expectedVersion !== undefined && body.expectedVersion === draft.version;
        const document = await store
          .publish(body.key, body.at !== undefined ? { ...write, at: body.at } : write)
          .catch((error: unknown) => {
            throw sameDraft ? withFields(error, draft.payload) : error;
          });
        const action = body.at !== undefined ? "schedule" : "publish";
        return { body: { document }, change: { action, key: body.key, document } };
      },
    },
    "publish-paths": {
      POST: async (context) => {
        const body = await parseBody(context.request, PublishPathsRequestSchema);
        await gate(context, body.key, "canPublish");
        // A value is content no editor saved, so it also needs the right to edit.
        if (body.entries.some((entry) => entry.value !== undefined)) await gate(context, body.key, "canEdit");
        const document = await store.publishPaths(
          body.key,
          body.entries.map((entry) => (entry.value === undefined ? { path: entry.path } : entry)),
          context.writeContext(body.expectedVersion),
        );
        return { body: { document }, change: { action: "publish", key: body.key, document } };
      },
    },
    "publish-check": {
      POST: async (context) => {
        const { key } = await parseBody(context.request, PublishCheckRequestSchema);
        const stored = await existing(key);
        const ref = { type: stored.type, key: stored.key };
        // Either right may ask: an editor wants to know before asking a publisher, a publisher before publishing.
        const [edit, publish] = await Promise.all([
          access.canEdit(context.locals, ref),
          access.canPublish(context.locals, ref),
        ]);
        if (!edit.allowed) deny(publish);
        const entry = registry.entry(stored.type);
        if (!entry) throw new HttpError("not_found", `No document ${key}`);
        return { body: await publishCheck(key, entry, stored) };
      },
    },
    unpublish: {
      POST: async (context) => {
        const body = await parseBody(context.request, UnpublishRequestSchema);
        await gate(context, body.key, "canPublish");
        const document = await store.unpublish(body.key, context.writeContext(body.expectedVersion));
        return { body: { document }, change: { action: "unpublish", key: body.key, document } };
      },
    },
    "restore-revision": {
      POST: async (context) => {
        const body = await parseBody(context.request, RestoreRevisionRequestSchema);
        await gate(context, body.key, "canEdit");
        const document = await store.restoreRevision(
          body.key,
          body.revisionId,
          context.writeContext(body.expectedVersion),
        );
        return { body: { document }, change: { action: "restore_revision", key: body.key, document } };
      },
    },
    "publish-due": {
      POST: async (context) => {
        if (!options.publishDue) throw new HttpError("forbidden", "publish-due is not enabled");
        // Read for the cap and the shape; it carries nothing. The store's clock decides what is due (L1).
        await parseBody(context.request, PublishDueRequestSchema);
        deny(await options.publishDue.authorize(context.locals));
        const failed: PublishDueFailure[] = [];
        const documents = await store.publishDue(undefined, {
          ...context.writeContext(),
          onFailure: (key, error) => {
            const { code, message, extra } = describeError(error);
            failed.push({ key, code, message, ...(extra?.rule === undefined ? {} : { rule: extra.rule }) });
          },
        });
        return {
          body: { documents, failed },
          changes: documents.map((document) => ({ action: "publish" as const, key: document.key, document })),
        };
      },
    },
    discard: {
      POST: async (context) => {
        /*
         * Discard gating (#31, F1): `canEdit` always. A discard with nothing published deletes the document, and its
         * revisions with it, so when the stored row has revisions `canPublish` is asked too: deleting history is a
         * publisher's call. "Nothing published" is what the store deletes on, a published view that reads null, never
         * `publishedAt`: a row with `publishedAt` set and no published payload is deleted all the same. The verdicts
         * answer for the row as read here, so the write is pinned to that row's version: a publish or unpublish landing
         * in between is a 409 `conflict`, never a canEdit-only delete of history nobody was asked about. A caller's
         * `expectedVersion` that already differs from that row is the same 409.
         * Bound: one unvalidated published-view read, plus one `revisions` read only when the discard deletes. A read
         * that throws counts against the caller: an unreadable published view as a delete, unreadable revisions as
         * history, so `canPublish` decides.
         */
        const body = await parseBody(context.request, DiscardRequestSchema);
        const stored = await gate(context, body.key, "canEdit");
        if (body.expectedVersion !== undefined && body.expectedVersion !== stored.version)
          throw new ConflictError(body.key, body.expectedVersion, stored.version);
        const deletes = await store.get(body.key, { draft: false, includeRetired: true, unvalidated: true }).then(
          (published) => published === null,
          () => true,
        );
        const hasHistory = () =>
          store.revisions(body.key).then(
            (revisions) => revisions.length > 0,
            () => true,
          );
        if (deletes && (await hasHistory()))
          deny(await access.canPublish(context.locals, { type: stored.type, key: stored.key }));
        const document = await store.discardDraft(body.key, context.writeContext(stored.version));
        return { body: { document }, change: { action: "discard", key: body.key, document } };
      },
    },
    retire: { POST: keyedWrite("retire", "canPublish", (key, write) => store.retire(key, write)) },
    restore: { POST: keyedWrite("restore", "canPublish", (key, write) => store.restore(key, write)) },
    rename: {
      POST: async (context) => {
        const body = await parseBody(context.request, RenameRequestSchema);
        // The verdict is asked on the source key only: the new key is the same document under another slug.
        await gate(context, body.key, "canPublish");
        const document = await store.rename(body.key, body.slug, context.writeContext(body.expectedVersion));
        return { body: { document }, change: { action: "rename", key: body.key, document } };
      },
    },
    create: {
      POST: async (context) => {
        const body = await parseBody(context.request, CreateRequestSchema);
        const entry = registry.entry(body.type);
        if (!entry)
          throw new HttpError("validation", "Unknown document type", {
            issues: [{ code: "custom", path: ["type"], message: `Unknown document type ${body.type}` }],
          });
        // Before the verdict, so the key `access` sees is always one the store would take (L4).
        if (!SLUG.test(body.slug)) throw new SlugError(body.slug);
        const key = `${entry.collection}/${body.slug}`;
        deny(await access.canEdit(context.locals, { type: entry.type, key }));
        const document = await store.create(entry.type, body.slug, body.payload, context.writeContext());
        return { status: 201, body: { document }, change: { action: "create", key: document.key, document } };
      },
    },
  };

  if (options.media) Object.assign(routeTable, mediaRoutes(options.media, gate, parseQuery));

  const routes = Object.entries(routeTable).flatMap(([name, route]) =>
    Object.keys(route).map((method) => ({ method, name })),
  );

  let warnedMediaOff = false;
  let warnedFieldsOff = false;

  /**
   * The draft view a conflict carries as `current`, or null. It is what `GET document` serves, so it goes only to a
   * caller `canEdit` allows on it: the routes gated by `canPublish` alone never asked. Bound: one draft read and one
   * verdict per conflict answer. A verdict that throws leaves `current` out and the 409 stands.
   */
  const conflictCurrent = async (key: string, locals: unknown): Promise<StoredDocument | null> => {
    // The document may fail its schema: a conflict during a repair still shows what is stored.
    const current = await store
      .get(key, DRAFT_VIEW)
      .catch(() => store.get(key, { ...DRAFT_VIEW, unvalidated: true }))
      .catch(() => null);
    if (!current) return null;
    const verdict = await Promise.resolve()
      .then(() => access.canEdit(locals, { type: current.type, key: current.key }))
      .catch(() => null);
    return verdict?.allowed ? current : null;
  };

  /**
   * Maps a thrown error onto the wire. Unexpected errors are logged and never leak their message. `caller` is the
   * request's resolved locals; without it (they failed to resolve) a conflict carries no `current`.
   */
  const toResponse = async (error: unknown, caller?: { locals: unknown }): Promise<Response> => {
    const { code, message, extra, headers } = describeError(error);
    if (error instanceof ConflictError) {
      const current = caller ? await conflictCurrent(error.key, caller.locals) : null;
      return errorResponse(code, message, current ? { current } : {});
    }
    return errorResponse(code, message, extra, headers);
  };

  /** Fire-and-forget: never rejects, so callers may leave it unawaited. */
  const notify = async (event: ChangeEvent) => {
    if (!options.onChange) return;
    try {
      await options.onChange(event);
    } catch (error) {
      console.error("[@yl/editor/http] onChange failed", error);
    }
  };

  async function handle(request: Request): Promise<Response> {
    let caller: { locals: unknown } | undefined;
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const name = pathname.startsWith(`${base}/`) ? pathname.slice(base.length + 1) : undefined;
      const route = name !== undefined && Object.hasOwn(routeTable, name) ? routeTable[name] : undefined;
      if (!route) {
        if (name !== undefined && MEDIA_ROUTES.has(name) && !warnedMediaOff) {
          warnedMediaOff = true;
          console.warn(
            `[@yl/editor/http] ${request.method} ${name} answered 404: the media routes are off. ` +
              "Pass createContentHandlers({ media: { store, maxBytes } }) to turn them on.",
          );
        }
        if (name === FIELDS_ROUTE && !warnedFieldsOff) {
          warnedFieldsOff = true;
          console.warn(
            `[@yl/editor/http] ${request.method} ${name} answered 404: the store has no writeFields. ` +
              "Implement ContentStore.writeFields (see docs/store.md) to turn the route on.",
          );
        }
        return errorResponse("route_not_found", "Unknown route");
      }
      const run = Object.hasOwn(route, request.method) ? route[request.method as Method] : undefined;
      if (!run) return methodNotAllowed(request.method, Object.keys(route).join(", "));

      if (request.headers.get(REQUESTED_WITH_HEADER) !== REQUESTED_WITH_VALUE)
        return errorResponse("forbidden", `Missing ${REQUESTED_WITH_HEADER} header`);
      if (sameOrigin && isCrossSite(request, url)) return errorResponse("forbidden", "Cross-site request refused");

      const locals = await options.locals(request);
      caller = { locals };
      const actor = options.actor?.(locals);
      const context: RequestContext = {
        request,
        url,
        locals,
        writeContext: (expectedVersion) => ({
          ...(actor !== undefined ? { actor } : {}),
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        }),
      };
      const result = await run(context);
      const response =
        result.status === 204
          ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
          : json(result.status ?? 200, result.body);
      for (const change of [...(result.change ? [result.change] : []), ...(result.changes ?? [])])
        void notify({ ...change, ...(actor !== undefined ? { actor } : {}) });
      return response;
    } catch (error) {
      return toResponse(error, caller);
    }
  }

  return { handle, routes };
}
