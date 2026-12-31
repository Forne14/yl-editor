/** A direct `<source>` child of the video: its `src` and `type` attributes, null when absent. */
export interface VideoSourceMarkup {
    readonly src: string | null;
    readonly type: string | null;
}
/** What a render reads and writes on the host's `<video>`: attribute text, null when absent. */
export interface VideoMarkup {
    readonly src: string | null;
    readonly poster: string | null;
    readonly sources: readonly VideoSourceMarkup[];
}
/** What the paused intent is read from, immediately before the first write (M1, M12). */
export interface VideoPlayback {
    readonly paused: boolean;
    readonly ended: boolean;
    /** The `autoplay` attribute. */
    readonly autoplay: boolean;
    /** `played.length`. */
    readonly played: number;
    readonly readyState: number;
    /** The chrome's weak note: it paused this video after a `load()`. */
    readonly held: boolean;
}
/** The parts of a render this reads (a `WireMediaRender`). */
export interface VideoRenderShape {
    readonly kind: "image" | "video";
    readonly src: string;
    readonly sources?: readonly {
        readonly type: string;
        readonly srcset: string;
    }[];
    readonly poster?: string;
}
export type VideoWrite = 
/** `on`: the video, or the index of a `<source>` child in the snapshot. `value` null removes the attribute. */
{
    type: "attribute";
    on: "video" | number;
    name: "poster" | "src" | "type";
    value: string | null;
}
/** A new `<source>` after the last one (or the last one added). */
 | {
    type: "add";
    src: string;
    mediaType: string | null;
}
/** The `<source>` at this index in the snapshot. */
 | {
    type: "remove";
    at: number;
};
export type VideoEffect = VideoWrite | {
    type: "load";
} | {
    type: "pause";
};
export type VideoRenderWarning = "kind" | "poster" | "srcset";
/** What a render asks of the shell: a value with its render, no value, or the same id as last written. */
export type VideoRenderInput = {
    type: "render";
    render: VideoRenderShape;
} | {
    type: "none";
} | {
    type: "same";
};
export interface VideoPlan {
    readonly effects: readonly VideoEffect[];
    readonly warnings: readonly VideoRenderWarning[];
    /** The `held` note to keep for this video after the plan is carried out. */
    readonly held: boolean;
}
/** A change a render recorded, as restore sees it now. */
export interface RecordedVideoChange {
    readonly kind: "attribute" | "insert" | "remove";
    /** The attribute's name, for an attribute change. */
    readonly name?: string;
    /** Whether its element (the video, a source, or the parent a source was removed from) is in the current target. */
    readonly inTarget: boolean;
}
export interface VideoRestorePlan {
    /** Indices into the recorded changes to undo, in this order (newest first). */
    readonly undo: readonly number[];
    readonly load: boolean;
    readonly pause: boolean;
    readonly held: boolean;
}
/**
 * Whether the video is paused by intent (M1): held by the chrome, or paused, not ended, and not an `autoplay` that
 * hasn't started yet (Q-B: a loop still waiting for its autoplay reads as playing).
 */
export declare function pausedIntent(playback: VideoPlayback): boolean;
/** What a render writes into the video, and whether it loads and pauses again. */
export declare function planVideoRender(markup: VideoMarkup, playback: VideoPlayback, input: VideoRenderInput): VideoPlan;
/**
 * How restore gives a render's changes back (R3, M3, M4): the changes still in the current target video, newest first,
 * then one `load` if a URL change was undone and the video is connected, then the pause rule. `target` null: the field
 * has no target video now, so nothing is undone.
 */
export declare function planVideoRestore(changes: readonly RecordedVideoChange[], playback: VideoPlayback, target: {
    connected: boolean;
} | null): VideoRestorePlan;
/**
 * Where a removed `<source>` goes back (M4), as the index of the child to insert before, or null to append. `children`
 * are the video's child nodes now (`localName`, or `#text`). `next` is its old next sibling's index now, "end" when it
 * was the last child, or "gone" when that sibling has left. Never after a `<track>`.
 */
export declare function sourcePlace(children: readonly string[], next: number | "end" | "gone"): number | null;
//# sourceMappingURL=video-render-core.d.ts.map