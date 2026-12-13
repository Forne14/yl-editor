/** A heading level a rich text field can allow: 2 or 3. */
export type RichTextHeading = 2 | 3;
/** Options of `sanitizeRichText` and the `richText` schema. */
export interface RichTextOptions {
    /** Heading levels the field allows. Default none: headings become paragraphs. */
    headings?: readonly RichTextHeading[];
}
/** Counts work for the linearity tests: a block-ness check, or one step of a scan down the open-element stack. */
export type Probe = (work: "holds" | "scan") => void;
/** `https:`, `http:`, `mailto:`, `tel:`, or a path on this site. Browsers ignore tabs and newlines inside a URL. */
export declare function isAllowedHref(href: string): boolean;
/**
 * Rewrites rich text HTML into the stored shape: `p`, `h2`/`h3` when allowed, `ul`/`ol` whose `li` hold paragraphs
 * and nested lists, and inside those `strong`, `em`, `br` and `a href`. Links keep only `https:`, `http:`, `mailto:`,
 * `tel:` or a path starting with one `/`; any other link keeps its text. Every other element is dropped, keeping its
 * text, except scripts, styles, embedded documents and foreign content, which go with their content. Attributes other
 * than a link's `href` are dropped. A value with no text left is `""`. Elements nested more than 100 deep are not opened: their text stays, and so
 * do the marks already open (a mark inside the same mark adds nothing). Running it twice gives the same result.
 */
export declare function sanitizeRichText(html: string, options?: RichTextOptions): string;
/** Test seam, not exported from the package: `sanitizeRichText` that calls `onVisit` for each unit of work. */
export declare function sanitizeRichTextProbed(html: string, options: RichTextOptions, onVisit: Probe): string;
//# sourceMappingURL=sanitize.d.ts.map