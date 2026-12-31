import type { ContentClient } from "../http/client.ts";
import type { WireMedia, WireMediaRender } from "../http/wire-types.ts";
import { type CanonicalMedia } from "./media-value.ts";
import { type VideoRenderWarning } from "./video-render-core.ts";
export type MediaTarget = {
    kind: "img";
    field: HTMLElement;
    img: HTMLImageElement;
} | {
    kind: "picture";
    field: HTMLElement;
    picture: HTMLPictureElement;
    img: HTMLImageElement;
} | {
    kind: "empty";
    field: HTMLElement;
} | {
    kind: "video";
    field: HTMLElement;
    video: HTMLVideoElement;
} | {
    kind: "none";
    field: HTMLElement;
    reason: "other" | "many" | "nested" | "picture-without-img";
};
/**
 * What the content render of `field` targets, from its markup now: the field itself when it is an `<img>`, `<picture>`
 * or `<video>`; else its one candidate (an `<img>` inside a `<picture>` counts as the picture); an empty wrapper; or
 * none (other content, several candidates, a nested media field, a `<picture>` without an `<img>`).
 */
export declare function findTarget(field: HTMLElement): MediaTarget;
export type MediaWarningKind = "other" | "nested" | "picture" | "lazy" | "inline" | "art" | "item" | "kind" | "video-src" | "autoplay" | "poster" | "srcset";
export type MediaWarnings = (field: Element, kind: MediaWarningKind, message: string) => void;
/** Warns once per field element per kind. Make one per mount, so a rescan doesn't repeat a warning but a new mount does. */
export declare function createMediaWarnings(): MediaWarnings;
/** findTarget plus the warnings about the field's markup. Call at scan, attach, swap and refresh. */
export declare function checkMediaField(field: HTMLElement, warn: MediaWarnings): MediaTarget;
/** The image or video a target shows; undefined for an empty field or one with no single target. */
export declare function mediaElement(target: MediaTarget): HTMLImageElement | HTMLVideoElement | undefined;
/** What the popover opens under: the field, or its target's element when the field has no client rects. */
export declare function anchorElement(field: HTMLElement): Element;
/**
 * The element whose rendered box a field is seen as: the one place that decides it for the badge, the "!" signs, their
 * tracking and Go to field's scroll (#102). A media field laid out inline (as a `<picture>` is by default) or with
 * `display: contents` has a box that isn't its image's (a line's, or none): it is seen as its image or video, if that
 * has a size. Every other field, a block wrapper or block `<picture>` included, is its own box, which its outline is drawn
 * on. Read from the markup and the layout at each call, so ask again after a render.
 */
export declare function seenBox(field: HTMLElement): Element;
/** The current value's preview, with no request: the image's currentSrc, else its src attribute, else none (the tile). */
export declare function previewSource(target: MediaTarget): string | null;
export type MarkupChange = {
    type: "attribute";
    element: Element;
    name: string;
    before: string | null;
} | {
    type: "insert";
    node: Node;
} | {
    type: "remove";
    node: Node;
    parent: Node;
    next: Node | null;
};
export interface MediaWrite {
    readonly field: HTMLElement;
    readonly changes: readonly MarkupChange[];
    /** The `<video>` a video write was made on: given back by the video rules (M3, M4). */
    readonly video?: HTMLVideoElement;
}
/** Whether `field` shows nothing: an empty wrapper ("image"), or a video with no src and no `<source src>` (Q-I). */
export declare function emptyKind(field: HTMLElement): "image" | "video" | undefined;
/**
 * Matches data-cms-empty to the wrapper, on a dressed field only. Call after a cancelled cms:change too. A `<video>`
 * field never gets it (Q-I: its description says it is empty).
 */
export declare function refreshEmpty(field: HTMLElement): void;
/**
 * Dresses `field` with data-cms-empty while it is an empty wrapper; its value is `text` (`mediaAdd`), or `videoText`
 * (`mediaAddVideo`) on a wrapper of an empty `<video>`, which the stylesheet's `::before` shows. The closure gives the
 * attribute back.
 */
export declare function markEmpty(field: HTMLElement, text?: string, videoText?: string): () => void;
/**
 * Writes `value` with `render` into `target`, within the rules at the top of this file, and returns every change so
 * restoreRender can give it back. `render` null (unresolved) or of the other kind writes nothing, except an alt-only
 * change (`previous` has the same id), which needs no render. `warn` hears a video render's warnings.
 */
export declare function applyRender(target: MediaTarget, render: WireMediaRender | null | undefined, value: CanonicalMedia | null, options?: {
    previous?: CanonicalMedia | null;
    warn?: (kind: VideoRenderWarning) => void;
}): MediaWrite;
/** Gives back what `write` changed, in reverse order. */
export declare function restoreRender(write: MediaWrite): void;
export interface MediaChangeDetail {
    key: string;
    path: string;
    value: unknown;
    /** The render shown; null when it couldn't be resolved, undefined when there is no value. */
    render: WireMediaRender | null | undefined;
}
/** Fires the bubbling, cancelable `cms:change` for a media field. False when a listener called preventDefault(). */
export declare function dispatchMediaChange(field: HTMLElement, detail: MediaChangeDetail): boolean;
export interface MediaRenderRequest {
    /** What the ticket belongs to: the field record (one per element per scan). */
    record: object;
    field: HTMLElement;
    key: string;
    path: string;
    value: unknown;
    /** The value the field showed before, for the alt-only rule. */
    previous?: unknown;
}
export type MediaRenderResult = {
    status: "written";
    write: MediaWrite;
} | {
    status: "prevented";
} | {
    status: "unresolved";
} | {
    status: "skipped";
} | {
    status: "stale";
};
export interface MediaRenderer {
    /** The render of `id` this session has for document `key`, if any. */
    cached(key: string, id: string): WireMediaRender | undefined;
    /** Caches a ready answer's render for the document the upload was for. */
    remember(key: string, media: WireMedia): void;
    /** The renders of `ids` the store knows, batched per microtask; rejects when the request fails (a 403, say). */
    resolve(key: string, ids: readonly string[]): Promise<Map<string, WireMediaRender>>;
    /** Fires cms:change for `value`, then writes it unless prevented, stale, unresolved or unsupported. */
    render(request: MediaRenderRequest): Promise<MediaRenderResult>;
    /** Takes a ticket and fires cms:change with `render: undefined`, writing nothing: a repaint with nothing to show. */
    announce(request: MediaRenderRequest): void;
    /**
     * Takes a ticket, fires cms:change with the cached render (null when none is cached; undefined for no value), then
     * gives `writes` back in reverse unless a listener prevented it. No lookup. True when it gave them back.
     */
    restore(request: MediaRenderRequest, writes: readonly MediaWrite[]): boolean;
    /** Aborts what is in flight; no render, cms:change or cache write after it. */
    destroy(): void;
}
export interface MediaRendererOptions {
    client: Pick<ContentClient, "media">;
    warn?: MediaWarnings;
}
export declare function createMediaRenderer({ client, warn }: MediaRendererOptions): MediaRenderer;
//# sourceMappingURL=media-render.d.ts.map