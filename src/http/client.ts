import {
  DEFAULT_BASE,
  isErrorEnvelope,
  MAX_MEDIA_IDS,
  mediaFilename,
  parseRetryAfter,
  REQUESTED_WITH_HEADER,
  REQUESTED_WITH_VALUE,
  UPLOAD_FILENAME_HEADER,
  type DocumentForPublishResponse,
  type DocumentsResponse,
  type DocumentSummary,
  type ErrorCode,
  type MediaJobResponse,
  type MediaUploadResult,
  type PublishCheckResponse,
  type PublishDueResponse,
  type WireArrayOp,
  type WireDocument,
  type WireMedia,
  type WireMediaField,
  type WireMediaRender,
  type WirePublishPathEntry,
  type WireWriteEntry,
  type WireRevision,
} from "./wire-types.ts";
import { MAX_DOCUMENT_KEYS } from "./limits.ts";

/** A non-2xx response from the content handlers, decoded from its error envelope (or, without one, from its status). */
export class ContentRequestError extends Error {
  /** From a `Retry-After` header, in milliseconds (`busy`). */
  readonly retryAfterMs?: number;
  /** From a `too_large` envelope: the server's limit in bytes. */
  readonly limit?: number;
  /** From a `validation` envelope: `"publish"` when the document failed the publish rule, not its schema. */
  readonly rule?: "publish";
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly issues?: unknown,
    readonly current?: WireDocument,
    details: { retryAfterMs?: number; limit?: number; rule?: "publish" } = {},
  ) {
    super(message);
    this.name = "ContentRequestError";
    if (details.retryAfterMs !== undefined) this.retryAfterMs = details.retryAfterMs;
    if (details.limit !== undefined) this.limit = details.limit;
    if (details.rule !== undefined) this.rule = details.rule;
  }
}

/** An upload progress event, as `XMLHttpRequest` and its `upload` fire it. */
export interface UploadXhrProgress {
  loaded: number;
  total: number;
  lengthComputable: boolean;
}

interface UploadXhrTarget {
  addEventListener(type: string, listener: (event: UploadXhrProgress) => void): void;
}

/** The part of `XMLHttpRequest` `uploadMedia` uses, so tests can pass their own. */
export interface UploadXhr extends UploadXhrTarget {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: Blob): void;
  abort(): void;
  readonly status: number;
  readonly responseText: string;
  getResponseHeader(name: string): string | null;
  readonly upload: UploadXhrTarget;
}

/** Options of `createContentClient`. All are optional; tests pass their own `fetch` and `xhr`. */
export interface ContentClientOptions {
  /** Where the handlers are mounted. Default `/api/content`. */
  base?: string;
  /** Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** Makes the request `uploadMedia` sends. Default: `new XMLHttpRequest()`, the only API with upload progress in every engine. */
  xhr?: () => UploadXhr;
}

/** Options of every client write: `expectedVersion` makes a stale version a `conflict` that writes nothing. */
export interface WriteOptions {
  expectedVersion?: number;
}

/** Options of `ContentClient.publish`: `at` (an ISO datetime with an offset) schedules instead of publishing now. */
export interface PublishOptions extends WriteOptions {
  at?: string;
}

/** A file to upload: a `File`, or any `Blob` with a name. */
export type MediaUploadFile = Blob & { readonly name: string };

/** Options of `ContentClient.uploadMedia`: progress callbacks and an abort signal. */
export interface MediaUploadOptions {
  /** Bytes sent so far; `total` is null when the browser can't tell. */
  onProgress?: (progress: { loaded: number; total: number | null }) => void;
  /** Every byte is sent; the server's answer is still to come. */
  onSent?: () => void;
  signal?: AbortSignal;
}

/**
 * A typed client for the content routes. Each method sends the `X-Requested-With` header and rejects with a
 * `ContentRequestError` on a non-2xx answer.
 */
export interface ContentClient {
  /** Summaries of the stored `keys`, unknown ones left out. More than 100 keys go in several requests, merged. */
  documents(keys: string[]): Promise<Record<string, DocumentSummary>>;
  /** One document, draft view, retired included. */
  document(key: string): Promise<WireDocument>;
  /** The same read with the payload published now beside it as `published`, for comparing before a publish. */
  documentForPublish(key: string): Promise<DocumentForPublishResponse>;
  field(key: string, path: string, value: unknown, options?: WriteOptions): Promise<WireDocument>;
  /**
   * Writes every entry into the draft in one request: all or nothing, validated once, one version bump. One to 100
   * entries; the server enforces the limit and the client never splits a request. An entry whose `value` is `undefined`
   * rejects with a `TypeError` before any request. Against a store without `writeFields` it rejects with
   * `route_not_found`; it never falls back to several `field` calls.
   */
  writeFields(key: string, entries: WireWriteEntry[], options?: WriteOptions): Promise<WireDocument>;
  array(key: string, path: string, op: WireArrayOp, options?: WriteOptions): Promise<WireDocument>;
  /** Publishes now, or with `at` (an ISO datetime) schedules the draft for `publishDue`. */
  publish(key: string, options?: PublishOptions): Promise<WireDocument>;
  /**
   * Puts the entries' values live without publishing the rest of the draft, and answers the published document, as
   * `publish` does: never draft content. One to 100 entries; an entry without `value` takes the draft's. A `value`
   * key holding `undefined` rejects with a `TypeError` before any request.
   */
  publishPaths(key: string, entries: WirePublishPathEntry[], options?: WriteOptions): Promise<WireDocument>;
  unpublish(key: string, options?: WriteOptions): Promise<WireDocument>;
  /** Copies a revision's payload into the draft. */
  restoreRevision(key: string, revisionId: number, options?: WriteOptions): Promise<WireDocument>;
  /** Publishes every scheduled draft due by the server's clock, reporting any that failed. */
  publishDue(): Promise<PublishDueResponse>;
  /**
   * Whether the draft passes the entry's publish rule right now, and the issues when it does not. Gated by `canEdit`
   * or `canPublish`. Asks the server; the check is not repeated by `publish`, which still refuses a failing draft.
   */
  /** Whether the draft would pass its publish rules. `signal` aborts the request (the chrome cancels a stale check). */
  publishCheck(key: string, options?: { signal?: AbortSignal }): Promise<PublishCheckResponse>;
  discard(key: string, options?: WriteOptions): Promise<WireDocument | null>;
  retire(key: string, options?: WriteOptions): Promise<WireDocument>;
  restore(key: string, options?: WriteOptions): Promise<WireDocument>;
  rename(key: string, slug: string, options?: WriteOptions): Promise<WireDocument>;
  revisions(key: string): Promise<WireRevision[]>;
  create(type: string, slug: string, payload: unknown): Promise<WireDocument>;
  /**
   * Uploads `file` for a field over `XMLHttpRequest`, streaming it from disk. Rejects with a `ContentRequestError` for
   * a non-2xx or unreadable answer, a `TypeError` when the network fails, and the signal's reason when it aborts.
   */
  uploadMedia(field: WireMediaField, file: MediaUploadFile, options?: MediaUploadOptions): Promise<MediaUploadResult>;
  /** One poll of an upload's job. `progress` is clamped to 0..1; a `Retry-After` header wins over `retryAfterMs`. */
  mediaJob(field: WireMediaField, job: string, options?: { signal?: AbortSignal }): Promise<MediaJobResponse>;
  cancelMediaJob(field: WireMediaField, job: string, options?: { signal?: AbortSignal }): Promise<void>;
  /** The render of each id the store knows, gated by `canEdit` on `key`. At most 100 ids and about 6 kB of query per request; more are split. */
  media(key: string, ids: readonly string[], options?: { signal?: AbortSignal }): Promise<Map<string, WireMediaRender>>;
}

/** Codes a status means when the body is not our envelope (a proxy's or the platform's own page). */
const STATUS_CODES: Readonly<Record<number, ErrorCode>> = { 413: "too_large", 415: "unsupported", 503: "busy" };

/** A non-2xx answer as a `ContentRequestError`, from its envelope when it has one, else from its status. */
function errorFrom(status: number, body: unknown, retryAfter: string | null): ContentRequestError {
  const retryAfterMs = headerWait(retryAfter);
  const details = retryAfterMs !== undefined ? { retryAfterMs } : {};
  if (!isErrorEnvelope(body))
    return new ContentRequestError(
      status,
      STATUS_CODES[status] ?? "internal",
      `Request failed with status ${status}`,
      undefined,
      undefined,
      details,
    );
  const { code, message, issues, current, limit, rule } = body.error;
  return new ContentRequestError(status, code, message, issues, current, {
    ...details,
    ...(rule === "publish" ? { rule } : {}),
    ...(isPositive(limit) ? { limit } : {}),
  });
}

async function decodeError(response: Response): Promise<ContentRequestError> {
  const body: unknown = await response.json().catch(() => undefined);
  return errorFrom(response.status, body, response.headers.get("Retry-After"));
}

const unreadable = (status: number, what: string) =>
  new ContentRequestError(status, "internal", `Unreadable ${what} answer`);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isPositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;
const optionalString = (value: unknown) => value === undefined || typeof value === "string";

/** A render as the wire should carry it, rebuilt with only its own keys; undefined when it is not one. */
function readRender(value: unknown): WireMediaRender | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, src, srcset, sources, width, height, poster, filename } = value;
  if (kind !== "image" && kind !== "video") return undefined;
  if (typeof src !== "string" || src.trim() === "" || !isPositiveInteger(width) || !isPositiveInteger(height))
    return undefined;
  if (!optionalString(srcset) || !optionalString(poster) || !optionalString(filename)) return undefined;
  const render: WireMediaRender = { kind, src, width, height };
  if (typeof srcset === "string") render.srcset = srcset;
  if (sources !== undefined) {
    if (!Array.isArray(sources)) return undefined;
    const read: { type: string; srcset: string }[] = [];
    for (const source of sources) {
      if (!isRecord(source) || typeof source.type !== "string" || typeof source.srcset !== "string") return undefined;
      // An entry with an empty type or srcset can't be a <source>: it is dropped, the others kept.
      if (source.type.trim() === "" || source.srcset.trim() === "") continue;
      read.push({ type: source.type, srcset: source.srcset });
    }
    render.sources = read;
  }
  if (typeof poster === "string") render.poster = poster;
  if (typeof filename === "string") render.filename = filename;
  return render;
}

function readMedia(value: unknown): WireMedia | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0) return undefined;
  const render = readRender(value.render);
  return render ? { id: value.id, render } : undefined;
}

/** A header's Retry-After in milliseconds; 0 (or a date already past) counts as absent, as a body's 0 does. */
function headerWait(header: string | null): number | undefined {
  const wait = parseRetryAfter(header, Date.now());
  return wait !== undefined && wait > 0 ? wait : undefined;
}

/** A Retry-After header wins over a body's `retryAfterMs`; either must be a positive number of milliseconds. */
function retryAfterOf(header: string | null, body: unknown): number | undefined {
  const fromHeader = headerWait(header);
  if (fromHeader !== undefined) return fromHeader;
  return isPositive(body) ? body : undefined;
}

function readUpload(status: number, body: unknown, retryAfter: string | null): MediaUploadResult | undefined {
  if (!isRecord(body)) return undefined;
  if (status === 202) {
    if (typeof body.job !== "string" || body.job.length === 0) return undefined;
    const retryAfterMs = retryAfterOf(retryAfter, body.retryAfterMs);
    return { status: "processing", job: body.job, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }
  const media = readMedia(body.media);
  return media ? { status: "ready", media } : undefined;
}

function readJob(body: unknown, retryAfter: string | null): MediaJobResponse | undefined {
  if (!isRecord(body)) return undefined;
  if (body.status === "ready") {
    const media = readMedia(body.media);
    return media ? { status: "ready", media } : undefined;
  }
  if (body.status === "failed") {
    if (typeof body.reason !== "string" || !optionalString(body.message)) return undefined;
    return {
      status: "failed",
      reason: body.reason,
      ...(typeof body.message === "string" ? { message: body.message } : {}),
    };
  }
  if (body.status !== "processing") return undefined;
  const answer: MediaJobResponse = { status: "processing" };
  if (typeof body.progress === "number" && Number.isFinite(body.progress))
    answer.progress = Math.min(1, Math.max(0, body.progress));
  const retryAfterMs = retryAfterOf(retryAfter, body.retryAfterMs);
  if (retryAfterMs !== undefined) answer.retryAfterMs = retryAfterMs;
  return answer;
}

/** Most bytes of encoded query one `GET media` carries, well under the 8 kB request line most servers take. */
export const MAX_MEDIA_QUERY_LENGTH = 6000;

/**
 * `items` split so each request names at most `max` of them and its query stays under MAX_MEDIA_QUERY_LENGTH. `base`
 * is the query's length without items; `cost` is what one item adds to it.
 */
function chunksOf(items: readonly string[], base: number, cost: (item: string) => number, max: number): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let length = base;
  for (const item of items) {
    const added = cost(item);
    // A single item longer than the cap still goes, alone: the server answers what it can.
    if (chunk.length > 0 && (chunk.length >= max || length + added > MAX_MEDIA_QUERY_LENGTH)) {
      chunks.push(chunk);
      chunk = [];
      length = base;
    }
    chunk.push(item);
    length += added;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}

/** `ids` split so each `GET media` names at most 100 ids and its query stays under MAX_MEDIA_QUERY_LENGTH. */
function mediaChunks(key: string, ids: readonly string[]): string[][] {
  const base = new URLSearchParams({ key }).toString().length;
  return chunksOf(ids, base, (id) => new URLSearchParams({ id }).toString().length + 1, MAX_MEDIA_IDS);
}

/** `keys` split so each `GET documents` names at most 100 keys and its query stays under MAX_MEDIA_QUERY_LENGTH. */
function documentChunks(keys: readonly string[]): string[][] {
  const base = "keys=".length;
  // Each key after the first adds an encoded comma (`%2C`); counting one for every key keeps the bound safe.
  return chunksOf(keys, base, (key) => new URLSearchParams({ k: key }).toString().length - 2 + 3, MAX_DOCUMENT_KEYS);
}

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The upload was aborted", "AbortError");

/**
 * A client for the content handlers, for the chrome and for scripts of your own. It sends the `X-Requested-With` header
 * every route needs.
 *
 * @example
 * ```ts
 * // createContentClient comes from @yl/editor/client
 * const content = createContentClient(); // base "/api/content", global fetch
 * const summaries = await content.documents(["pages/home"]);
 * ```
 * @see docs/http.md → Client
 */
export function createContentClient(options: ContentClientOptions = {}): ContentClient {
  const base = (options.base ?? DEFAULT_BASE).replace(/\/+$/, "");
  const fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const makeXhr = options.xhr ?? ((): UploadXhr => new XMLHttpRequest());

  // One warning per client: a route the server doesn't have is the host developer's setup, not the editor's doing.
  let warnedRoute = false;
  const noticed = (error: ContentRequestError, route: string): ContentRequestError => {
    if (error.code === "route_not_found" && !warnedRoute) {
      warnedRoute = true;
      console.warn(
        `[@yl/editor/client] ${route.split("?")[0]} answered route_not_found: the server has no such route under ${base}. ` +
          "For media, pass createContentHandlers({ media: { store, maxBytes } }).",
      );
    }
    return error;
  };

  const request = async (
    method: "GET" | "POST" | "DELETE",
    route: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Response> => {
    const headers: Record<string, string> = {
      [REQUESTED_WITH_HEADER]: REQUESTED_WITH_VALUE,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetcher(`${base}/${route}`, {
      method,
      headers,
      credentials: "same-origin",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw noticed(await decodeError(response), route);
    return response;
  };

  const send = async <Result>(method: "GET" | "POST", route: string, body?: unknown): Promise<Result> =>
    (await (await request(method, route, body)).json()) as Result;

  /** A GET whose body is hand-checked by `read`; anything it can't read is `internal`. */
  const checked = async <Result>(
    route: string,
    what: string,
    signal: AbortSignal | undefined,
    read: (body: unknown, response: Response) => Result | undefined,
  ): Promise<Result> => {
    const response = await request("GET", route, undefined, signal);
    const body: unknown = await response.json().catch(() => undefined);
    const result = read(body, response);
    if (result === undefined) throw unreadable(response.status, what);
    return result;
  };

  const fieldQuery = (field: WireMediaField, extra: Record<string, string> = {}) =>
    new URLSearchParams({ key: field.key, path: field.path, ...extra });

  const uploadMedia = (
    field: WireMediaField,
    file: MediaUploadFile,
    { onProgress, onSent, signal }: MediaUploadOptions = {},
  ): Promise<MediaUploadResult> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortReason(signal));
      const xhr = makeXhr();
      let settled = false;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        finish();
      };
      const onAbort = () => {
        if (!signal) return;
        settle(() => reject(abortReason(signal)));
        xhr.abort();
      };
      signal?.addEventListener("abort", onAbort);
      xhr.upload.addEventListener("progress", (event) => {
        if (!settled) onProgress?.({ loaded: event.loaded, total: event.lengthComputable ? event.total : null });
      });
      xhr.upload.addEventListener("load", () => {
        if (!settled) onSent?.();
      });
      const networkError = () => settle(() => reject(new TypeError("Network error during the upload")));
      xhr.addEventListener("error", networkError);
      xhr.addEventListener("timeout", networkError);
      // An abort this client didn't ask for (the browser dropped it) reads as a network error.
      xhr.addEventListener("abort", networkError);
      xhr.addEventListener("load", () =>
        settle(() => {
          const { status } = xhr;
          let body: unknown;
          try {
            body = JSON.parse(xhr.responseText);
          } catch {
            body = undefined;
          }
          const retryAfter = xhr.getResponseHeader("Retry-After");
          if (status < 200 || status >= 300) return reject(noticed(errorFrom(status, body, retryAfter), "media"));
          const result = readUpload(status, body, retryAfter);
          if (result) resolve(result);
          else reject(unreadable(status, "upload"));
        }),
      );
      xhr.open("POST", `${base}/media?${fieldQuery(field)}`);
      xhr.setRequestHeader(REQUESTED_WITH_HEADER, REQUESTED_WITH_VALUE);
      xhr.setRequestHeader("Accept", "application/json");
      if (file.type !== "") xhr.setRequestHeader("Content-Type", file.type);
      // Well-formed, so encoding can't throw; never empty (a pasted image); cut to 200 characters.
      xhr.setRequestHeader(UPLOAD_FILENAME_HEADER, encodeURIComponent(mediaFilename(file.name, file.type)));
      xhr.send(file);
    });

  const mediaChunk = async (key: string, ids: string[], signal: AbortSignal | undefined) => {
    const query = new URLSearchParams({ key });
    for (const id of ids) query.append("id", id);
    return checked(`media?${query}`, "media", signal, (body) => {
      if (!isRecord(body) || !isRecord(body.media)) return undefined;
      // An unreadable render is left out like an unknown id: one bad item must not hide the rest of the batch.
      const renders = new Map<string, WireMediaRender>();
      for (const [id, value] of Object.entries(body.media)) {
        const render = readRender(value);
        if (render) renders.set(id, render);
      }
      return renders;
    });
  };

  const post = async (route: string, body: unknown) =>
    (await send<{ document: WireDocument }>("POST", route, body)).document;

  /**
   * A write's options. The pre-1.0 shape passed `expectedVersion` as a bare number: destructured, it would be dropped
   * and the write sent with no version check, so it is refused. Called inside an async method, so it rejects.
   */
  const optionsOf = <Options extends WriteOptions>(method: string, options: Options | undefined): Partial<Options> => {
    const given: unknown = options;
    if (typeof given === "number")
      throw new TypeError(`${method}: pass { expectedVersion: ${given} } as the options object, not a bare number`);
    return options ?? {};
  };

  const read = (key: string) => send<DocumentForPublishResponse>("GET", `document?${new URLSearchParams({ key })}`);

  return {
    documents: async (keys) => {
      // Entries, then fromEntries: own data properties only, so no answer can reach a prototype setter.
      const entries: [string, DocumentsResponse["documents"][string]][] = [];
      for (const chunk of documentChunks([...new Set(keys)])) {
        const query = new URLSearchParams({ keys: chunk.join(",") });
        entries.push(...Object.entries((await send<DocumentsResponse>("GET", `documents?${query}`)).documents));
      }
      return Object.fromEntries(entries);
    },
    field: async (key, path, value, options) => {
      const { expectedVersion } = optionsOf("field", options);
      return post("field", { key, path, value, expectedVersion });
    },
    writeFields: async (key, entries, options) => {
      const { expectedVersion } = optionsOf("writeFields", options);
      // JSON drops an undefined value, which the schema would then read as a missing one: refuse it here, as the store does.
      if (entries.some((entry) => entry.value === undefined))
        throw new TypeError("writeFields: an entry's value is undefined; null is a legal value");
      return post("fields", { key, entries, expectedVersion });
    },
    array: async (key, path, op, options) => {
      const { expectedVersion } = optionsOf("array", options);
      return post("array", { key, path, op, expectedVersion });
    },
    document: async (key) => (await read(key)).document,
    documentForPublish: read,
    publish: async (key, options) => {
      const { at, expectedVersion } = optionsOf("publish", options);
      return post("publish", { key, at, expectedVersion });
    },
    publishPaths: async (key, entries, options) => {
      const { expectedVersion } = optionsOf("publishPaths", options);
      // JSON drops an undefined value, which the server would read as "take the draft's": refuse it here, as the store does.
      if (entries.some((entry) => Object.hasOwn(entry, "value") && entry.value === undefined))
        throw new TypeError("publishPaths: an entry's value is undefined; leave the key out to take the draft's value");
      return post("publish-paths", { key, entries, expectedVersion });
    },
    unpublish: async (key, options) => {
      const { expectedVersion } = optionsOf("unpublish", options);
      return post("unpublish", { key, expectedVersion });
    },
    restoreRevision: async (key, revisionId, options) => {
      const { expectedVersion } = optionsOf("restoreRevision", options);
      return post("restore-revision", { key, revisionId, expectedVersion });
    },
    publishDue: () => send<PublishDueResponse>("POST", "publish-due", {}),
    publishCheck: async (key, { signal } = {}) =>
      (await (await request("POST", "publish-check", { key }, signal)).json()) as PublishCheckResponse,
    discard: async (key, options) => {
      const { expectedVersion } = optionsOf("discard", options);
      return (await send<{ document: WireDocument | null }>("POST", "discard", { key, expectedVersion })).document;
    },
    retire: async (key, options) => {
      const { expectedVersion } = optionsOf("retire", options);
      return post("retire", { key, expectedVersion });
    },
    restore: async (key, options) => {
      const { expectedVersion } = optionsOf("restore", options);
      return post("restore", { key, expectedVersion });
    },
    rename: async (key, slug, options) => {
      const { expectedVersion } = optionsOf("rename", options);
      return post("rename", { key, slug, expectedVersion });
    },
    revisions: async (key) =>
      (await send<{ revisions: WireRevision[] }>("GET", `revisions?${new URLSearchParams({ key })}`)).revisions,
    create: (type, slug, payload) => post("create", { type, slug, payload }),
    uploadMedia,
    mediaJob: (field, job, { signal } = {}) =>
      checked(`media-job?${fieldQuery(field, { job })}`, "media-job", signal, (body, response) =>
        readJob(body, response.headers.get("Retry-After")),
      ),
    cancelMediaJob: async (field, job, { signal } = {}) => {
      await request("DELETE", `media-job?${fieldQuery(field, { job })}`, undefined, signal);
    },
    media: async (key, ids, { signal } = {}) => {
      const renders = new Map<string, WireMediaRender>();
      for (const chunk of mediaChunks(key, [...new Set(ids)]))
        for (const [id, render] of await mediaChunk(key, chunk, signal)) renders.set(id, render);
      return renders;
    },
  };
}
