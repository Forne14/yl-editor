import { type ItemRecord, type ListHandlers, type ListRecord } from "./lists.ts";
import { type Strings } from "./strings.ts";
/** What names an item in the stack: its `_key`, or its path when it has none (F5). */
export declare const stackId: (item: ItemRecord) => string;
/** What the mount hands the shell for one stacked list. */
export interface StackHost {
    /** Where the core stands at attach: the current item. */
    current: string | undefined;
    /** B4: Enter on the skip button. `from`: the element focus came to it from, inside the list. */
    toRow(from: HTMLElement | undefined): void;
    /** A console warning, once per kind per list per mount (the mount decides). */
    warn(kind: string, message: string): void;
    /** Whether a warning of this kind was already given for this list in this mount. */
    warned(kind: string): boolean;
}
export declare function attachStack(record: ListRecord, strings: Strings, handlers: ListHandlers, host: StackHost): void;
//# sourceMappingURL=list-stack.d.ts.map