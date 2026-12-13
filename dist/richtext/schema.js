import { z } from "zod";
import { sanitizeRichText } from "./sanitize.js";
/**
 * A zod schema for a rich text field: a string, run through `sanitizeRichText` on every parse. A store that keeps the
 * parsed payload (the SQLite store does) stores the clean shape; any store serves it on validated reads.
 */
export function richText(options = {}) {
    return z.string().transform((html) => sanitizeRichText(html, options));
}
//# sourceMappingURL=schema.js.map