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
export function initialPreview(inputs) {
    return {
        canHover: inputs.canHover,
        reducedMotion: inputs.reducedMotion,
        forcedButton: false,
        hover: false,
        focus: false,
        pressed: false,
        userPaused: false,
        armed: false,
        playing: false,
        generation: 0,
        live: null,
        failed: false,
        closed: false,
    };
}
export function previewMode(state) {
    return state.canHover && !state.reducedMotion && !state.forcedButton ? "hover" : "button";
}
/** Whether the rules want it playing now. */
function wants(state) {
    if (state.closed || state.failed)
        return false;
    if (previewMode(state) === "button")
        return state.pressed;
    return (state.hover || state.focus || state.pressed) && !state.userPaused;
}
/** Plays or stops to match `wants`, each with a new generation. */
function settle(state) {
    const on = wants(state);
    if (on && !state.playing) {
        const generation = state.generation + 1;
        return {
            state: { ...state, playing: true, generation, live: generation },
            effects: [{ type: "play", generation }],
        };
    }
    if (!on && state.playing)
        return {
            state: { ...state, playing: false, generation: state.generation + 1, live: null },
            effects: [{ type: "stop" }],
        };
    return { state, effects: [] };
}
/** Stopped until a new enter, keyboard focus or press (M24). */
const forget = (state) => ({
    ...state,
    hover: false,
    focus: false,
    pressed: false,
    userPaused: false,
    armed: false,
});
/** Hover mode: with the pointer and focus both gone, the owner's pause and a tap's play end (M17). */
function leftBoth(state) {
    if (previewMode(state) !== "hover" || state.hover || state.focus)
        return state;
    return { ...state, pressed: false, userPaused: false };
}
export function previewStep(state, event) {
    if (state.closed)
        return { state, effects: [] };
    switch (event.type) {
        case "pointerenter":
            if (event.pointerType === "touch" || event.buttons !== 0)
                return { state, effects: [] };
            return settle({ ...state, hover: true });
        case "pointerleave":
            if (event.pointerType === "touch")
                return { state, effects: [] };
            return settle(leftBoth({ ...state, hover: false, armed: false }));
        case "pointerdown":
            return { state: { ...state, armed: true }, effects: [] };
        case "focus":
            if (event.via !== "keyboard" || state.armed)
                return { state, effects: [] };
            return settle({ ...state, focus: true });
        case "blur":
            return settle(leftBoth({ ...state, focus: false, armed: false }));
        case "press": {
            if (state.failed)
                return { state: { ...state, armed: false }, effects: [] };
            const disarmed = { ...state, armed: false };
            if (!state.playing)
                return settle({ ...disarmed, userPaused: false, pressed: true });
            const hover = previewMode(state) === "hover";
            return settle({ ...disarmed, pressed: false, userPaused: hover });
        }
        case "played":
            if (event.generation !== state.live)
                return { state, effects: [] };
            return { state: { ...state, live: null }, effects: [] };
        case "playFailed": {
            if (event.generation !== state.live)
                return { state, effects: [] };
            if (event.name === "AbortError")
                return { state: { ...state, live: null }, effects: [] };
            if (event.name === "NotAllowedError")
                return settle(forget({ ...state, forcedButton: true }));
            // Any other rejection: back to play. In hover mode it counts as a pause while the pointer or focus is there.
            const held = previewMode(state) === "hover" && (state.hover || state.focus);
            return settle({ ...state, pressed: false, userPaused: held });
        }
        case "error":
            if (state.failed)
                return { state, effects: [] };
            return {
                state: { ...state, failed: true, playing: false, live: null, generation: state.generation + 1 },
                effects: [{ type: "fail" }],
            };
        case "inputs":
            if (event.canHover === state.canHover && event.reducedMotion === state.reducedMotion)
                return { state, effects: [] };
            return settle(forget({ ...state, canHover: event.canHover, reducedMotion: event.reducedMotion }));
        case "hidden":
            return settle(forget(state));
        case "close":
            return {
                state: { ...state, closed: true, playing: false, live: null, generation: state.generation + 1 },
                effects: [{ type: "teardown" }],
            };
    }
}
export function previewView(state) {
    if (state.playing)
        return { playing: true, chip: null };
    if (previewMode(state) === "hover")
        return { playing: false, chip: "play" };
    // Button mode: touch says Tap to play; reduced motion and the NotAllowedError switch say nothing.
    const tap = !state.canHover && !state.reducedMotion && !state.forcedButton;
    return { playing: false, chip: tap ? "tap" : null };
}
//# sourceMappingURL=media-video-core.js.map