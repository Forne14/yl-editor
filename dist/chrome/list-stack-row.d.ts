import { type DropPlace, type ItemAction, type ListRecord } from "./lists.ts";
import { type Strings } from "./strings.ts";
/** What the mount hands the row for the list it shows. */
export interface RowView {
    /** A live, dressed copy of the list. */
    record: ListRecord;
    /** Its items can be acted on (keyed, `actions`). */
    canAct: boolean;
    canAdd: boolean;
    current: string | undefined;
    toolsOpen: boolean;
    compact: boolean;
}
/** What the row calls back. Lists and items by id: the mount resolves the live record when the call comes (B16). */
export interface RowHost {
    switchTo(list: string, item: string): void;
    openTools(list: string): void;
    closeTools(list: string): void;
    add(list: string): void;
    act(list: string, item: string, action: ItemAction, button: HTMLButtonElement): void;
    dragStart(list: string): boolean;
    drop(list: string, item: string, place: DropPlace): Promise<boolean>;
    focusFirstField(list: string, item: string): void;
    /** Escape with no tools to close: back to where the skip button came from. False when there is nowhere (B22). */
    back(list: string): boolean;
    announce(message: string): void;
    /** B15's last resort: the bar's first action. */
    fallback(): HTMLElement | undefined;
}
export interface StackRow {
    node: HTMLElement;
    update(view: RowView | undefined): void;
    /** The list it shows, if any. */
    shows(): string | undefined;
    dragging(list: string): boolean;
    cancelDrag(): void;
    /** B4: focus the row's Tab stop (the current chip when there is one); `id`'s chip first when given and reachable. */
    focusStop(id?: string): void;
    destroy(): void;
}
export declare function createStackRow(strings: Strings, host: RowHost): StackRow;
/**
 * Each item's chip key, in the list's order: its id, and for a duplicate id after the first, the id and its occurrence
 * (F5: the chips' count and numbers are the items'; an id names its first item's chip).
 */
export declare function slotKeys(record: ListRecord): string[];
/** Whether the row would have any button for this list (B21: the skip button is rendered only then). */
export declare function rowHasButton(record: ListRecord, canAct: boolean, canAdd: boolean): boolean;
//# sourceMappingURL=list-stack-row.d.ts.map