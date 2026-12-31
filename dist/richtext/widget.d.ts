import { type Strings } from "../chrome/strings.ts";
import type { Widget } from "../chrome/types.ts";
/** Options of `createRichTextWidget`. */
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
/**
 * Builds the rich text widget. Use it to override this widget's words; otherwise register `richTextWidget`. You need to
 * bundle TipTap, an optional peer dependency, and load this only where editors load the chrome.
 *
 * @example
 * ```ts
 * import { mountEditor } from "@yl/editor/chrome";
 * import { createRichTextWidget } from "@yl/editor/richtext";
 *
 * mountEditor({ widgets: { richtext: createRichTextWidget({ strings: { done: "Save" } }) } });
 * ```
 * @see docs/chrome.md → Rich text
 */
export declare function createRichTextWidget(options?: RichTextWidgetOptions): Widget;
/**
 * The rich text widget, with the words from the strings `mountEditor` was given. Register it for `richtext`, or those
 * fields fall back to a plain-text input. You need to bundle TipTap, an optional peer dependency.
 *
 * @example
 * ```ts
 * import { mountEditor } from "@yl/editor/chrome";
 * import { richTextWidget } from "@yl/editor/richtext";
 *
 * mountEditor({ widgets: { richtext: richTextWidget } });
 * ```
 * @see docs/chrome.md → Rich text
 */
export declare const richTextWidget: Widget;
//# sourceMappingURL=widget.d.ts.map