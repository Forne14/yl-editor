import type { ItemTools } from "./item-tools.ts";
import { type Strings } from "./strings.ts";
export interface ListInfo {
    key: string;
    path: string;
    label: string;
    noun: string;
    plural: string;
    min: number;
    max: number | undefined;
    order: "manual" | "data";
    duplicate: boolean;
    /** Field name, relative to an item, whose text names the item. */
    itemLabel: string | undefined;
    /** `"value"`: a value list (#68), whose items are unique strings named by `data-edit-item-value`. */
    keyBy: "value" | undefined;
    /** `"stack"`: the items are stacked in one box (#83); chrome shows one at a time, its index in the editing bar. */
    layout: "stack" | undefined;
    /** A `data-edit-list-layout` value the chrome doesn't know (`"track"` is reserved): ignored, with a warning. */
    badLayout: string | undefined;
    /** The attributes the host set that a value list ignores (`min`, `max`, `duplicate`): it warns once. */
    ignored: string[];
}
export interface ItemRecord {
    element: HTMLElement;
    /** The item's payload path, `artists[_key=a1]` or `artists.3`. */
    path: string;
    /** The `_key` the path names, if keyed. */
    itemKey: string | undefined;
    /** `data-edit-item-value` as written (empty included): what a value list orders by. */
    value: string | undefined;
    /** `data-edit-item-label`: a value list's name for the item in labels and messages. */
    label: string | undefined;
}
export type ItemAction = "grip" | "up" | "down" | "duplicate" | "remove";
export interface ListHandlers {
    /**
     * False for a list whose items can't be tied to a key: the outline and grid, with no toolbar, Add or Undo. Its fields
     * still edit in place.
     */
    actions: boolean;
    /** Whether Add is offered: the host gave the list a `newItem`. */
    canAdd: boolean;
    add(): void;
    /** Whether a removal from this list can still be undone: the Add row then offers Undo too. */
    canUndo: boolean;
    undo(): void;
    /** `focusOn`: the button focus returns to after a move, when it isn't the one pressed (the handle, for an arrow key). */
    act(item: ItemRecord, action: ItemAction, button: HTMLButtonElement, focusOn?: ItemAction): void;
    /**
     * A drag is about to start: false (and said) while the list waits for the page. A drag runs only while its pointer
     * is down, so the host learns it is over from that pointer's up or cancel.
     */
    dragStart(): boolean;
    /**
     * The item was dropped next to `place`'s item, by `_key`: after it, or before it when the item is now first. The
     * page can show fewer items than are stored, so only a neighbour's key, not a page index, names a stored place.
     * `putBack` returns the element to where the drag took it from, and says whether it could; the write calls it before
     * the items are arranged in the stored order, so a drop leaves the host's markup between items where Move up and
     * down leave it. Resolves false when nothing was written; the host then shows the stored order itself if `putBack`
     * can't.
     */
    drop(item: ItemRecord, place: DropPlace, putBack: () => boolean): Promise<boolean>;
    /**
     * A value list's items the chrome orders (on the page, stored, not `inert`), in page order. Only these get a
     * toolbar, take part in a drag, and count in the tag and in "position N of M"; the list has no Add or Undo row.
     * Undefined for a keyed list.
     */
    orderable?: readonly ItemRecord[];
}
/**
 * Where a drop left an item: after the item with this id, or before it when the dropped item is now first. The id is
 * the neighbour's `_key`, or its value in a value list (`itemId`).
 */
export type DropPlace = {
    after: string;
} | {
    before: string;
};
export interface ListRecord {
    element: HTMLElement;
    info: ListInfo;
    /** `<key>:<path>`, as written in `data-edit-list`. */
    id: string;
    items: ItemRecord[];
    detach?: () => void;
    /** Inside an item of another list, as scanned. Whether that keeps it from list chrome depends on the outer list. */
    insideItem: boolean;
    /** Inside an item of a list the chrome dresses: no list chrome of its own; its fields are cells of that row. */
    nested: boolean;
    /** Redraws the lines; a no-op until attached. */
    paint: () => void;
    /** Whether a drag is running in it: a swap that ends one says `listBusy`. False until attached. */
    dragging: () => boolean;
    /** A value list's orderable items (`ListHandlers.orderable`), as its last dressing decided them. */
    orderable?: readonly ItemRecord[];
    /** The chrome's Add button, while attached and offered. */
    addButton?: HTMLButtonElement;
    /** Undo in the Add row, right after the items, so Tab from the list reaches it. Hidden when nothing is undoable. */
    undoButton?: HTMLButtonElement;
    /** A stacked list's live shell (#83), while attached: what the mount drives from its core's effects. */
    stack?: StackLive;
}
/** What the mount calls on a stacked list that is dressed (list-stack.ts); its index is the bar's row (list-stack-row.ts). */
export interface StackLive {
    /** Makes `id` the current item (the items' classes); undefined when the list holds none. */
    show(id: string | undefined): void;
    /** The ring on the frame while the bar's row shows this list (B2). */
    ring(on: boolean): void;
    /** The skip button, rendered only while the row would have a button for this list (B21). */
    skip(on: boolean): void;
    /** Its items can be acted on (keyed, `actions`), as this dressing decided. */
    canAct: boolean;
    /** Add is offered (the host gave a `newItem`). */
    canAdd: boolean;
}
export declare function parseList(target: HTMLElement): ListInfo | null;
/** What names an item in its list: its value in a value list, else its `_key`. */
export declare function itemId(info: ListInfo, item: ItemRecord): string | undefined;
/** Every `[data-edit-list]` under `root`, outside the chrome's own surfaces. */
export declare function scanLists(root: HTMLElement): ListRecord[];
/**
 * The item's name in messages: its label field's text (in a value list, its `data-edit-item-label`), else
 * "{noun} {position}", counted among the items a value list orders.
 */
export declare function itemName(list: ListRecord, item: ItemRecord, strings: Strings): string;
/** A fresh `_key` for an item the chrome creates: 10 characters from the `_key` alphabet. */
export declare function newItemKey(): string;
/** A stored item's `_key`, when it has one the paths accept. */
export declare function itemKeyOf(entry: unknown): string | undefined;
/** The item's index in the stored array, by its `_key` (only keyed lists get list chrome). -1 when gone. */
export declare function storedIndex(items: readonly unknown[], item: ItemRecord): number;
export type IconName = ItemAction | "add" | "earlier" | "later" | "more" | "close";
export declare function icon(name: IconName): SVGSVGElement;
export declare const px: (value: number) => string;
export interface Box {
    l: number;
    r: number;
    t: number;
    b: number;
}
export declare function boxOf(node: Element, origin: {
    left: number;
    top: number;
}): Box;
/**
 * The box an absolutely positioned child is placed in: the padding box, in client coordinates. A host border moves it
 * in from the border box `getBoundingClientRect` gives. The rule, an inline element's included, is `paddingBoxOf`'s.
 */
export declare function paddingBox(node: HTMLElement): {
    left: number;
    top: number;
    width: number;
    height: number;
};
/**
 * A real property's computed length (`border-left-width`, `outline-offset`), which a browser gives in px. Never a custom
 * property: that computes to its unresolved token (`1rem`, `calc()`). 0 is a value; anything not in px (an empty value
 * from an engine without the style) falls back.
 */
export declare function computedPixels(style: CSSStyleDeclaration, property: string, fallback: number): number;
/** What a frame reaches past its host's padding box when it has no box to measure: `--cms-list-pad`'s 12px. */
export declare const FRAME_PAD = 12;
/** A frame's border when its style can't be read: `--cms-outline`'s 2px. */
export declare const FRAME_BORDER = 2;
/**
 * How far `frame` is drawn outside `origin`, its host's padding box: the chrome's CSS sets its left edge at
 * `calc(-1 * var(--cms-list-pad))`, so this is the pad as the browser resolved it. A frame with no box (an engine
 * without layout) gives the fallback.
 */
export declare function framePad(frame: Element, origin: {
    left: number;
}): number;
/** The frame's border width on each side, from its computed style: a host may thicken one side only. */
export declare function frameBorder(frame: Element): {
    left: number;
    right: number;
    top: number;
    bottom: number;
};
/**
 * Lines between an item's fields, from the fields' boxes. A vertical line goes midway between two fields side by side
 * and runs the item's band, from the line above to the line below. A horizontal one goes midway between two stacked
 * fields and runs to the nearest vertical line, or the outline, on each side. Neighbours only: a pair with another
 * field between them gets no line.
 */
export declare function cellLines(fields: readonly Box[], edge: {
    left: number;
    right: number;
}): {
    vertical: number[];
    horizontal: {
        x: number;
        y: number;
        w: number;
    }[];
};
export type Axis = "column" | "row" | "grid";
interface Cell {
    row: HTMLElement;
    band: HTMLElement;
    tools: HTMLElement | undefined;
    /** An item, not the Add row. */
    item: boolean;
    box: Box;
}
export interface Line<T = Cell> {
    top: number;
    bottom: number;
    /** Left to right. */
    cells: T[];
}
export declare function layOut<T extends {
    box: Box;
}>(itemBoxes: readonly Box[], cells: readonly T[]): {
    lines: Line<T>[];
    axis: Axis;
};
/**
 * The list's tag: its label and count in one pill. The label sits in a span of its own, so a tag wider than its list
 * cuts the label and never the count (#74).
 */
export declare function buildListTag(info: ListInfo, strings: Strings, total: number, byValue: boolean): HTMLElement;
/**
 * Adds the outline, the tag, each item's toolbar and band, and the Add row. `itemTools`: the mount's shell, which shows
 * one item's toolbar at a time; without it no toolbar shows.
 */
export declare function attachList(record: ListRecord, strings: Strings, handlers: ListHandlers, itemTools?: ItemTools): void;
export {};
//# sourceMappingURL=lists.d.ts.map