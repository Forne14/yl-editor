import type { FieldInfo } from "./types.ts";
export interface FieldRecord {
    element: HTMLElement;
    info: FieldInfo;
    /** `<key>:<path>`, the save slot id. */
    id: string;
    editable: boolean;
    reason?: string;
    /**
     * Set while the field's text is emptied because its value was removed from the content. `editValue` is the
     * `data-edit-value` it had then, which held the removed value: it stays on the host's element, but it's stale. One
     * the host writes after that counts.
     */
    cleared?: {
        editValue: string | undefined;
    } | undefined;
    description: HTMLElement;
    detach?: () => void;
}
/** `<docKey>:<path>`, split on the last colon: the grammar of `data-edit-field`, `data-edit-list` and `data-edit-item`. */
export declare function splitAddress(address: string): {
    key: string;
    path: string;
} | null;
export declare function parseField(target: HTMLElement): FieldInfo | null;
/** Every `[data-edit-field]` under `root`, outside the chrome's own surfaces, that `wanted` accepts. */
export declare function scanFields(root: HTMLElement, wanted?: (element: HTMLElement) => boolean): FieldRecord[];
export declare function groupByDocument(records: readonly FieldRecord[]): Map<string, FieldRecord[]>;
export declare function badgeText(record: FieldRecord): string;
/** Adds the highlight. `hint` is read to assistive technology after the field's own content. */
export declare function attach(record: FieldRecord, hint: string): void;
/**
 * Shows a save state on a dressed field. An undressed one (not editing) is the host's markup: nothing is written, and
 * the mount shows the slot's state again when it dresses the field.
 */
export declare function showState(record: FieldRecord, state: string): void;
/** One floating badge, moved to whichever field is hovered or focused. Positioned through custom properties. */
export declare class Badge {
    readonly node: HTMLDivElement;
    show(record: FieldRecord): void;
    hide(): void;
}
//# sourceMappingURL=fields.d.ts.map