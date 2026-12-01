import { type DocumentForPublishResponse, type DocumentSummary, type ErrorCode, type MediaJobResponse, type MediaUploadResult, type PublishDueResponse, type WireArrayOp, type WireDocument, type WireMediaField, type WireMediaRender, type WireRevision } from "./wire-types.ts";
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
    constructor(status: number, code: ErrorCode, message: string, issues?: unknown | undefined, current?: WireDocument | undefined, details?: {
        retryAfterMs?: number;
        limit?: number;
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
export interface ContentClientOptions {
    /** Where the handlers are mounted. Default `/api/content`. */
    base?: string;
    /** Default: the global `fetch`. */
    fetch?: typeof fetch;
    /** Makes the request `uploadMedia` sends. Default: `new XMLHttpRequest()`, the only API with upload progress in every engine. */
    xhr?: () => UploadXhr;
}
/** A file to upload: a `File`, or any `Blob` with a name. */
export type MediaUploadFile = Blob & {
    readonly name: string;
};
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
export interface ContentClient {
    documents(keys: string[]): Promise<Record<string, DocumentSummary>>;
    /** One document, draft view, retired included. */
    document(key: string): Promise<WireDocument>;
    /** The same read with the payload published now beside it (null when none), for comparing before a publish. */
    documentForPublish(key: string): Promise<DocumentForPublishResponse>;
    field(key: string, path: string, value: unknown, expectedVersion?: number): Promise<WireDocument>;
    array(key: string, path: string, op: WireArrayOp, expectedVersion?: number): Promise<WireDocument>;
    /** Publishes now, or with `at` (an ISO datetime) schedules the draft for `publishDue`. */
    publish(key: string, options?: {
        at?: string;
        expectedVersion?: number;
    }): Promise<WireDocument>;
    unpublish(key: string, options?: {
        expectedVersion?: number;
    }): Promise<WireDocument>;
    /** Copies a revision's payload into the draft. */
    restoreRevision(key: string, revisionId: number, options?: {
        expectedVersion?: number;
    }): Promise<WireDocument>;
    /** Publishes every scheduled draft due at `now` (default: the server's clock), reporting any that failed. */
    publishDue(now?: string): Promise<PublishDueResponse>;
    discard(key: string, options?: {
        expectedVersion?: number;
    }): Promise<WireDocument | null>;
    retire(key: string): Promise<WireDocument>;
    restore(key: string): Promise<WireDocument>;
    rename(key: string, slug: string): Promise<WireDocument>;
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
export declare function createContentClient(options?: ContentClientOptions): ContentClient;
export {};
//# sourceMappingURL=client.d.ts.map