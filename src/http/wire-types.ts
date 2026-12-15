/**
 * The wire contract as plain types and constants, with no runtime imports, so a browser client can use it without
 * pulling in zod or the core. The zod request schemas live in `wire.ts`.
 */

/** The header every request must carry. A browser cannot send it cross-origin without passing a CORS preflight. */
export const REQUESTED_WITH_HEADER = "X-Requested-With";
/**
 * The value `X-Requested-With` needs. The handlers refuse a request that has the header with any other value, or lacks
 * it.
 */
export const REQUESTED_WITH_VALUE = "yl-editor";

/** Where the handlers and the client look for the routes unless told otherwise. */
export const DEFAULT_BASE = "/api/content";

/** A `StoredDocument` as it travels as JSON. Kept structurally identical to `StoredDocument` (checked in `wire.ts`). */
export interface WireDocument {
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
  version: number;
  scheduledAt: string | null;
}

/** An array operation as sent to `array`. Same shape as the core's `ArrayOp`. */
export type WireArrayOp =
  | { kind: "insert"; index: number; value: unknown }
  | { kind: "move"; from: number; to: number }
  | { kind: "remove"; index: number };

/**
 * One document in the `GET documents` answer: its version, state and what the caller may do with it. It carries no
 * payload.
 */
export interface DocumentSummary {
  key: string;
  type: string;
  version: number;
  isDraft: boolean;
  draftUpdatedAt: string | null;
  publishedAt: string | null;
  access: { edit: boolean; publish: boolean };
}

/** Body of `GET documents`: a summary for each requested key the server found, by key. */
export interface DocumentsResponse {
  documents: Record<string, DocumentSummary>;
}

/** Response of the POST routes that return one document. */
export interface DocumentResponse {
  document: WireDocument;
}

/**
 * The payload published now, whatever the draft says. `none`: nothing is published (never, or unpublished). `ok`: its
 * payload, a stored JSON `null` included. `unreadable`: the store could not read it (an unparseable column), with its
 * stored text, so a client never takes it for a first publish.
 */
export type WirePublished =
  { state: "none" } | { state: "ok"; payload: unknown } | { state: "unreadable"; text: string };

/** Response of `GET document`. */
export interface DocumentForPublishResponse {
  document: WireDocument;
  /** The payload published now beside the draft view, for comparing before a publish. */
  published: WirePublished;
}

/**
 * A due document `publish-due` could not publish. It stays scheduled and is retried on the next run, except with
 * `rule: "publish"`: it failed the publish rule, its schedule is cleared and it is not retried.
 */
export interface PublishDueFailure {
  key: string;
  code: ErrorCode;
  message: string;
  rule?: "publish";
}

/**
 * One thing keeping a draft from going live, as `publish-check` reports it. `path` is the zod issue path. `field` is
 * that path as a page writes it (docs/paths.md), keyed wherever a step lands on an item carrying `_key` in the draft
 * checked (`team[_key=a].photo`), else by index (`team.1.photo`); "" for the whole document.
 */
export interface PublishCheckIssue {
  path: (string | number)[];
  field: string;
  message: string;
}

/** Response of `publish-check`: whether the draft passes the publish rule, and what it lacks when it does not. */
export type PublishCheckResponse = { ready: true } | { ready: false; issues: PublishCheckIssue[] };

/** Response of `publish-due`: every document it published, in the order they were due, and those that failed. */
export interface PublishDueResponse {
  documents: WireDocument[];
  failed: PublishDueFailure[];
}

/** Body of `discard`. `document` is null when discarding deleted the document. */
export interface DiscardResponse {
  document: WireDocument | null;
}

/** A `Revision` as it travels as JSON. */
export interface WireRevision {
  id: number;
  action: "publish" | "retire" | "restore" | "rename" | "restore_revision" | "unpublish";
  slug: string;
  payload: unknown;
  actor: string | null;
  createdAt: string;
  /** The registry version `payload` was written under, or null when unknown. Read-only; `payload` is as stored. */
  payloadVersion: number | null;
}

/** Body of `GET revisions`. */
export interface RevisionsResponse {
  revisions: WireRevision[];
}

/** The header `POST media` reads the file's name from, URI-encoded. */
export const UPLOAD_FILENAME_HEADER = "X-Upload-Filename";

/** Most ids one `GET media` request may name, after deduping. */
export const MAX_MEDIA_IDS = 100;

/** A `MediaRender` as it travels as JSON. Kept structurally identical to the core's `MediaRender` (checked in `wire.ts`). */
export interface WireMediaRender {
  kind: "image" | "video";
  src: string;
  srcset?: string;
  sources?: { type: string; srcset: string }[];
  width: number;
  height: number;
  poster?: string;
  filename?: string;
}

/** A stored media item on the wire: its id and render. The store's variants never leave the server. */
export interface WireMedia {
  id: string;
  render: WireMediaRender;
}

/** The field an upload is for. Same shape as the core's `MediaFieldRef`. */
export interface WireMediaField {
  key: string;
  path: string;
}

/** What the client's `uploadMedia` resolves to: the `201` or the `202`, told apart by `status`. */
export type MediaUploadResult =
  { status: "ready"; media: WireMedia } | { status: "processing"; job: string; retryAfterMs?: number };

/** Body of a `201` from `POST media`: stored now. */
export interface MediaUploadReadyResponse {
  media: WireMedia;
}

/** Body of a `202` from `POST media`: still processing; poll `GET media-job`. */
export interface MediaUploadProcessingResponse {
  job: string;
  retryAfterMs?: number;
}

/** Body of `GET media-job`. `progress` is 0..1. */
export type MediaJobResponse =
  | { status: "processing"; progress?: number; retryAfterMs?: number }
  | { status: "ready"; media: WireMedia }
  | { status: "failed"; reason: string; message?: string };

/** One entry of `publish-paths`, as it travels: a path, and optionally the value that goes live at it. */
export interface WirePublishPathEntry {
  path: string;
  /** Left out, the draft's value at `path` goes live. */
  value?: unknown;
}

/** One entry of `fields`, as it travels: a path and the value written there. `value` is required; `null` is legal. */
export interface WireWriteEntry {
  path: string;
  value: unknown;
}

/** Body of `GET media`: the render of every id the store knows. Unknown ids are left out. */
export interface MediaResolveResponse {
  media: Record<string, WireMediaRender>;
}

/** The `code` of an error envelope. docs/http.md → Errors gives each one's HTTP status. */
export type ErrorCode =
  | "forbidden"
  | "not_found"
  | "route_not_found"
  | "job_not_found"
  | "conflict"
  | "validation"
  | "path"
  | "state"
  | "slug"
  | "bad_request"
  | "method_not_allowed"
  | "too_large"
  | "unsupported"
  | "busy"
  | "internal";

/** The HTTP status of each `ErrorCode`. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  forbidden: 403,
  not_found: 404,
  route_not_found: 404,
  job_not_found: 404,
  conflict: 409,
  validation: 422,
  path: 400,
  state: 409,
  slug: 400,
  bad_request: 400,
  method_not_allowed: 405,
  too_large: 413,
  unsupported: 415,
  busy: 503,
  internal: 500,
};

/** The JSON body of every non-2xx answer from the handlers. */
export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    issues?: unknown;
    /** On `validation`: `"publish"` when the document failed the entry's publish rule rather than its schema. */
    rule?: "publish";
    /** On `conflict`, for a caller that passes `canEdit`: the document as it is now (draft view), so the client
     * can offer "take theirs". Left out for a caller who may only publish. */
    current?: WireDocument;
    /** On `too_large`: the limit in bytes, when the server knows it. */
    limit?: number;
  };
}

/**
 * A `Retry-After` header in milliseconds: delay-seconds or an HTTP date (counted from `now`, never negative).
 * Undefined when absent or unreadable. Not clamped: callers apply their own bounds.
 */
export function parseRetryAfter(value: string | null | undefined, now: number): number | undefined {
  const text = value?.trim() ?? "";
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  // Every HTTP-date form starts with a day name; anything else Date.parse might take is not one.
  if (!/^[A-Za-z]{3}/.test(text)) return undefined;
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Most characters (code points) a media filename keeps. */
export const MAX_FILENAME_LENGTH = 200;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const TYPE_EXTENSIONS: Readonly<Record<string, string>> = { jpeg: "jpg", "svg+xml": "svg", "x-icon": "ico" };

/**
 * The name `POST media` sends and stores for a file: well-formed (a lone surrogate, which `encodeURIComponent` throws
 * on, becomes U+FFFD); an empty or blank name becomes `image.<ext from type>` (`image` when the type is unknown); cut
 * to 200 characters, keeping the extension. Still untrusted: it may hold path separators or anything else.
 */
export function mediaFilename(name: string, type: string): string {
  const wellFormed = name.replace(LONE_SURROGATE, "�");
  if (wellFormed.trim() === "") {
    const subtype = type.split(";")[0]?.split("/")[1]?.trim().toLowerCase() ?? "";
    const extension = TYPE_EXTENSIONS[subtype] ?? (/^[a-z0-9]{1,10}$/.test(subtype) ? subtype : "");
    return extension === "" ? "image" : `image.${extension}`;
  }
  const characters = [...wellFormed];
  if (characters.length <= MAX_FILENAME_LENGTH) return wellFormed;
  const dot = characters.lastIndexOf(".");
  const extension = dot > 0 && characters.length - dot <= 20 ? characters.slice(dot) : [];
  return [...characters.slice(0, MAX_FILENAME_LENGTH - extension.length), ...extension].join("");
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** True when `value` is an error envelope with a known code. */
export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (!isObject(value) || !isObject(value.error)) return false;
  const { code, message, current, limit } = value.error;
  return (
    typeof code === "string" &&
    Object.hasOwn(ERROR_STATUS, code) &&
    typeof message === "string" &&
    (current === undefined || isObject(current)) &&
    (limit === undefined || typeof limit === "number")
  );
}
