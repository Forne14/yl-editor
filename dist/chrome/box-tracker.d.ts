export declare class BoxTracker {
    private readonly measure;
    private readonly view;
    private readonly followed;
    private observer;
    private frame;
    /** Asks for one measurement in the next frame, while anything is followed. */
    readonly schedule: () => void;
    constructor(measure: () => void, view?: Window);
    /** Follows exactly `boxes`, and lets go of everything when there are none. */
    follow(boxes: Iterable<Element>): void;
    private observe;
    private listen;
}
//# sourceMappingURL=box-tracker.d.ts.map