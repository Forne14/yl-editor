export type RichTextHeading = 2 | 3;
export interface RichTextOptions {
    /** Heading levels the field allows. Default none: headings become paragraphs. */
    headings?: readonly RichTextHeading[];
}
/** `https:`, `http:`, `mailto:`, `tel:`, or a path on this site. Browsers ignore tabs and newlines inside a URL. */
export declare function isAllowedHref(href: string): boolean;
/**
 * Rewrites rich text HTML into the stored shape: `p`, `h2`/`h3` when allowed, `ul`/`ol` whose `li` hold paragraphs
 * and nested lists, and inside those `strong`, `em`, `br` and `a href`. Links keep only `https:`, `http:`, `mailto:`,
 * `tel:` or a path starting with one `/`; any other link keeps its text. Every other element is dropped, keeping its
 * text, except scripts, styles, embedded documents and foreign content, which go with their content. Attributes other
 * than a link's `href` are dropped. A value with no text left is `""`. Running it twice gives the same result.
 */
export declare function sanitizeRichText(html: string, options?: RichTextOptions): string;
//# sourceMappingURL=sanitize.d.ts.map