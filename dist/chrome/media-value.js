import { KEY_ID } from "./dom.js";
import { findTarget } from "./media-render.js";
import { format } from "./strings.js";
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** Reads any stored value of a media field. */
export function readMediaValue(raw) {
    if (raw === null || raw === undefined)
        return { status: "empty", raw };
    if (typeof raw === "string")
        return raw.length > 0
            ? { status: "media", media: { id: raw, alt: null, decorative: false }, raw }
            : { status: "unreadable", raw };
    if (!isRecord(raw))
        return { status: "unreadable", raw };
    const id = Object.hasOwn(raw, "id") ? raw.id : undefined;
    if (typeof id !== "string" || id.length === 0)
        return { status: "unreadable", raw };
    const alt = Object.hasOwn(raw, "alt") && typeof raw.alt === "string" ? raw.alt : null;
    const decorative = Object.hasOwn(raw, "decorative") && raw.decorative === true;
    return { status: "media", media: { id, alt, decorative }, raw };
}
const OWN_KEYS = new Set(["id", "alt", "decorative"]);
/** The value to store for `media`, keeping the other keys of the stored object `raw`. */
export function writeMediaValue(media, raw) {
    const own = [
        ["id", media.id],
        ["alt", media.decorative ? "" : (media.alt ?? "")],
    ];
    if (media.decorative)
        own.push(["decorative", true]);
    const extra = isRecord(raw) ? Object.entries(raw).filter(([key]) => !OWN_KEYS.has(key)) : [];
    // fromEntries defines own properties, so a stored key named `__proto__` stays an ordinary key.
    return Object.fromEntries([...own, ...extra]);
}
/**
 * Whether two canonical values write the same `id`, `alt` and `decorative`. An alt never written (`null`) writes `""`,
 * so it equals an empty one; a decorative value's held alt is never written, so two decorative values differ only by id.
 */
export function sameMedia(a, b) {
    if (a === null || b === null)
        return a === b;
    if (a.id !== b.id || a.decorative !== b.decorative)
        return false;
    return a.decorative || (a.alt ?? "") === (b.alt ?? "");
}
/**
 * The one equality for two stored values of a media field (rule 9 of the lifecycle policy): two readable values are
 * the same when `sameMedia` says so and they keep the same other keys (so a legacy id equals its object, and a host
 * widget's change to another key is still a change); two empty ones are the same; an unreadable one only equals what
 * serialises the same.
 */
export function sameMediaValue(left, right) {
    const a = readMediaValue(left);
    const b = readMediaValue(right);
    if (a.status === "media" && b.status === "media")
        return (sameMedia(a.media, b.media) &&
            JSON.stringify(writeMediaValue(a.media, left)) === JSON.stringify(writeMediaValue(b.media, right)));
    if (a.status === "empty" && b.status === "empty")
        return true;
    return a.status === b.status && JSON.stringify(left) === JSON.stringify(right);
}
/** No alt text a reader would hear: not written or blank, and not marked decorative. */
export function isAltMissing(media) {
    return !media.decorative && (media.alt ?? "").trim() === "";
}
const TOKEN = "[a-z0-9][a-z0-9!#$&^_.+-]*";
const MIME = new RegExp(`^${TOKEN}/(\\*|${TOKEN})$`);
const EXTENSION = /^\.[a-z0-9][a-z0-9+_-]*$/;
/** Split on commas, trimmed and lower-cased; tokens that are neither a MIME type nor an extension are dropped. */
export function parseAccept(attribute) {
    if (attribute === null)
        return undefined;
    const tokens = attribute
        .split(",")
        .map((token) => token.trim().toLowerCase())
        .filter((token) => MIME.test(token) || EXTENSION.test(token));
    return tokens.length > 0 ? tokens : undefined;
}
/** Digits only, a safe integer above 0; anything else is "invalid" (ignored with a warning by the caller). */
export function parseMaxBytes(attribute) {
    if (attribute === null)
        return undefined;
    if (!/^\d+$/.test(attribute))
        return "invalid";
    const bytes = Number(attribute);
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : "invalid";
}
/** Both hints from a field element. `warn` hears a bad `data-edit-max-bytes` (the caller makes it once per field). */
export function readMediaHints(field, warn = console.warn) {
    const hints = {};
    const accept = parseAccept(field.getAttribute("data-edit-accept"));
    if (accept)
        hints.accept = accept;
    const attribute = field.getAttribute("data-edit-max-bytes");
    const maxBytes = parseMaxBytes(attribute);
    if (maxBytes === "invalid")
        warn(`[yl-editor] data-edit-max-bytes="${attribute}" is ignored: it must be a whole number of bytes above 0. ` +
            "See docs/chrome.md → Media fields.");
    else if (maxBytes !== undefined)
        hints.maxBytes = maxBytes;
    return hints;
}
/** R5's video extensions: a fixed list (M26). */
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".webm", ".mov", ".ogv"]);
/** Every token is a video MIME type (`video/*` included) or a video extension; no accept is not video. */
export function isVideoAccept(accept) {
    return (accept !== undefined &&
        accept.length > 0 &&
        accept.every((token) => (token.startsWith(".") ? VIDEO_EXTENSIONS.has(token) : token.startsWith("video/"))));
}
/**
 * The one predicate for a video field (M28, R5): its target is a `<video>`, else its `data-edit-accept` takes only
 * video. It drives the wording, hides Alt text, stores values as decorative, and silences every alt-missing surface.
 */
export function isVideoField(field) {
    return findTarget(field).kind === "video" || isVideoAccept(parseAccept(field.getAttribute("data-edit-accept")));
}
/** The accept the early refusal uses: the host's, else `video/*` for a `<video>` target (Q-H), else none. */
export function impliedAccept(field, accept) {
    if (accept)
        return accept;
    return findTarget(field).kind === "video" ? ["video/*"] : undefined;
}
/** Whether `file` matches `accept`. An empty file type is never refused here: the server decides. */
export function acceptsFile(accept, file) {
    if (!accept || file.type === "")
        return true;
    const type = file.type.toLowerCase();
    const name = file.name.toLowerCase();
    return accept.some((token) => {
        if (token.startsWith("."))
            return name.endsWith(token);
        if (token.endsWith("/*"))
            return type.startsWith(token.slice(0, -1));
        return type === token;
    });
}
/** Over the limit, not at it. */
export function isTooLarge(size, maxBytes) {
    return maxBytes !== undefined && size > maxBytes;
}
/**
 * The hidden file input's `accept`: the MIME types, or `image/*` (`video/*` on a video field, M26) when the field gives
 * none (only extensions).
 */
export function fileInputAccept(accept, video = false) {
    const types = (accept ?? []).filter((token) => !token.startsWith("."));
    if (types.length > 0)
        return types.join(",");
    return video ? "video/*" : "image/*";
}
// ---------- Formatting ----------
function validLocale(tag) {
    if (!tag)
        return undefined;
    try {
        return Intl.getCanonicalLocales(tag)[0];
    }
    catch {
        return undefined;
    }
}
/** The one locale source for media text: `document.documentElement.lang`, else the browser's. */
export function mediaLocale() {
    return (validLocale(globalThis.document?.documentElement.lang) ?? validLocale(globalThis.navigator?.language) ?? undefined);
}
const UNITS = ["kilobyte", "megabyte", "gigabyte"];
/** Bytes in 1000s, as the server's `maxBytes` counts them: `900 kB`, `12.4 MB`, `1.5 GB`. */
export function formatBytes(bytes, locale) {
    const unitFormat = (unit, value) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(value);
    if (bytes < 1000)
        return unitFormat("byte", bytes);
    let value = bytes / 1000;
    let step = 0;
    // Step up on the rounded value, so 999 960 bytes is "1 MB", not "1,000 kB".
    while (step < UNITS.length - 1 && Math.round(value * 10) / 10 >= 1000) {
        value /= 1000;
        step++;
    }
    return unitFormat(UNITS[step] ?? "gigabyte", value);
}
/** Names people know for the types a field takes. Anything else shows its subtype in upper case. */
const TYPE_NAMES = {
    "image/jpeg": "JPEG",
    "image/jpg": "JPEG",
    "image/pjpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WebP",
    "image/avif": "AVIF",
    "image/heic": "HEIC",
    "image/heif": "HEIF",
    "image/gif": "GIF",
    "image/svg+xml": "SVG",
    "image/tiff": "TIFF",
    "image/bmp": "BMP",
    "image/jxl": "JPEG XL",
    "video/mp4": "MP4",
    "video/webm": "WebM",
    "video/quicktime": "MOV",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".webp": "WebP",
    ".svg": "SVG",
    ".tif": "TIFF",
    ".tiff": "TIFF",
    ".webm": "WebM",
};
function typeName(token) {
    const known = TYPE_NAMES[token];
    if (known)
        return known;
    if (token.startsWith("."))
        return token.slice(1).toUpperCase();
    return (token.split("/")[1] ?? token).toUpperCase();
}
/** `{types}`: "JPEG, PNG or WebP" in the page's locale, `mediaAnyImage` for `image/*`, `mediaAnyVideo` for `video/*`. */
export function describeTypes(accept, strings, locale) {
    const nameOf = (token) => token === "image/*" ? strings.mediaAnyImage : token === "video/*" ? strings.mediaAnyVideo : typeName(token);
    const names = [...new Set(accept.map(nameOf))];
    return new Intl.ListFormat(locale, { type: "disjunction" }).format(names);
}
/**
 * The picker's line about what the field takes; undefined when it gives neither hint. A video field's line names the
 * types only, never the size (R5: the limit appears in the refusal and nowhere else).
 */
export function acceptsHint(hints, strings, locale, video = false) {
    const types = hints.accept ? describeTypes(hints.accept, strings, locale) : undefined;
    const limit = hints.maxBytes !== undefined && !video ? formatBytes(hints.maxBytes, locale) : undefined;
    if (types !== undefined && limit !== undefined)
        return format(strings.mediaAccepts, { types, limit });
    if (types !== undefined)
        return format(strings.mediaAcceptsTypes, { types });
    if (limit !== undefined)
        return format(strings.mediaAcceptsSize, { limit });
    return undefined;
}
/** `{ext}`: the file's extension in upper case, else its MIME subtype in upper case, else `mediaThisFile`. */
export function fileExtLabel(file, strings) {
    const extension = /\.([^.\s/\\]+)$/.exec(file.name)?.[1];
    if (extension)
        return extension.toUpperCase();
    const subtype = file.type.split("/")[1]?.split(";")[0]?.trim();
    return subtype ? subtype.toUpperCase() : strings.mediaThisFile;
}
/**
 * A file name for the row's first line, cut in the middle so the extension stays: "harbour-at-dusk-fro…final-v3.jpg".
 * At most `max` characters (code points, so a surrogate pair is never split). The full name goes in the aria-label.
 */
export function shortName(name, max = 32) {
    const characters = [...name];
    if (characters.length <= max)
        return name;
    const dot = characters.lastIndexOf(".");
    // The extension plus 8 characters before it, at least 12, leaving room for the ellipsis and one leading character.
    const tail = Math.min(max - 2, Math.max(12, dot > 0 ? characters.length - dot + 8 : 12));
    return `${characters.slice(0, max - tail - 1).join("")}…${characters.slice(-tail).join("")}`;
}
/** For `{name}` and `{reason}`: whitespace collapsed, cut to `max` characters (never inside a surrogate pair). */
export function cleanText(text, max = 200) {
    const characters = [...text.replace(/\s+/g, " ").trim()];
    return characters.length > max ? characters.slice(0, max).join("") : characters.join("");
}
// ---------- The publish diff ----------
const KEYED_PART = new RegExp(`^(.+)\\[_key=(${KEY_ID})\\]$`);
function child(node, segment) {
    if (node === null || typeof node !== "object")
        return undefined;
    const property = Array.isArray(node) && /^\d+$/.test(segment) ? Number(segment) : segment;
    return Object.hasOwn(node, property) ? node[property] : undefined;
}
/** A field path with keyed segments as the diff's index path in `payload`; undefined when an item isn't there. */
function indexPath(payload, path) {
    const out = [];
    let node = payload;
    for (const part of path.split(".")) {
        const keyed = KEYED_PART.exec(part);
        if (!keyed) {
            out.push(part);
            node = child(node, part);
            continue;
        }
        const name = keyed[1] ?? "";
        const items = child(node, name);
        const index = Array.isArray(items) ? items.findIndex((item) => child(item, "_key") === keyed[2]) : -1;
        if (index < 0)
            return undefined;
        out.push(name, String(index));
        node = items[index];
    }
    return out.join(".");
}
function valueAt(payload, path) {
    let node = payload;
    for (const segment of path.split("."))
        node = child(node, segment);
    return node;
}
/**
 * The diff with every entry under a media field's path folded into one entry at that path. `mediaPaths` are the page's
 * media field paths (keyed segments allowed); each is mapped to the diff's index path in `after`, else in `before`.
 * A media value that writes the same as before (a legacy id against its object) gets no entry.
 */
export function foldMediaDiff(entries, mediaPaths, before, after) {
    const paths = [
        ...new Set(mediaPaths.flatMap((path) => {
            const mapped = indexPath(after, path) ?? indexPath(before, path);
            return mapped === undefined ? [] : [mapped];
        })),
    ];
    const under = (entry) => paths.find((path) => entry.path === path || entry.path.startsWith(`${path}.`));
    const out = [];
    const folded = new Set();
    for (const entry of entries) {
        const path = under(entry);
        if (path === undefined) {
            out.push(entry);
            continue;
        }
        if (folded.has(path))
            continue;
        folded.add(path);
        const was = valueAt(before, path);
        const now = valueAt(after, path);
        if (sameMediaValue(was, now))
            continue;
        if (was === undefined)
            out.push({ path, kind: "added", after: now });
        else if (now === undefined)
            out.push({ path, kind: "removed", before: was });
        else
            out.push({ path, kind: "changed", before: was, after: now });
    }
    return out;
}
/** The ids a folded media entry needs names for (one batched `GET media`). */
export function mediaDiffIds(entry) {
    const ids = [entry.before, entry.after].flatMap((raw) => {
        const read = readMediaValue(raw);
        return read.status === "media" ? [read.media.id] : [];
    });
    return [...new Set(ids)];
}
const altText = (media) => (media.decorative ? "" : (media.alt ?? ""));
/**
 * One media entry as text: "new.jpg (was old.jpg)" by filename, falling back to ids when a name is unknown (the
 * publisher got a 403) or both names are equal; an alt-only change shows the alt.
 */
export function describeMediaChange(entry, nameOf, strings) {
    const was = readMediaValue(entry.before);
    const now = readMediaValue(entry.after);
    const label = (read) => read.status === "media" ? cleanText(nameOf(read.media.id) ?? read.media.id) : String(JSON.stringify(read.raw));
    if (entry.kind === "added")
        return format(strings.diffAdded, { value: label(now) });
    if (entry.kind === "removed")
        return format(strings.diffRemoved, { value: label(was) });
    if (was.status !== "media" || now.status !== "media")
        return format(strings.diffChanged, { before: label(was), after: label(now) });
    if (was.media.id === now.media.id)
        return format(strings.diffChanged, { before: altText(was.media), after: altText(now.media) });
    const before = nameOf(was.media.id);
    const after = nameOf(now.media.id);
    const byName = before !== undefined && after !== undefined && before !== after;
    return format(strings.mediaDiffValue, {
        name: cleanText(byName ? after : now.media.id),
        previous: cleanText(byName ? before : was.media.id),
    });
}
//# sourceMappingURL=media-value.js.map