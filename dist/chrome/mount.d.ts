import type { EditorHandle, EditorOptions } from "./types.ts";
/**
 * Starts the editor on the page. It scans `root` for `[data-edit-field]`, loads those documents (100 keys per request),
 * and adds the outlines and the bar. You need to call it only for a signed-in editor, with `chrome.css` loaded, on a
 * page rendered with `editable()` attributes. `destroy()` gives your markup back as it found it.
 *
 * @example
 * ```ts
 * import "@yl/editor/chrome/chrome.css";
 * import { mountEditor } from "@yl/editor/chrome";
 *
 * const editor = mountEditor({ actorLabel: "Editing as Maya (Editor)" });
 * await editor.ready; // the first load has finished
 * ```
 * @see docs/chrome.md → Mounting it
 */
export declare function mountEditor(options?: EditorOptions): EditorHandle;
//# sourceMappingURL=mount.d.ts.map