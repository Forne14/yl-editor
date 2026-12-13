import type { Strings } from "./strings.ts";
import type { StatusKind } from "./types.ts";
export interface ToastAction {
    label: string;
    onClick: () => void;
    variant?: "primary" | "danger" | "ghost";
}
export declare class Toast {
    private readonly live;
    private readonly strings;
    readonly node: HTMLElement;
    private timer;
    private announceTimer;
    /** The text a repeated announcement puts back once the region has been empty long enough. */
    private waiting;
    /**
     * Whether an announcement was made in this synchronous run; the microtask after it ends it (`tick` tells a stale
     * microtask from the newest). No timer.
     */
    private joining;
    private tick;
    private shown;
    constructor(live: HTMLElement, strings: Strings);
    /**
     * Replaces whatever toast is showing. Info and saved toasts without actions hide themselves. Returns a token for
     * `hideIf`.
     */
    show(message: string, kind?: StatusKind, actions?: readonly ToastAction[]): number;
    /** Whether the toast `show` returned `token` for is the one showing. */
    isShowing(token: number): boolean;
    /** Hides the toast `show` returned `token` for, if it is still the one showing. */
    hideIf(token: number): void;
    /** Whether an error toast is showing: it stays until dismissed or resolved, so nothing should replace it. */
    get showingError(): boolean;
    /**
     * Puts `message` in the live region. The same message again is announced again. Two in one tick (one synchronous run,
     * before the next microtask) are joined, so the second doesn't overwrite the first before a screen reader reads it.
     */
    announce(message: string): void;
    /** Drops a repeated message still waiting to go back in the live region. */
    cancelAnnounce(): void;
    /** Stops joining: what is announced next replaces what the region holds. Called on teardown. */
    endTick(): void;
    hide(): void;
    clearTimer(): void;
}
export declare class Sheet {
    readonly node: HTMLElement;
    private readonly title;
    private readonly body;
    private teardown;
    private opener;
    constructor(strings: Strings);
    get isOpen(): boolean;
    /** Opens with fresh content. `build` may return a teardown, run when the sheet closes or is replaced. */
    open(title: string, build: (body: HTMLElement) => (() => void) | void, opener?: HTMLElement): void;
    close(returnFocus?: boolean): void;
}
//# sourceMappingURL=ui.d.ts.map