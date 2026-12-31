/** A rendered box in window coordinates; a `DOMRect` is one. */
export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}
export interface SignState {
    /** What the field shows now (`FieldRecord.shown`). */
    readonly shown: string | undefined;
    /** The badge is on this field with the host's messages. */
    readonly message: boolean;
    /** The field is in a slide its stacked list doesn't show. */
    readonly offSlide: boolean;
}
/** Whether a field wears a sign: it is missing something, and doesn't say what in the badge. */
export declare const wearsSign: ({ shown, message, offSlide }: SignState) => boolean;
export interface SignLayout {
    /** The field's rendered box; undefined when it has none. */
    readonly field: Box | undefined;
    readonly size: {
        readonly width: number;
        readonly height: number;
    };
    readonly window: {
        readonly width: number;
        readonly height: number;
    };
    /** The item toolbars and chips showing now. */
    readonly covers: readonly Box[];
}
/** Where a field's sign goes: centred on its top right corner, held inside the window. Undefined hides it. */
export declare function placeSign({ field, size, window, covers }: SignLayout): {
    left: number;
    top: number;
} | undefined;
export declare class Signs {
    private readonly container;
    private readonly root;
    private readonly placeBadge;
    private readonly view;
    private readonly signs;
    private readonly tracker;
    private marked;
    private watch;
    /** `root` is where the mount scans; `placeBadge` draws the badge where its field is now. */
    constructor(container: HTMLElement, root: HTMLElement, placeBadge: () => void, view?: Window);
    /** The signs up now, by field element. */
    get shown(): ReadonlyMap<HTMLElement, HTMLElement>;
    /** Puts a sign on exactly `signed`, and follows the boxes `marked` are seen as (the signed fields and the message's). */
    sync(signed: readonly HTMLElement[], marked: readonly HTMLElement[]): void;
    /** Measures again in the next frame, while a marked field is followed: a content render may have moved the page. */
    remeasure(): void;
    destroy(): void;
    private watchMoves;
    private measure;
}
//# sourceMappingURL=signs.d.ts.map