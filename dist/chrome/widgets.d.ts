import type { EditFieldType } from "../editable.ts";
import { type Strings } from "./strings.ts";
import type { Widget, WidgetContext } from "./types.ts";
/** A popover `openPopover` opened: its root element, and `close` to remove it. */
export interface Popover {
    root: HTMLElement;
    close(): void;
}
/** Options for the chrome's own popovers. Not part of `openPopover`'s public contract. */
interface PopoverOptions {
    onLeave?: (() => void) | undefined;
    /**
     * A press on the popover off its controls keeps focus where it was, so Esc and Enter go on working. Only the chrome's
     * default widgets ask for it: it prevents `mousedown`, which would break text selection, drag and drop and custom
     * controls in a host's popover.
     */
    keepFocus?: boolean;
}
/**
 * A small dialog anchored under a field, themed by `.cms-root` so it picks up the tokens wherever it is appended.
 * Under 40em the stylesheet turns it into a bottom sheet. Exported so host widgets can reuse it.
 *
 * `onLeave` fires at most once per popover, when the editor leaves it: a completed primary press or tap outside the
 * popover and `anchor`, or focus moving out of the popover. A press that opens a context menu isn't leaving. Anything
 * of the host's outside the popover's own element counts as outside, including a dropdown it appends to `body`. It
 * never fires after `close()`. Presses inside the popover are left to the browser.
 */
export declare function openPopover(anchor: HTMLElement, label: string, onLeave?: () => void): Popover;
/**
 * `openPopover` with the chrome's own options. Shared with the default media widget; `index.ts` doesn't re-export it.
 *
 * Its placement holds these:
 * - Coordinates: the three custom properties are in the coordinates of the popover's containing block, all from one
 *   measurement. `--cms-popover-top` and `-left` are the anchor's bottom left corner, `--cms-popover-scroll` the window's
 *   left edge. JS writes rendered places only; the gaps, the insets and the clamp to the window are the stylesheet's.
 * - When: measured once on opening, then once per window `resize` while open, synchronously. A page scroll needs none:
 *   the popover scrolls with its field. Nothing is queued, so nothing runs after `close()`.
 * - Lost anchor: one that has left the page or has no box keeps the popover at its last place.
 * - Release: one `resize` listener per popover, added here and removed by `close()`, which may be called twice. Nothing is
 *   written to host markup; the popover's own element is the only node added, and `close()` removes it.
 */
export declare function openChromePopover(anchor: HTMLElement, label: string, options?: PopoverOptions): Popover;
export interface LeaveOptions {
    /** See `PopoverOptions.keepFocus`. */
    keepFocus?: boolean | undefined;
    /**
     * Focus and presses inside `anchor` count as inside too, and focus leaving `anchor` for elsewhere is leaving: for a
     * widget edited in place with its controls in `root`, such as the rich text toolbar.
     */
    anchorIsInside?: boolean;
}
/**
 * Calls `onLeave` at most once, when the editor leaves `root` (and `anchor`): the rules `openPopover` documents. A
 * shared part of the chrome, not a public export: `index.ts` doesn't re-export it.
 */
export declare function trackLeaving(anchor: HTMLElement, root: HTMLElement, onLeave: (() => void) | undefined, options?: LeaveOptions): {
    close(): void;
};
/** Lets the default widgets show `message` as an info toast for `ctx`. Called by `mountEditor` only. */
export declare function provideStatus(ctx: WidgetContext, show: (message: string) => void): void;
/** Hands the editor's strings (defaults plus the host's overrides) to widgets mounted for `ctx`. */
export declare function provideStrings(ctx: WidgetContext, strings: Strings): void;
/** The strings `mountEditor` was given, or the defaults for a context built elsewhere. */
export declare function contextStrings(ctx: WidgetContext): Strings;
/** An info toast where the chrome provides one; a context built elsewhere only announces it. */
export declare function showStatus(ctx: WidgetContext, message: string): void;
/** Commit-or-cancel bookkeeping every widget needs: only the first outcome counts. */
export declare function once(ctx: WidgetContext): {
    commit(next: unknown): void;
    cancel(): void;
};
export declare function fieldLabel(ctx: WidgetContext): string;
interface FormWidgetParts {
    control: HTMLElement;
    read(): unknown;
    /** Focus target; defaults to `control`. */
    focusTarget?: HTMLElement;
    /** The control holds something `read` can't represent, such as a half-typed date. */
    unreadable?(): boolean;
    /** Placed right under `control`, such as the line saying why Enter was refused. */
    note?: HTMLElement;
}
/**
 * The shape every popover widget shares: a labelled control in a popover, Esc and Cancel to back out, and
 * leaving the popover commits whatever the control holds (the chrome skips the save when nothing changed).
 * Exported for the tests only; `index.ts` doesn't re-export it.
 */
export declare function formWidget(strings: Strings, build: (ctx: WidgetContext, outcome: ReturnType<typeof once>, finish: () => void) => FormWidgetParts): Widget;
/** Shown in place of an editor when nothing is registered for a type. It never throws. */
export declare function missingWidget(strings: Strings, type: string): Widget;
/**
 * The chrome's own widget for every field type, with its words from `strings`. `mountEditor` merges your `widgets` over
 * these.
 */
export declare function createDefaultWidgets(strings?: Strings): Record<EditFieldType, Widget>;
/** `createDefaultWidgets()` with the default strings. */
export declare const defaultWidgets: Record<EditFieldType, Widget>;
export {};
//# sourceMappingURL=widgets.d.ts.map