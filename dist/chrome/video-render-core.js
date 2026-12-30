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
/** `held`, cleared when the video is seen not paused. */
const heldNow = (playback) => playback.held && playback.paused;
/**
 * Whether the video is paused by intent (M1): held by the chrome, or paused, not ended, and not an `autoplay` that
 * hasn't started yet (Q-B: a loop still waiting for its autoplay reads as playing).
 */
export function pausedIntent(playback) {
    if (heldNow(playback))
        return true;
    if (!playback.paused || playback.ended)
        return false;
    return !playback.autoplay || playback.played > 0 || playback.readyState === 4;
}
const isUrlWrite = (effect) => effect.type === "add" || effect.type === "remove" || (effect.type === "attribute" && effect.name !== "poster");
/** Appends `load`, then `pause` when paused by intent, after writes that changed a URL; the `held` note that follows. */
function finish(effects, warnings, playback) {
    if (!effects.some(isUrlWrite))
        return { effects, warnings, held: heldNow(playback) };
    effects.push({ type: "load" });
    const pause = pausedIntent(playback);
    if (pause)
        effects.push({ type: "pause" });
    return { effects, warnings, held: pause };
}
/** What a render writes into the video, and whether it loads and pauses again. */
export function planVideoRender(markup, playback, input) {
    const effects = [];
    const warnings = [];
    const set = (on, name, before, value) => {
        if (before !== value)
            effects.push({ type: "attribute", on, name, value });
    };
    if (input.type === "same")
        return { effects, warnings, held: heldNow(playback) };
    if (input.type === "none") {
        set("video", "poster", markup.poster, null);
        set("video", "src", markup.src, null);
        markup.sources.forEach((_source, at) => effects.push({ type: "remove", at }));
        return finish(effects, warnings, playback);
    }
    const { render } = input;
    if (render.kind !== "video")
        return { effects, warnings: ["kind"], held: heldNow(playback) };
    const poster = render.poster ?? null;
    if (poster === null)
        warnings.push("poster");
    set("video", "poster", markup.poster, poster);
    if (markup.sources.length === 0 || markup.src !== null) {
        set("video", "src", markup.src, render.src);
        return finish(effects, warnings, playback);
    }
    const wanted = [];
    for (const source of render.sources ?? []) {
        const url = source.srcset.trim();
        if (url === "")
            continue;
        if (/\s/.test(url)) {
            if (!warnings.includes("srcset"))
                warnings.push("srcset");
            continue;
        }
        wanted.push({ src: url, type: source.type.trim() === "" ? null : source.type.trim() });
    }
    if (!wanted.some((source) => source.src === render.src))
        wanted.push({ src: render.src, type: null });
    wanted.forEach((source, at) => {
        const old = markup.sources[at];
        if (!old) {
            effects.push({ type: "add", src: source.src ?? "", mediaType: source.type });
            return;
        }
        set(at, "src", old.src, source.src);
        set(at, "type", old.type, source.type);
    });
    for (let at = wanted.length; at < markup.sources.length; at++)
        effects.push({ type: "remove", at });
    return finish(effects, warnings, playback);
}
/**
 * How restore gives a render's changes back (R3, M3, M4): the changes still in the current target video, newest first,
 * then one `load` if a URL change was undone and the video is connected, then the pause rule. `target` null: the field
 * has no target video now, so nothing is undone.
 */
export function planVideoRestore(changes, playback, target) {
    const undo = [];
    if (target)
        for (let at = changes.length - 1; at >= 0; at--)
            if (changes[at]?.inTarget)
                undo.push(at);
    const url = undo.some((at) => {
        const change = changes[at];
        return change !== undefined && (change.kind !== "attribute" || change.name === "src" || change.name === "type");
    });
    const load = url && target !== null && target.connected;
    const pause = load && pausedIntent(playback);
    return { undo, load, pause, held: pause || heldNow(playback) };
}
/**
 * Where a removed `<source>` goes back (M4), as the index of the child to insert before, or null to append. `children`
 * are the video's child nodes now (`localName`, or `#text`). `next` is its old next sibling's index now, "end" when it
 * was the last child, or "gone" when that sibling has left. Never after a `<track>`.
 */
export function sourcePlace(children, next) {
    if (typeof next === "number")
        return next;
    const last = children.lastIndexOf("source");
    if (next === "gone" && last >= 0)
        return last + 1 < children.length ? last + 1 : null;
    const track = children.findIndex((child, at) => at > last && child === "track");
    return track >= 0 ? track : null;
}
//# sourceMappingURL=video-render-core.js.map