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
    /** The state a dressed field shows now, as `data-cms-state` says it: written by `showState`, gone with the dressing. */
    shown?: string | undefined;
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
/** What an unmarked field with no upload is described as: `hint` only where Enter opens it. */
export declare const describeField: (record: FieldRecord, hint: string) => string;
/** Adds the highlight. `hint` is read to assistive technology after the field's own content. */
export declare function attach(record: FieldRecord, hint: string): void;
/**
 * Shows a save state on a dressed field. An undressed one (not editing) is the host's markup: nothing is written, and
 * the mount shows the slot's state again when it dresses the field.
 */
export declare function showState(record: FieldRecord, state: string): void;
/** What the badge says of a field, and whether that is the messages of its marks (#102). */
export interface BadgeWords {
    text: string;
    unready: boolean;
}
/** One floating badge, moved to one field at a time. Positioned through custom properties. */
export declare class Badge {
    readonly node: HTMLDivElement;
    /** `box` is the element the field is seen as (`seenBox`): the badge goes above its rendered box. */
    show(record: FieldRecord, { text, unready }: BadgeWords, box: Element): void;
    hide(): void;
}
//# sourceMappingURL=fields.d.ts.map