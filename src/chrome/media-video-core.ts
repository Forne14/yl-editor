// The rules of the media widget's video preview, option A as ruled (#90, docs/specs/2026-12-90-video-media-policy.md:
// "Option A: the preview's playback", M17, M18, M19, M22, M23, M24). Pure: no DOM, no timers, no promises. The widget
// (media-widget.ts) feeds it the preview's events and carries out its effects in order.
//
// Invariants
// - Mode. Hover mode when the device can hover and motion is allowed and no `NotAllowedError` switched this preview;
//   else button mode. Any change of either input, and the `NotAllowedError` switch, stops and clears `userPaused`,
//   `pressed`, `hover` and `focus` (M24): it stays stopped until a new enter, keyboard focus or press.
// - Hover mode plays iff `(hover || focus || pressed) && !userPaused` (M17; `pressed` is a press that played it, so a tap
//   on a hybrid device plays as in button mode). `userPaused` is set only by a press that pauses, cleared only when
//   hover and focus are both false or by a press (which plays). Button mode plays iff `pressed`; leaving or blur never
//   stops it there.
// - Triggers (M18). A `pointerenter` from touch, or with a button down, sets nothing. Only keyboard focus is `focus`:
//   a focus that arrives between a `pointerdown` and its press, or a script's focus, plays nothing.
// - Never plays while `userPaused`, failed or closed.
// - Generations. Every play and every stop takes a new generation. At most one `play()` is live: the newest play's
//   generation, until its promise settles or a stop. A settled promise that isn't the live one changes nothing; an
//   `AbortError` changes nothing but the bookkeeping; `NotAllowedError` switches to button mode; any other rejection
//   puts the control back to play (and in hover mode counts as a pause, so it doesn't retry until the pointer and
//   focus have both left).
// - Stops (M23). Every mode stops on close, a hidden tab, an input change, and an `error` (which fails the preview:
//   the shell shows `mediaNoPreview`). A stop is one `stop` effect (pause, `currentTime = 0`, the poster layer), never a
//   load. Close is one `teardown` effect (M22), after which no event has any effect.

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

export type PreviewEvent =
  | { type: "pointerenter"; pointerType: string; buttons: number }
  | { type: "pointerleave"; pointerType: string }
  | { type: "pointerdown" }
  | { type: "focus"; via: FocusVia }
  | { type: "blur" }
  /** A click on the control: a mouse press, a tap, Space or Enter. */
  | { type: "press" }
  | { type: "played"; generation: number }
  | { type: "playFailed"; generation: number; name: string }
  | { type: "error" }
  | ({ type: "inputs" } & PreviewInputs)
  /** `visibilitychange` to hidden. */
  | { type: "hidden" }
  | { type: "close" };

export type PreviewEffect =
  | { type: "play"; generation: number }
  /** `pause()`, `currentTime = 0`, the poster layer shown. Never `load()`. */
  | { type: "stop" }
  /** The video failed: tear it down and show `mediaNoPreview`. */
  | { type: "fail" }
  /** Close (M22): detach `error`, pause, remove `src`, `load()`, remove the element; the shell revokes last. */
  | { type: "teardown" };

export interface PreviewStep {
  state: PreviewState;
  effects: PreviewEffect[];
}

/** What the control and chip show: the pause state while playing, and which hint beside it (none while playing). */
export interface PreviewView {
  playing: boolean;
  chip: "play" | "tap" | null;
}

export function initialPreview(_inputs: PreviewInputs): PreviewState {
  throw new Error("not implemented");
}

export function previewMode(_state: PreviewState): PreviewMode {
  throw new Error("not implemented");
}

export function previewStep(_state: PreviewState, _event: PreviewEvent): PreviewStep {
  throw new Error("not implemented");
}

export function previewView(_state: PreviewState): PreviewView {
  throw new Error("not implemented");
}
