import { type RichTextHeading } from "./sanitize.ts";
/** The heading levels a field allows: `data-edit-headings="2 3"`. */
export declare function headingLevels(target: HTMLElement): RichTextHeading[];
/**
 * Already-sanitised HTML as nodes owned by `doc`. Parsed in an inert document and imported, so the live page never
 * sees `innerHTML` and nothing in the markup runs while it is parsed.
 */
export declare function parseRichText(html: string, doc: Document): Node[];
/** Replaces the field's content with `html`, sanitised to the stored shape and the headings the field allows. */
export declare function renderRichText(target: HTMLElement, html: string): void;
//# sourceMappingURL=render.d.ts.map