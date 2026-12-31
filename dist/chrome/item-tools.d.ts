export interface ItemCell {
    element: HTMLElement;
    /** The item's band: its rendered box is the cell. */
    band: HTMLElement;
    /** Absent in a list with no actions: the item is tinted, and has nothing to head for. */
    tools: HTMLElement | undefined;
}
export interface ItemToolsList {
    element: HTMLElement;
    cells: readonly ItemCell[];
    /** Closes the list's open toolbar (`data-cms-open`, `aria-expanded`), if one is. */
    closeOpen(): void;
}
export interface ItemTools {
    /** A list is dressed: its cells. Returns their release, for the list's detach. */
    register(list: ItemToolsList): () => void;
    /** A drag has started: after the list's own guards, never from the shell's reading of a press. */
    dragStart(item: HTMLElement): void;
    dragEnd(pointerType: string): void;
    /** The item's chip opened its toolbar: any other list's open one closes. */
    opened(item: HTMLElement): void;
    closed(item: HTMLElement): void;
    /** Whether a click on a button of the item's toolbar acts: a pointer's only when its press began there (T11). */
    mayPress(click: MouseEvent, item: HTMLElement): boolean;
    edit(): void;
    /** Before the lists' detach. */
    done(): void;
    /** A refresh is about to undress every list. */
    undress(): void;
    /** The refresh has dressed them. */
    dressed(): void;
    /** After every list's detach. */
    destroy(): void;
}
export interface ItemToolsHost {
    /** Whether something else uses Escape now: an open field or widget, a sheet, a drag, or focus in the bar's row (T7). */
    escapeTaken(): boolean;
}
export declare function createItemTools(host: ItemToolsHost): ItemTools;
//# sourceMappingURL=item-tools.d.ts.map