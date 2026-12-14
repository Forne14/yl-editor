import type { FieldRecord } from "./fields.ts";
/** A file taken from a drop or a paste, with what the popover says about it. */
export interface DroppedFile {
    readonly file: File;
    /** A dropped directory: the popover says `mediaUnreadable` and uploads nothing. */
    readonly unreadable: boolean;
    /** The drop held several files: the first is used, and the popover says `mediaManyFiles`. */
    readonly many: boolean;
}
/** Whether a drag or drop carries files from outside the page. */
export declare function hasFiles(transfer: DataTransfer | null | undefined): boolean;
/** The first file of a drop; undefined for a Files drop with no File. Call during the drop event. */
export declare function droppedFile(transfer: DataTransfer | null | undefined): DroppedFile | undefined;
/** The clipboard's image, unless it also holds RTF or HTML beyond one img (an Excel or Word copy): ruling 6. */
export declare function clipboardImage(data: DataTransfer | null | undefined): File | undefined;
/** A target a paste types into: a paste there is text, whatever else the clipboard holds. */
export declare function isTextEntry(target: EventTarget | null): boolean;
export interface DropGuardHost {
    /** The dressed media field `node` is in (outside the chrome's surfaces), while editing. */
    fieldAt(node: Element): FieldRecord | undefined;
    /** Whether a file dropped on `record` would upload now: editable, and not inside a busy list. */
    takes(record: FieldRecord): boolean;
    /** A file drag is over `record` now, or over no media field: the badge follows. */
    over(record: FieldRecord | undefined): void;
    /** Opens `record`'s popover with the file. The mount refuses a locked field or a busy list, as a click would. */
    open(record: FieldRecord, dropped: DroppedFile): void;
    /** A URL-only drag was dropped on `record`: say `mediaUrlDrop`. */
    urlDrop(record: FieldRecord): void;
}
export declare class DropGuard {
    private readonly host;
    private readonly view;
    private listeners;
    /**
     * A drag started in this document (a `dragstart` nobody cancelled), until its `dragend`, a drop, a host cancelling it
     * in the bubble phase, or the next file drag entering without the STARTED_HERE type.
     */
    private fromHere;
    /** Whether the drop being dispatched now started here: the capture-phase drop clears `fromHere` before bubbling. */
    private dropFromHere;
    /** Drag enters minus leaves on the window: 0 means the drag isn't over the page. */
    private depth;
    /** The media field the last `dragenter` of a file drag named, and the one carrying `cms-field--drop`. */
    private current;
    /** Whether `current` took a drop when last checked: dragover checks again. */
    private currentTakes;
    private marked;
    constructor(host: DropGuardHost, view?: Window);
    get installed(): boolean;
    /** Installs (true) or removes (false) the guard's listeners. Idempotent. */
    set(on: boolean): void;
    private fieldOf;
    private onDragStart;
    /**
     * A host that cancelled the drag in its own dragstart: there will be no dragend. One that went on and put data in a
     * store that had none at capture time gets the marker now, after its data.
     */
    private onDragStartBubble;
    private onDragEnd;
    /** Counts the enter, and follows the field under the pointer: the one this enter names. */
    private track;
    private leave;
    /** Marks the field a file is over: the class on an editable one, the badge on any. */
    private show;
    private reset;
    private onDropCapture;
    /** dragenter and dragover, once nobody else took them: accept over a media field, refuse elsewhere. */
    private accept;
    private onDrop;
    private onPaste;
}
/** One veil the mount wants now. */
export interface VeilSpec {
    /** The field element it is for: one veil per element. */
    readonly element: HTMLElement;
    /** The element whose rendered box it covers: the field's image, or the field. */
    readonly box: Element;
    /** `{name} · {status}`. */
    readonly text: string;
    /** 0..100, or null for an indeterminate bar. */
    readonly percent: number | null;
}
export declare class Veils {
    private readonly container;
    private readonly view;
    private readonly veils;
    private observer;
    private frame;
    private listening;
    private readonly schedule;
    constructor(container: HTMLElement, view?: Window);
    /** The veils shown now, by field element. For tests and the mount's checks. */
    get shown(): ReadonlyMap<HTMLElement, HTMLElement>;
    /** Shows exactly `specs`: adds, updates and removes veils, and measures them in the next frame. */
    /** Measures every veil again in the next frame: a content render or a `cms:change` may have moved the page. */
    remeasure(): void;
    sync(specs: readonly VeilSpec[]): void;
    destroy(): void;
    private observe;
    /** A scroll anywhere (capture: a scrolling container's doesn't bubble) or a resize moves the boxes. */
    private listen;
    private measure;
}
//# sourceMappingURL=media-drop.d.ts.map