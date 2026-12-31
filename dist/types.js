import { z } from "zod";
const index = z.number().int().nonnegative();
/** The zod schema of an array operation: `insert` at an index, `move` between indexes, or `remove` an index. */
export const ArrayOpSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("insert"), index, value: z.unknown() }),
    z.object({ kind: z.literal("move"), from: index, to: index }),
    z.object({ kind: z.literal("remove"), index }),
]);
/** The zod schema of a `Revision`. */
export const RevisionSchema = z.object({
    id: z.number().int(),
    action: z.enum(["publish", "retire", "restore", "rename", "restore_revision", "unpublish"]),
    slug: z.string(),
    payload: z.unknown(),
    createdAt: z.string(),
    actor: z.string().nullable(),
    payloadVersion: z.number().int().nullable(),
});
/**
 * Thrown by `MediaStore.accept` or `upload` to refuse a file. The handlers map it to a status: `too_large` 413,
 * `unsupported` 415, `invalid` 400 (`bad_request`), `busy` 503 with `Retry-After`. The message reaches the editor.
 */
export class MediaRefusal extends Error {
    name = "MediaRefusal";
    code;
    detail;
    constructor(code, message, detail = {}) {
        super(message);
        this.code = code;
        this.detail = detail;
    }
}
/**
 * The zod schema of a `media` field's value: `{ id, alt }`, or `{ id, alt: "", decorative: true }`. Alt text is
 * content, drafted and published with the page; the value never holds URLs or variants. Use `mediaValue().nullable()`
 * for a field that may be empty. Refuses `decorative: true` with alt text, and any other key.
 */
export function mediaValue() {
    return z
        .strictObject({ id: z.string().min(1), alt: z.string(), decorative: z.boolean().optional() })
        .refine((value) => value.decorative !== true || value.alt === "", {
        message: "A decorative image has no alt text",
        path: ["alt"],
    });
}
/** Thrown when a payload does not match its schema. `issues` holds the zod issues, with paths from the payload root. */
export class ContentValidationError extends Error {
    key;
    issues;
    constructor(key, issues) {
        super(`Document ${key} does not match its schema: ${issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        this.key = key;
        this.issues = issues;
        this.name = "ContentValidationError";
    }
}
/**
 * Thrown when a payload that would go live fails its entry's `publishSchema`. A `ContentValidationError`, so existing
 * `instanceof` checks still catch it; on the wire it is the `validation` error with `rule: "publish"`.
 */
export class PublishRuleError extends ContentValidationError {
    constructor(key, issues) {
        super(key, issues);
        this.name = "PublishRuleError";
    }
}
/** Thrown for a malformed path, a forbidden segment, or a path that does not fit the payload. */
export class PathError extends Error {
    name = "PathError";
}
/** Thrown when no document has the key, or a revision does not belong to it. */
export class DocumentNotFoundError extends Error {
    key;
    constructor(key) {
        super(`No document ${key}`);
        this.key = key;
        this.name = "DocumentNotFoundError";
    }
}
/** Thrown when the document is in the wrong state for the call, such as unpublishing a document never published. */
export class DocumentStateError extends Error {
    name = "DocumentStateError";
}
/** A write carried an `expectedVersion` that no longer matches the stored document. */
export class ConflictError extends Error {
    key;
    expected;
    actual;
    constructor(key, expected, actual) {
        super(`Document ${key} is at version ${actual}, not the expected ${expected}`);
        this.key = key;
        this.expected = expected;
        this.actual = actual;
        this.name = "ConflictError";
    }
}
/** A slug that is not lower-case words joined by single hyphens. */
export class SlugError extends Error {
    slug;
    constructor(slug) {
        super(`Invalid slug ${JSON.stringify(slug)}: use lower-case letters and digits joined by single hyphens`);
        this.slug = slug;
        this.name = "SlugError";
    }
}
//# sourceMappingURL=types.js.map