import { type Access, type AccessVerdict, type ContentStore, type MaybePromise, type MediaStore, type SchemaRegistry, type StoredDocument } from "../types.ts";
/**
 * What a successful write did. `field` and `array` are draft edits, the rest are document lifecycle steps.
 * `schedule` is `publish` with `at`: nothing went live, and its `document` is the scheduled draft. `publish` always
 * means content went live, from `publish`, `publish-paths` or `publish-due`.
 */
export type ChangeAction = "create" | "field" | "array" | "publish" | "schedule" | "unpublish" | "discard" | "retire" | "restore" | "rename" | "restore_revision";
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
    publishDue?: {
        authorize: (locals: unknown) => MaybePromise<AccessVerdict>;
    };
    /**
     * Enables `POST media`, `GET media`, `GET media-job` and `DELETE media-job`, gated by `canEdit` on the document the
     * field is in. `maxBytes` caps an upload: a larger declared length is refused before the body is read, and a body
     * that grows past it is cut off. Without the option those routes are `404`.
     */
    media?: {
        store: MediaStore;
        maxBytes: number;
    };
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
    routes: readonly {
        method: string;
        name: string;
    }[];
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
export declare function createContentHandlers(options: ContentHandlerOptions): ContentHandlers;
//# sourceMappingURL=handlers.d.ts.map