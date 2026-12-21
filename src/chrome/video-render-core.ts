// The rules of a content render into a host's `<video>` (#90, docs/specs/2026-12-90-video-media-policy.md: R2, R3, M1,
// M3, M4, M6, M8, M9, M11, rulings Q-B and Q-C): what a render writes, when it calls `load()` and pauses again, and
// how the writes are given back. Pure: no DOM, no timers. media-render.ts reads the snapshot from the element and
// carries out the effects in order.
//
// Invariants
// - Writes only `poster`, the video's own `src`, and `<source>` children's `src` and `type`, plus adding a `<source>`
//   after the last one or removing one. Never `muted`, `loop`, `playsinline`, `autoplay`, `controls`, `preload`, any
//   other attribute or element (R2). No effect writes a value equal to the one there.
// - Never a `play` effect, on render or restore: a playing video plays again through the host's own `autoplay`.
// - At most one `load` per plan, and only when a URL changed (M9: the video's `src`, a source's `src` or `type`, or the
//   set of sources). A poster-only change never loads. `load` comes after every write.
// - `pause` only right after that `load`, and only when the video was paused by intent (M1): held by the chrome, or
//   paused, not ended, and not an `autoplay` that hasn't started yet (Q-B: don't pause in doubt).
// - `held` (the weak note per host video) becomes true only when a plan pauses; it is cleared whenever the snapshot
//   shows the video not paused; otherwise it is kept.
// - Same id as last written: no effect at all (M8). A render that isn't of kind video: no effect, one `kind` warning.
// - With `<source>` children and no `src`: the render's sources go in order into the existing ones, then `render.src`
//   as a last source with no type unless already listed (Q-C); surplus added or removed. Without children, or with a
//   `src` (it wins by the spec): `src` only, the children left alone (R2). A source whose URL holds whitespace (several
//   candidates, a descriptor) is skipped with a `srcset` warning (M11). A render without a poster removes the poster
//   with a `poster` warning.
// - No value (M6): the poster, the video's `src` and every `<source>` are removed; never the `<video>` itself.
// - Restore undoes, in reverse, only changes whose element is still in the field's current target video (M4), then
//   loads at most once, only if a URL change was undone and that video is connected (M3), with the same pause rule.
// - restore(render(markup)) is the markup it started from (property test).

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
  readonly sources?: readonly { readonly type: string; readonly srcset: string }[];
  readonly poster?: string;
}

export type VideoWrite =
  /** `on`: the video, or the index of a `<source>` child in the snapshot. `value` null removes the attribute. */
  | { type: "attribute"; on: "video" | number; name: "poster" | "src" | "type"; value: string | null }
  /** A new `<source>` after the last one (or the last one added). */
  | { type: "add"; src: string; mediaType: string | null }
  /** The `<source>` at this index in the snapshot. */
  | { type: "remove"; at: number };

export type VideoEffect = VideoWrite | { type: "load" } | { type: "pause" };

export type VideoRenderWarning = "kind" | "poster" | "srcset";

/** What a render asks of the shell: a value with its render, no value, or the same id as last written. */
export type VideoRenderInput = { type: "render"; render: VideoRenderShape } | { type: "none" } | { type: "same" };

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

/* eslint-disable @typescript-eslint/no-unused-vars -- a stub until the rules land */
export function pausedIntent(_playback: VideoPlayback): boolean {
  throw new Error("not implemented");
}

export function planVideoRender(_markup: VideoMarkup, _playback: VideoPlayback, _input: VideoRenderInput): VideoPlan {
  throw new Error("not implemented");
}

export function planVideoRestore(
  _changes: readonly RecordedVideoChange[],
  _playback: VideoPlayback,
  _target: { connected: boolean } | null,
): VideoRestorePlan {
  throw new Error("not implemented");
}

export function sourcePlace(_children: readonly string[], _next: number | "end" | "gone"): number | null {
  throw new Error("not implemented");
}
