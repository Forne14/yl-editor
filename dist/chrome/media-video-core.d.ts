export type PreviewMode = "hover" | "button";
/** What decides the mode: `(hover: hover)` and `prefers-reduced-motion: reduce`, read at mount and on change. */
export interface PreviewInputs {
    readonly canHover: boolean;
    readonly reducedMotion: boolean;
}
export interface PreviewState extends PreviewInputs {
    /** A `NotAllowedError` switched this preview to button mode for the rest of its life. */
    readonly forcedButton: boolean;
    /** A mouse or pen pointer is over the preview. */
    readonly hover: boolean;
    /** Keyboard focus is on the preview's control. */
    readonly focus: boolean;
    /** A press played it: hover mode keeps it playing without hover or focus, button mode plays only on it. */
    readonly pressed: boolean;
    /** Hover mode only: the owner paused it; nothing plays until hover and focus have both left, or a press. */
    readonly userPaused: boolean;
    /** A `pointerdown` was seen and its press hasn't come yet: a focus now is the pointer's, not a trigger. */
    readonly armed: boolean;
    /** The preview is playing, or a `play()` for it is live. */
    readonly playing: boolean;
    /** Bumped by every play and every stop. */
    readonly generation: number;
    /** The generation of the one live `play()`, or null. */
    readonly live: number | null;
    /** An `error` fired: the shell shows the tile instead. */
    readonly failed: boolean;
    readonly closed: boolean;
}
export type FocusVia = "keyboard" | "pointer" | "script";
export type PreviewEvent = {
    type: "pointerenter";
    pointerType: string;
    buttons: number;
} | {
    type: "pointerleave";
    pointerType: string;
} | {
    type: "pointerdown";
} | {
    type: "focus";
    via: FocusVia;
} | {
    type: "blur";
}
/** A click on the control: a mouse press, a tap, Space or Enter. */
 | {
    type: "press";
} | {
    type: "played";
    generation: number;
} | {
    type: "playFailed";
    generation: number;
    name: string;
} | {
    type: "error";
} | ({
    type: "inputs";
} & PreviewInputs)
/** `visibilitychange` to hidden. */
 | {
    type: "hidden";
} | {
    type: "close";
};
export type PreviewEffect = {
    type: "play";
    generation: number;
}
/** `pause()`, `currentTime = 0`, the poster layer shown. Never `load()`. */
 | {
    type: "stop";
}
/** The video failed: tear it down and show `mediaNoPreview`. */
 | {
    type: "fail";
}
/** Close (M22): detach `error`, pause, remove `src`, `load()`, remove the element; the shell revokes last. */
 | {
    type: "teardown";
};
export interface PreviewStep {
    state: PreviewState;
    effects: PreviewEffect[];
}
/** What the control and chip show: the pause state while playing, and which hint beside it (none while playing). */
export interface PreviewView {
    playing: boolean;
    chip: "play" | "tap" | null;
}
export declare function initialPreview(inputs: PreviewInputs): PreviewState;
export declare function previewMode(state: PreviewState): PreviewMode;
export declare function previewStep(state: PreviewState, event: PreviewEvent): PreviewStep;
export declare function previewView(state: PreviewState): PreviewView;
//# sourceMappingURL=media-video-core.d.ts.map