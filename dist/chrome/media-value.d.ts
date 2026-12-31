import type { DiffEntry } from "../diff.ts";
import { type Strings } from "./strings.ts";
/** A stored media value read into one form. `alt` is null when the value never wrote one (a bare id, `{ id }`). */
export interface CanonicalMedia {
    id: string;
    alt: string | null;
    /** When true, `alt` is held for the editor (unticking Decorative gives it back) but written as `""`. */
    decorative: boolean;
}
export type MediaRead = {
    status: "empty";
    raw: null | undefined;
} | {
    status: "media";
    media: CanonicalMedia;
    raw: unknown;
} | {
    status: "unreadable";
    raw: unknown;
};
/** Reads any stored value of a media field. */
export declare function readMediaValue(raw: unknown): MediaRead;
/** The value to store for `media`, keeping the other keys of the stored object `raw`. */
export declare function writeMediaValue(media: CanonicalMedia, raw?: unknown): Record<string, unknown>;
/**
 * Whether two canonical values write the same `id`, `alt` and `decorative`. An alt never written (`null`) writes `""`,
 * so it equals an empty one; a decorative value's held alt is never written, so two decorative values differ only by id.
 */
export declare function sameMedia(a: CanonicalMedia | null, b: CanonicalMedia | null): boolean;
/**
 * The one equality for two stored values of a media field (rule 9 of the lifecycle policy): two readable values are
 * the same when `sameMedia` says so and they keep the same other keys (so a legacy id equals its object, and a host
 * widget's change to another key is still a change); two empty ones are the same; an unreadable one only equals what
 * serialises the same.
 */
export declare function sameMediaValue(left: unknown, right: unknown): boolean;
/** No alt text a reader would hear: not written or blank, and not marked decorative. */
export declare function isAltMissing(media: CanonicalMedia): boolean;
export interface MediaHints {
    accept?: readonly string[];
    maxBytes?: number;
}
/** Split on commas, trimmed and lower-cased; tokens that are neither a MIME type nor an extension are dropped. */
export declare function parseAccept(attribute: string | null): readonly string[] | undefined;
/** Digits only, a safe integer above 0; anything else is "invalid" (ignored with a warning by the caller). */
export declare function parseMaxBytes(attribute: string | null): number | undefined | "invalid";
/** Both hints from a field element. `warn` hears a bad `data-edit-max-bytes` (the caller makes it once per field). */
export declare function readMediaHints(field: Element, warn?: (message: string) => void): MediaHints;
/** Every token is a video MIME type (`video/*` included) or a video extension; no accept is not video. */
export declare function isVideoAccept(accept: readonly string[] | undefined): boolean;
/**
 * The one predicate for a video field (M28, R5): its target is a `<video>`, else its `data-edit-accept` takes only
 * video. It drives the wording, hides Alt text, stores values as decorative, and silences every alt-missing surface.
 */
export declare function isVideoField(field: HTMLElement): boolean;
/** The accept the early refusal uses: the host's, else `video/*` for a `<video>` target (Q-H), else none. */
export declare function impliedAccept(field: HTMLElement, accept: readonly string[] | undefined): readonly string[] | undefined;
/** Whether `file` matches `accept`. An empty file type is never refused here: the server decides. */
export declare function acceptsFile(accept: readonly string[] | undefined, file: {
    name: string;
    type: string;
}): boolean;
/** Over the limit, not at it. */
export declare function isTooLarge(size: number, maxBytes: number | undefined): boolean;
/**
 * The hidden file input's `accept`: the MIME types, or `image/*` (`video/*` on a video field, M26) when the field gives
 * none (only extensions).
 */
export declare function fileInputAccept(accept: readonly string[] | undefined, video?: boolean): string;
/** The one locale source for media text: `document.documentElement.lang`, else the browser's. */
export declare function mediaLocale(): string | undefined;
/** Bytes in 1000s, as the server's `maxBytes` counts them: `900 kB`, `12.4 MB`, `1.5 GB`. */
export declare function formatBytes(bytes: number, locale?: string): string;
/** `{types}`: "JPEG, PNG or WebP" in the page's locale, `mediaAnyImage` for `image/*`, `mediaAnyVideo` for `video/*`. */
export declare function describeTypes(accept: readonly string[], strings: Strings, locale?: string): string;
/**
 * The picker's line about what the field takes; undefined when it gives neither hint. A video field's line names the
 * types only, never the size (R5: the limit appears in the refusal and nowhere else).
 */
export declare function acceptsHint(hints: MediaHints, strings: Strings, locale?: string, video?: boolean): string | undefined;
/** `{ext}`: the file's extension in upper case, else its MIME subtype in upper case, else `mediaThisFile`. */
export declare function fileExtLabel(file: {
    name: string;
    type: string;
}, strings: Strings): string;
/**
 * A file name for the row's first line, cut in the middle so the extension stays: "harbour-at-dusk-fro…final-v3.jpg".
 * At most `max` characters (code points, so a surrogate pair is never split). The full name goes in the aria-label.
 */
export declare function shortName(name: string, max?: number): string;
/** For `{name}` and `{reason}`: whitespace collapsed, cut to `max` characters (never inside a surrogate pair). */
export declare function cleanText(text: string, max?: number): string;
/**
 * The diff with every entry under a media field's path folded into one entry at that path. `mediaPaths` are the page's
 * media field paths (keyed segments allowed); each is mapped to the diff's index path in `after`, else in `before`.
 * A media value that writes the same as before (a legacy id against its object) gets no entry.
 */
export declare function foldMediaDiff(entries: readonly DiffEntry[], mediaPaths: readonly string[], before: unknown, after: unknown): DiffEntry[];
/** The ids a folded media entry needs names for (one batched `GET media`). */
export declare function mediaDiffIds(entry: DiffEntry): string[];
/**
 * One media entry as text: "new.jpg (was old.jpg)" by filename, falling back to ids when a name is unknown (the
 * publisher got a 403) or both names are equal; an alt-only change shows the alt.
 */
export declare function describeMediaChange(entry: DiffEntry, nameOf: (id: string) => string | undefined, strings: Strings): string;
//# sourceMappingURL=media-value.d.ts.map