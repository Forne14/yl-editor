import { type Strings } from "../chrome/strings.ts";
import type { Widget } from "../chrome/types.ts";
export interface RichTextWidgetOptions {
    /** Overrides for this widget's words, on top of the strings `mountEditor` was given. */
    strings?: Partial<Strings>;
}
/**
 * What the editor typed as a link address, made into one: an email address gets `mailto:`, and a bare domain
 * (`example.com`, `example.com:8080/menu`) gets `https://`. A path or anything with a scheme is taken as written.
 */
export declare function normaliseHref(input: string): string;
/**
 * Pasted HTML without `style` attributes or `<style>` elements. ProseMirror parses a paste in a detached document,
 * where a strict `style-src` still refuses them and reports each one. Nothing styled survives the schema anyway. Google
 * Docs wraps a whole paste in `<b style="font-weight:normal">`, which only the style says isn't bold, so that wrapper
 * becomes a `<span>` first.
 */
export declare function stripInlineStyles(html: string): string;
export declare function createRichTextWidget(options?: RichTextWidgetOptions): Widget;
/** The rich text widget with the editor's strings. */
export declare const richTextWidget: Widget;
//# sourceMappingURL=widget.d.ts.map