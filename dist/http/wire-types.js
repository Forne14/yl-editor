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
/** The header `POST media` reads the file's name from, URI-encoded. */
export const UPLOAD_FILENAME_HEADER = "X-Upload-Filename";
/** Most ids one `GET media` request may name, after deduping. */
export const MAX_MEDIA_IDS = 100;
/** The HTTP status of each `ErrorCode`. */
export const ERROR_STATUS = {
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
/**
 * A `Retry-After` header in milliseconds: delay-seconds or an HTTP date (counted from `now`, never negative).
 * Undefined when absent or unreadable. Not clamped: callers apply their own bounds.
 */
export function parseRetryAfter(value, now) {
    const text = value?.trim() ?? "";
    if (/^\d+$/.test(text))
        return Number(text) * 1000;
    // Every HTTP-date form starts with a day name; anything else Date.parse might take is not one.
    if (!/^[A-Za-z]{3}/.test(text))
        return undefined;
    const date = Date.parse(text);
    return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
/** Most characters (code points) a media filename keeps. */
export const MAX_FILENAME_LENGTH = 200;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const TYPE_EXTENSIONS = { jpeg: "jpg", "svg+xml": "svg", "x-icon": "ico" };
/**
 * The name `POST media` sends and stores for a file: well-formed (a lone surrogate, which `encodeURIComponent` throws
 * on, becomes U+FFFD); an empty or blank name becomes `image.<ext from type>` (`image` when the type is unknown); cut
 * to 200 characters, keeping the extension. Still untrusted: it may hold path separators or anything else.
 */
export function mediaFilename(name, type) {
    const wellFormed = name.replace(LONE_SURROGATE, "�");
    if (wellFormed.trim() === "") {
        const subtype = type.split(";")[0]?.split("/")[1]?.trim().toLowerCase() ?? "";
        const extension = TYPE_EXTENSIONS[subtype] ?? (/^[a-z0-9]{1,10}$/.test(subtype) ? subtype : "");
        return extension === "" ? "image" : `image.${extension}`;
    }
    const characters = [...wellFormed];
    if (characters.length <= MAX_FILENAME_LENGTH)
        return wellFormed;
    const dot = characters.lastIndexOf(".");
    const extension = dot > 0 && characters.length - dot <= 20 ? characters.slice(dot) : [];
    return [...characters.slice(0, MAX_FILENAME_LENGTH - extension.length), ...extension].join("");
}
const isObject = (value) => typeof value === "object" && value !== null;
/** True when `value` is an error envelope with a known code. */
export function isErrorEnvelope(value) {
    if (!isObject(value) || !isObject(value.error))
        return false;
    const { code, message, current, limit } = value.error;
    return (typeof code === "string" &&
        Object.hasOwn(ERROR_STATUS, code) &&
        typeof message === "string" &&
        (current === undefined || isObject(current)) &&
        (limit === undefined || typeof limit === "number"));
}
//# sourceMappingURL=wire-types.js.map