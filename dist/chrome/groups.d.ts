export interface GroupRecord {
    element: HTMLElement;
    /** The fields the last attach made members; empty while nothing is drawn. Only `attachGroup` and detach set it. */
    members?: readonly HTMLElement[];
    detach?: () => void;
    /** Draws the group now. Nothing until it is attached. */
    paint: () => void;
    /** Draws it on the next animation frame; any number of calls before then are one paint. */
    schedule: () => void;
}
/** Warns about `node` once per kind; one per mount, so a rescan doesn't repeat a warning but a new mount does. */
export type Warnings = (node: Element, kind: "item" | "list" | "nested" | "inline" | "field" | "clip", message: string) => void;
export declare function createWarnings(): Warnings;
/** Every `[data-edit-group]` under `root` the chrome will draw, in page order. */
export declare function scanGroups(root: HTMLElement, warn: Warnings): GroupRecord[];
/**
 * Decides the group's members and draws it: a frame, and a line between its members from their boxes. `recordOf`
 * answers for a field element the chrome knows (`editable` false for a locked one, `detach` set while it is dressed);
 * an element it doesn't know, or one not dressed now, isn't a member. `changed` is called once when this attach's
 * members differ from the ones it replaces (a group drawn, gone, or a member in or out): the outlines on the page moved.
 */
export declare function attachGroup(record: GroupRecord, recordOf: (element: HTMLElement) => {
    editable: boolean;
    detach?: unknown;
} | undefined, warn: Warnings, changed: () => void): void;
export interface OutlineWatch {
    /** Checks on the next animation frame; any number of calls before then are one check. */
    schedule(): void;
    /** Checks now. */
    check(): void;
    destroy(): void;
}
/**
 * Warns when two dashed outlines cross (G10): a plain field's outline with its offset, a group's frame, a list's frame.
 * One outline inside another is fine; so is one apart. Once per pair of elements, however often it is rechecked.
 * `active` is false while the editor isn't editing: nothing is drawn then.
 */
export declare function createOutlineWatch(root: HTMLElement, active: () => boolean): OutlineWatch;
//# sourceMappingURL=groups.d.ts.map