import { type DocumentForPublishResponse, type DocumentSummary, type ErrorCode, type MediaJobResponse, type MediaUploadResult, type PublishCheckResponse, type PublishDueResponse, type WireArrayOp, type WireDocument, type WireMediaField, type WireMediaRender, type WirePublishPathEntry, type WireWriteEntry, type WireRevision } from "./wire-types.ts";
/** A non-2xx response from the content handlers, decoded from its error envelope (or, without one, from its status). */
export declare class ContentRequestError extends Error {
    readonly status: number;
    readonly code: ErrorCode;
    readonly issues?: unknown | undefined;
    readonly current?: WireDocument | undefined;
    /** From a `Retry-After` header, in milliseconds (`busy`). */
    readonly retryAfterMs?: number;
    /** From a `too_large` envelope: the server's limit in bytes. */
    readonly limit?: number;
    /** From a `validation` envelope: `"publish"` when the document failed the publish rule, not its schema. */
    readonly rule?: "publish";
    constructor(status: number, code: ErrorCode, message: string, issues?: unknown | undefined, current?: WireDocument | undefined, details?: {
        retryAfterMs?: number;
        limit?: number;
        rule?: "publish";
    });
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
export type MediaUploadFile = Blob & {
    readonly name: string;
};
/** Options of `ContentClient.uploadMedia`: progress callbacks and an abort signal. */
export interface MediaUploadOptions {
    /** Bytes sent so far; `total` is null when the browser can't tell. */
    onProgress?: (progress: {
        loaded: number;
        total: number | null;
    }) => void;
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
    publishCheck(key: string, options?: {
        signal?: AbortSignal;
    }): Promise<PublishCheckResponse>;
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
    mediaJob(field: WireMediaField, job: string, options?: {
        signal?: AbortSignal;
    }): Promise<MediaJobResponse>;
    cancelMediaJob(field: WireMediaField, job: string, options?: {
        signal?: AbortSignal;
    }): Promise<void>;
    /** The render of each id the store knows, gated by `canEdit` on `key`. At most 100 ids and about 6 kB of query per request; more are split. */
    media(key: string, ids: readonly string[], options?: {
        signal?: AbortSignal;
    }): Promise<Map<string, WireMediaRender>>;
}
/** Most bytes of encoded query one `GET media` carries, well under the 8 kB request line most servers take. */
export declare const MAX_MEDIA_QUERY_LENGTH = 6000;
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
export declare function createContentClient(options?: ContentClientOptions): ContentClient;
export {};
//# sourceMappingURL=client.d.ts.map