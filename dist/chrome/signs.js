// The "!" signs on fields a publish rule still wants something from (#102, Q1 B; rule 13 of
// docs/specs/2026-12-102-field-markers-policy.md). `wearsSign` and `placeSign` are the rules, pure; `Signs` is their
// shell. DOM only, no zod: it ships to the browser. The mount says which fields are signed (`syncSigns`, its one caller).
//
// Invariants
// - One `.cms-sign` per element named in `sync`, in the chrome's root, `aria-hidden` (the words are in the field's own
//   description) and `pointer-events: none`. Nothing goes into host markup. A field that leaves the set loses its node
//   at once; one that stays keeps its own. `destroy()` removes them all.
// - Placed only through `--cms-sign-*` custom properties, from rendered boxes in window coordinates, in one frame after
//   whatever moved them (`BoxTracker`). A new sign stays hidden until that frame. All boxes are read before anything is
//   written, so a frame costs one layout whatever the number of signs.
// - A field is placed by the box it is seen as (`seenBox`, media-render.ts), asked again in every frame: a render may
//   have put another image there. The frame then follows the new element, whose first report asks for one frame more;
//   nothing changed in that one, so it is the last.
// - The message badge moves in the same frame, before the signs are read (`placeBadge`), so `sync` is told every marked
//   field on show, signed or not. A frame asks for another only if `placeBadge` moved the badge to another field.
// - Never over an item toolbar or chip that shows. "Shows" is what is rendered: it takes the pointer, is visible and
//   has a box, which covers the active item's with a mouse, every item's without hover, and a hidden slide's never.
// - Moves no scroll, resize or observed box tells of: one MutationObserver on the scanned root, for the attributes that
//   say whose toolbar shows (`data-cms-active`, `data-cms-open`), a toolbar's own placing (`style`), and elements that
//   come, go or change places (an item being dragged). What the chrome writes in its own root doesn't count, so a
//   measurement never asks for the next. Bound: it exists only while a marked field does, and all it does is ask the
//   tracker for its one frame.
// - Known limits: a field clipped by a host's scrolling container keeps its sign at its corner, as a veil does; a host's
//   own transform moves a field unheard until the next frame anything else asks for, as does `hover` turning on or off.
import { BoxTracker } from "./box-tracker.js";
import { element } from "./dom.js";
import { seenBox } from "./media-render.js";
/** Whether a field wears a sign: it is missing something, and doesn't say what in the badge. */
export const wearsSign = ({ shown, message, offSlide }) => shown === "unready" && !message && !offSlide;
/** A window's sides are whole pixels and boxes aren't: a full-width field's corner may round to just past one. */
const ROUNDING = 1;
const within = (value, size) => value >= -ROUNDING && value <= size + ROUNDING;
const hold = (value, most) => Math.max(0, Math.min(value, most));
/** Where a field's sign goes: centred on its top right corner, held inside the window. Undefined hides it. */
export function placeSign({ field, size, window, covers }) {
    if (!field || field.right <= field.left || field.bottom <= field.top)
        return undefined;
    if (!within(field.right, window.width) || !within(field.top, window.height))
        return undefined;
    const left = hold(field.right - size.width / 2, window.width - size.width);
    const top = hold(field.top - size.height / 2, window.height - size.height);
    const covered = covers.some((cover) => left < cover.right && left + size.width > cover.left && top < cover.bottom && top + size.height > cover.top);
    return covered ? undefined : { left, top };
}
const boxOf = (node) => node.isConnected && node.getClientRects().length > 0 ? node.getBoundingClientRect() : undefined;
/** The boxes of the item toolbars that show under `root`: with no hover, an item's is its chip until it opens. */
function shownTools(root) {
    return [...root.querySelectorAll(".cms-item__tools")].flatMap((tools) => {
        const { pointerEvents, visibility } = getComputedStyle(tools);
        const box = pointerEvents === "none" || visibility === "hidden" ? undefined : boxOf(tools);
        return box ? [box] : [];
    });
}
export class Signs {
    container;
    root;
    placeBadge;
    view;
    signs = new Map();
    tracker;
    marked = [];
    watch;
    /** `root` is where the mount scans; `placeBadge` draws the badge where its field is now. */
    constructor(container, root, placeBadge, view = window) {
        this.container = container;
        this.root = root;
        this.placeBadge = placeBadge;
        this.view = view;
        this.tracker = new BoxTracker(() => this.measure(), view);
    }
    /** The signs up now, by field element. */
    get shown() {
        return this.signs;
    }
    /** Puts a sign on exactly `signed`, and follows the boxes `marked` are seen as (the signed fields and the message's). */
    sync(signed, marked) {
        const wanted = new Set(signed);
        for (const [field, node] of this.signs) {
            if (wanted.has(field))
                continue;
            node.remove();
            this.signs.delete(field);
        }
        for (const field of wanted) {
            if (this.signs.has(field))
                continue;
            const node = element("div", { class: "cms-sign", "aria-hidden": "true", hidden: true }, ["!"]);
            this.signs.set(field, node);
            this.container.append(node);
        }
        this.marked = marked;
        this.tracker.follow(marked.map(seenBox));
        this.watchMoves(marked.length > 0);
        this.tracker.schedule();
    }
    /** Measures again in the next frame, while a marked field is followed: a content render may have moved the page. */
    remeasure() {
        this.tracker.schedule();
    }
    destroy() {
        this.sync([], []);
    }
    watchMoves(on) {
        if (on === (this.watch !== undefined))
            return;
        this.watch?.disconnect();
        this.watch = undefined;
        if (!on)
            return;
        this.watch = new MutationObserver((records) => {
            const moves = ({ target, attributeName }) => !this.container.contains(target) &&
                (attributeName !== "style" || (target instanceof Element && target.matches(".cms-item__tools")));
            if (records.some(moves))
                this.tracker.schedule();
        });
        this.watch.observe(this.root, {
            subtree: true,
            childList: true,
            attributeFilter: ["data-cms-active", "data-cms-open", "style"],
        });
    }
    measure() {
        this.placeBadge();
        this.tracker.follow(this.marked.map(seenBox));
        const nodes = [...this.signs.values()];
        if (nodes.length === 0)
            return;
        // Shown to be measured: nothing is painted before the end of this frame.
        for (const node of nodes)
            node.hidden = false;
        const size = nodes[0].getBoundingClientRect();
        const window = {
            width: this.view.document.documentElement.clientWidth || this.view.innerWidth,
            height: this.view.innerHeight,
        };
        const covers = shownTools(this.root);
        const places = [...this.signs].map(([field, node]) => [node, placeSign({ field: boxOf(seenBox(field)), size, window, covers })]);
        for (const [node, place] of places) {
            node.hidden = place === undefined;
            if (!place)
                continue;
            node.style.setProperty("--cms-sign-left", `${place.left}px`);
            node.style.setProperty("--cms-sign-top", `${place.top}px`);
        }
    }
}
//# sourceMappingURL=signs.js.map