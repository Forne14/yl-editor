import { readMediaValue } from "./media-value.js";
import { planVideoRender, planVideoRestore, sourcePlace, } from "./video-render-core.js";
const CANDIDATES = "img, picture, video, svg, canvas, object, embed, iframe";
const OTHER_TAGS = new Set(["svg", "canvas", "object", "embed", "iframe"]);
const isChrome = (node) => node.classList.contains("cms-root");
/** Whether `node` is fallback content of a `<video>` between itself and `field` (M10: not a candidate). */
function insideVideo(node, field) {
    for (let at = node.parentElement; at && at !== field; at = at.parentElement)
        if (at.localName === "video")
            return true;
    return false;
}
/** Whether `node` sits in the chrome's own nodes or in another field, between itself and `field`. */
function outsideField(node, field) {
    for (let at = node; at && at !== field; at = at.parentElement)
        if (isChrome(at) || at.hasAttribute("data-edit-field"))
            return true;
    return false;
}
const ownImg = (picture) => [...picture.children].find((child) => child.localName === "img");
/** The target `element` (the field itself or its one candidate) makes. */
function targetOf(field, element) {
    const tag = element.localName;
    if (tag === "img")
        return { kind: "img", field, img: element };
    if (tag === "picture") {
        const img = ownImg(element);
        return img
            ? { kind: "picture", field, picture: element, img }
            : { kind: "none", field, reason: "picture-without-img" };
    }
    if (tag === "video")
        return { kind: "video", field, video: element };
    return { kind: "none", field, reason: "other" };
}
/**
 * What the content render of `field` targets, from its markup now: the field itself when it is an `<img>`, `<picture>`
 * or `<video>`; else its one candidate (an `<img>` inside a `<picture>` counts as the picture); an empty wrapper; or
 * none (other content, several candidates, a nested media field, a `<picture>` without an `<img>`).
 */
export function findTarget(field) {
    const tag = field.localName;
    if (tag === "img" || tag === "picture" || tag === "video" || OTHER_TAGS.has(tag))
        return targetOf(field, field);
    const nested = [...field.querySelectorAll('[data-edit-field][data-edit-type="media"]')].some((inner) => !outsideField(inner.parentElement ?? field, field));
    if (nested)
        return { kind: "none", field, reason: "nested" };
    const candidates = [...field.querySelectorAll(CANDIDATES)].filter((node) => !outsideField(node, field) &&
        !insideVideo(node, field) &&
        !(node.localName === "img" && node.parentElement?.localName === "picture"));
    const [only] = candidates;
    if (candidates.length > 1)
        return { kind: "none", field, reason: "many" };
    if (only)
        return targetOf(field, only);
    return [...field.children].some((child) => !isChrome(child))
        ? { kind: "none", field, reason: "other" }
        : { kind: "empty", field };
}
/** `<div data-edit-field="page:hero" data-edit-type="media">`: enough for a developer to find the element. */
function describe(node) {
    const attributes = [...node.attributes]
        .filter((attribute) => attribute.name === "id" || attribute.name.startsWith("data-edit-"))
        .map((attribute) => (attribute.value === "" ? attribute.name : `${attribute.name}="${attribute.value}"`));
    return `<${[node.localName, ...attributes].join(" ")}>`;
}
/** Warns once per field element per kind. Make one per mount, so a rescan doesn't repeat a warning but a new mount does. */
export function createMediaWarnings() {
    const told = new WeakMap();
    return (field, kind, message) => {
        const kinds = told.get(field) ?? new Set();
        if (kinds.has(kind))
            return;
        kinds.add(kind);
        told.set(field, kinds);
        console.warn(`[yl-editor] ${describe(field)} ${message} See docs/chrome.md → Media fields.`);
    };
}
/** The image element a target shows, if it has one. */
function targetImage(target) {
    return target.kind === "img" || target.kind === "picture" ? target.img : undefined;
}
/** findTarget plus the warnings about the field's markup. Call at scan, attach, swap and refresh. */
export function checkMediaField(field, warn) {
    const target = findTarget(field);
    const noRender = "gets no content render; listen for cms:change and render it yourself.";
    if (target.kind === "none") {
        if (target.reason === "other")
            warn(field, "other", `is not an image, picture, video or a wrapper of at most one, so it ${noRender}`);
        else if (target.reason === "many")
            warn(field, "other", `holds more than one image, so it ${noRender}`);
        else if (target.reason === "nested")
            warn(field, "nested", `holds another media field inside it, so it ${noRender} The inner field renders.`);
        else
            warn(field, "picture", "is a <picture> without an <img>, so it gets no content render. Give it an <img>.");
    }
    if (target.kind === "video")
        checkVideo(field, target.video, warn);
    const img = targetImage(target);
    if (img) {
        const sources = target.kind === "picture" ? [...target.picture.querySelectorAll("source")] : [];
        if (img.hasAttribute("data-src") ||
            img.hasAttribute("data-srcset") ||
            sources.some((s) => s.hasAttribute("data-srcset")))
            warn(field, "lazy", "has data-src or data-srcset (a lazy loader): the content render sets src and srcset, which the loader may overwrite. Render it from cms:change instead.");
        if (sources.some((source) => source.hasAttribute("media")))
            warn(field, "art", "has <source media> (art direction): while editing, the new image shows one crop at every width. Render it from cms:change to keep it.");
        const element = target.kind === "picture" ? target.picture : img;
        if (element.hasAttribute("data-edit-item"))
            warn(field, "item", `is an <${element.localName}> that is a data-edit-item, which can't hold the list's item chrome. Wrap it in an element.`);
    }
    if (!["img", "picture", "video"].includes(field.localName)) {
        const display = getComputedStyle(field).display;
        if (display === "inline" || display === "contents")
            warn(field, "inline", `is display: ${display}, so the badge sits on its image, and the popover opens under it only when the field has no box. Make it block-level or inline-block.`);
    }
    return target;
}
/** The markup warnings of a video field (R7, M14): one kind each. */
function checkVideo(field, video, warn) {
    const sources = directSources(video);
    if (video.hasAttribute("data-src") || sources.some((source) => source.hasAttribute("data-src")))
        warn(field, "lazy", "has data-src (a lazy loader): the content render sets src, which the loader may overwrite. Render it from cms:change instead.");
    if (video.hasAttribute("src") && sources.length > 0)
        warn(field, "video-src", "has a src and <source> children: src wins, so the content render writes src and leaves the sources. Keep one.");
    // The property, not the attribute: React sets only the property.
    if (video.hasAttribute("autoplay") && !video.muted)
        warn(field, "autoplay", "has autoplay but isn't muted: browsers won't autoplay it, so it stays on its poster. Add muted.");
    if (sources.some((source) => source.hasAttribute("media")))
        warn(field, "art", "has <source media> (art direction): while editing, the new video plays at every width. Render it from cms:change to keep it.");
    if (video.hasAttribute("data-edit-item"))
        warn(field, "item", "is a <video> that is a data-edit-item, which can't hold the list's item chrome. Wrap it in an element.");
}
/** The image or video a target shows; undefined for an empty field or one with no single target. */
export function mediaElement(target) {
    return target.kind === "video" ? target.video : targetImage(target);
}
/** What the popover opens under: the field, or its target's element when the field has no client rects. */
export function anchorElement(field) {
    if (field.getClientRects().length > 0)
        return field;
    return mediaElement(findTarget(field)) ?? field;
}
/**
 * The element whose rendered box a field is seen as: the one place that decides it for the badge, the "!" signs, their
 * tracking and Go to field's scroll (#102). A media field laid out inline (as a `<picture>` is by default) or with
 * `display: contents` has a box that isn't its image's (a line's, or none): it is seen as its image or video, if that
 * has a size. Every other field, a block wrapper or block `<picture>` included, is its own box, which its outline is drawn
 * on. Read from the markup and the layout at each call, so ask again after a render.
 */
export function seenBox(field) {
    if (field.dataset.editType !== "media")
        return field;
    if (!["inline", "contents"].includes(getComputedStyle(field).display))
        return field;
    const media = mediaElement(findTarget(field));
    const box = media?.getBoundingClientRect();
    return media && box && box.width > 0 && box.height > 0 ? media : field;
}
/** The current value's preview, with no request: the image's currentSrc, else its src attribute, else none (the tile). */
export function previewSource(target) {
    const img = targetImage(target);
    if (!img)
        return null;
    const current = typeof img.currentSrc === "string" ? img.currentSrc : "";
    return current !== "" ? current : img.getAttribute("src") || null;
}
const directSources = (video) => [...video.children].filter((child) => child.localName === "source");
/** A video with no `src` and no `<source src>` (Q-I). */
const videoIsEmpty = (video) => !video.getAttribute("src")?.trim() && !directSources(video).some((source) => source.getAttribute("src")?.trim());
/** Whether `field` shows nothing: an empty wrapper ("image"), or a video with no src and no `<source src>` (Q-I). */
export function emptyKind(field) {
    const target = findTarget(field);
    if (target.kind === "empty")
        return "image";
    return target.kind === "video" && videoIsEmpty(target.video) ? "video" : undefined;
}
/**
 * Fields dressed with data-cms-empty: the value the host had on that attribute (null: none), and the text it shows on
 * an empty wrapper and on a wrapper of an empty video.
 */
const dressed = new WeakMap();
/**
 * Matches data-cms-empty to the wrapper, on a dressed field only. Call after a cancelled cms:change too. A `<video>`
 * field never gets it (Q-I: its description says it is empty).
 */
export function refreshEmpty(field) {
    const dress = dressed.get(field);
    if (!dress)
        return;
    const empty = field.localName === "video" ? undefined : emptyKind(field);
    if (empty === "image")
        field.setAttribute("data-cms-empty", dress.text);
    else if (empty === "video")
        field.setAttribute("data-cms-empty", dress.videoText);
    else
        field.removeAttribute("data-cms-empty");
}
/**
 * Dresses `field` with data-cms-empty while it is an empty wrapper; its value is `text` (`mediaAdd`), or `videoText`
 * (`mediaAddVideo`) on a wrapper of an empty `<video>`, which the stylesheet's `::before` shows. The closure gives the
 * attribute back.
 */
export function markEmpty(field, text = "", videoText = text) {
    if (!dressed.has(field))
        dressed.set(field, { before: field.getAttribute("data-cms-empty"), text, videoText });
    refreshEmpty(field);
    let done = false;
    return () => {
        if (done || !dressed.has(field))
            return;
        done = true;
        const before = dressed.get(field)?.before ?? null;
        dressed.delete(field);
        if (before === null)
            field.removeAttribute("data-cms-empty");
        else
            field.setAttribute("data-cms-empty", before);
    };
}
const altOf = (value) => (value.decorative ? "" : (value.alt ?? ""));
/**
 * Writes `value` with `render` into `target`, within the rules at the top of this file, and returns every change so
 * restoreRender can give it back. `render` null (unresolved) or of the other kind writes nothing, except an alt-only
 * change (`previous` has the same id), which needs no render. `warn` hears a video render's warnings.
 */
export function applyRender(target, render, value, options = {}) {
    if (target.kind === "video")
        return applyVideoRender(target, render, value, options);
    const { field } = target;
    const changes = [];
    const write = { field, changes };
    const set = (element, name, next) => {
        const before = element.getAttribute(name);
        if (before === next)
            return;
        changes.push({ type: "attribute", element, name, before });
        if (next === null)
            element.removeAttribute(name);
        else
            element.setAttribute(name, next);
    };
    const remove = (node) => {
        const parent = node.parentNode;
        if (!parent)
            return;
        changes.push({ type: "remove", node, parent, next: node.nextSibling });
        node.remove();
    };
    const finish = () => {
        refreshEmpty(field);
        return write;
    };
    if (target.kind === "none")
        return write;
    const element = target.kind === "picture" ? target.picture : target.kind === "img" ? target.img : undefined;
    if (value === null) {
        // A wrapper is emptied of what it shows; an <img> or <picture> field can't be.
        if (element && element !== field)
            remove(element);
        return finish();
    }
    const img = targetImage(target);
    if (img && options.previous && options.previous.id === value.id) {
        set(img, "alt", altOf(value));
        return finish();
    }
    if (!render || render.kind !== "image")
        return write;
    const sources = (render.sources ?? []).filter((source) => source.type.trim() !== "" && source.srcset.trim() !== "");
    const writeImg = (node) => {
        set(node, "src", render.src);
        set(node, "srcset", render.srcset ?? null);
        set(node, "alt", altOf(value));
        const width = node.getAttribute("width");
        // Keep the host's width; its height follows the new image's aspect ratio. Only attributes the host had.
        if (width !== null && node.hasAttribute("height") && /^\d+$/.test(width) && Number(width) > 0)
            set(node, "height", String(Math.round((Number(width) * render.height) / render.width)));
    };
    if (target.kind === "empty") {
        const doc = field.ownerDocument;
        const image = doc.createElement("img");
        image.setAttribute("src", render.src);
        if (render.srcset !== undefined)
            image.setAttribute("srcset", render.srcset);
        image.setAttribute("alt", altOf(value));
        let node = image;
        if (sources.length > 0) {
            node = doc.createElement("picture");
            for (const source of sources) {
                const entry = doc.createElement("source");
                entry.setAttribute("type", source.type);
                entry.setAttribute("srcset", source.srcset);
                node.append(entry);
            }
            node.append(image);
        }
        const before = [...field.childNodes].find((child) => !(child instanceof Element && isChrome(child))) ?? null;
        field.insertBefore(node, before);
        changes.push({ type: "insert", node });
        return finish();
    }
    if (target.kind === "picture") {
        const existing = [...target.picture.children].filter((child) => child.localName === "source");
        const sizes = existing[0]?.getAttribute("sizes") ?? null;
        sources.forEach((source, index) => {
            const old = existing[index];
            if (old) {
                set(old, "type", source.type);
                set(old, "srcset", source.srcset);
                set(old, "width", null);
                set(old, "height", null);
                return;
            }
            const entry = field.ownerDocument.createElement("source");
            entry.setAttribute("type", source.type);
            entry.setAttribute("srcset", source.srcset);
            if (sizes !== null)
                entry.setAttribute("sizes", sizes);
            target.picture.insertBefore(entry, target.img);
            changes.push({ type: "insert", node: entry });
        });
        for (const old of existing.slice(sources.length))
            remove(old);
    }
    writeImg(target.img);
    return finish();
}
/** Gives back what `write` changed, in reverse order. */
export function restoreRender(write) {
    if (write.video)
        return restoreVideoWrites(write.field, [write]);
    for (const change of [...write.changes].reverse()) {
        if (change.type === "attribute") {
            if (change.before === null)
                change.element.removeAttribute(change.name);
            else
                change.element.setAttribute(change.name, change.before);
        }
        else if (change.type === "insert")
            change.node.parentNode?.removeChild(change.node);
        else
            change.parent.insertBefore(change.node, change.next?.parentNode === change.parent ? change.next : null);
    }
    refreshEmpty(write.field);
}
// ---------- A `<video>` target (#90): video-render-core.ts decides, this carries it out ----------
/** The chrome's weak note per host video: it paused this video after a `load()` (M1). */
const heldVideos = new WeakMap();
/** Video writes already given back: a second restore does nothing (R3). */
const givenBack = new WeakSet();
function markupOf(video) {
    return {
        src: video.getAttribute("src"),
        poster: video.getAttribute("poster"),
        sources: directSources(video).map((source) => ({
            src: source.getAttribute("src"),
            type: source.getAttribute("type"),
        })),
    };
}
/** Read immediately before the first write, after cms:change and the ticket re-check (M1, M12). */
function playbackOf(video) {
    return {
        paused: video.paused,
        ended: video.ended,
        autoplay: video.hasAttribute("autoplay"),
        played: video.played?.length ?? 0,
        readyState: video.readyState,
        held: heldVideos.get(video) ?? false,
    };
}
function applyVideoRender(target, render, value, options) {
    const { field, video } = target;
    const changes = [];
    const write = { field, changes, video };
    const input = value === null
        ? { type: "none" }
        : options.previous && options.previous.id === value.id
            ? { type: "same" }
            : render
                ? { type: "render", render }
                : undefined;
    if (!input)
        return write;
    const sources = directSources(video);
    const plan = planVideoRender(markupOf(video), playbackOf(video), input);
    for (const kind of plan.warnings)
        options.warn?.(kind);
    for (const effect of plan.effects) {
        if (effect.type === "attribute") {
            const element = effect.on === "video" ? video : sources[effect.on];
            if (!element)
                continue;
            changes.push({ type: "attribute", element, name: effect.name, before: element.getAttribute(effect.name) });
            if (effect.value === null)
                element.removeAttribute(effect.name);
            else
                element.setAttribute(effect.name, effect.value);
        }
        else if (effect.type === "add") {
            const node = video.ownerDocument.createElement("source");
            node.setAttribute("src", effect.src);
            if (effect.mediaType !== null)
                node.setAttribute("type", effect.mediaType);
            const last = directSources(video).at(-1);
            video.insertBefore(node, last ? last.nextSibling : video.firstChild);
            changes.push({ type: "insert", node });
        }
        else if (effect.type === "remove") {
            const node = sources[effect.at];
            if (!node)
                continue;
            changes.push({ type: "remove", node, parent: video, next: node.nextSibling });
            node.remove();
        }
        else if (effect.type === "load")
            video.load();
        else
            video.pause();
    }
    heldVideos.set(video, plan.held);
    refreshEmpty(field);
    return write;
}
/**
 * Gives video `writes` back (oldest first), as video-render-core.ts's restore plan says: only where the element is still
 * in the field's current target video, then at most one `load()` (M3, M4).
 */
function restoreVideoWrites(field, writes) {
    const pending = writes.filter((write) => !givenBack.has(write));
    for (const write of pending)
        givenBack.add(write);
    const target = findTarget(field);
    const video = target.kind === "video" ? target.video : null;
    const changes = pending.flatMap((write) => write.changes);
    // A source one of these writes removed from the video goes back before the changes made on it are undone.
    const removed = new Set(changes.flatMap((change) => (change.type === "remove" && change.parent === video ? [change.node] : [])));
    const inVideo = (node) => video !== null && (node === video || node.parentNode === video || removed.has(node));
    const recorded = changes.map((change) => change.type === "attribute"
        ? { kind: "attribute", name: change.name, inTarget: inVideo(change.element) }
        : change.type === "insert"
            ? { kind: "insert", inTarget: inVideo(change.node) }
            : { kind: "remove", inTarget: change.parent === video });
    const playback = video
        ? playbackOf(video)
        : { paused: false, ended: false, autoplay: false, played: 0, readyState: 0, held: false };
    const plan = planVideoRestore(recorded, playback, video ? { connected: video.isConnected } : null);
    for (const at of plan.undo) {
        const change = changes[at];
        if (!change || !video)
            continue;
        if (change.type === "attribute") {
            if (change.before === null)
                change.element.removeAttribute(change.name);
            else
                change.element.setAttribute(change.name, change.before);
        }
        else if (change.type === "insert")
            change.node.parentNode?.removeChild(change.node);
        else {
            const children = [...video.childNodes];
            const next = change.next === null
                ? "end"
                : change.next.parentNode === video
                    ? children.indexOf(change.next)
                    : "gone";
            const place = sourcePlace(children.map((child) => (child instanceof Element ? child.localName : "#text")), next);
            video.insertBefore(change.node, place === null ? null : (children[place] ?? null));
        }
    }
    if (video) {
        if (plan.load)
            video.load();
        if (plan.pause)
            video.pause();
        heldVideos.set(video, plan.held);
    }
    refreshEmpty(field);
}
/** Gives `writes` back, newest first: image writes one by one, video writes together (one `load()`, M3). */
function restoreWrites(field, writes) {
    for (const write of [...writes].reverse())
        if (!write.video)
            restoreRender(write);
    const videos = writes.filter((write) => write.video);
    if (videos.length > 0)
        restoreVideoWrites(field, videos);
}
/** Fires the bubbling, cancelable `cms:change` for a media field. False when a listener called preventDefault(). */
export function dispatchMediaChange(field, detail) {
    return field.dispatchEvent(new CustomEvent("cms:change", { bubbles: true, cancelable: true, detail }));
}
/** A video render's warnings (R7, M11), one kind each. */
const VIDEO_WARNINGS = {
    kind: `got a render of kind "image" for a <video>: nothing was written. Render it from cms:change.`,
    poster: "got a video render with no poster: the host's poster was removed, so the page shows the first frame.",
    srcset: "got a video source whose srcset holds more than one URL or a descriptor: it was skipped. A video source takes one URL.",
};
const abortError = () => new DOMException("The editor was destroyed", "AbortError");
export function createMediaRenderer({ client, warn }) {
    const cache = new Map();
    /** One promise per `key` + id while its request is queued or in flight. */
    const inflight = new Map();
    let queue = new Map();
    let scheduled = false;
    let destroyed = false;
    const controller = new AbortController();
    const tickets = new WeakMap();
    const cacheKey = (key, id) => `${key}\n${id}`;
    /** A new ticket for `record`, and the check that it is still the newest. */
    const take = (record) => {
        const ticket = (tickets.get(record) ?? 0) + 1;
        tickets.set(record, ticket);
        return () => !destroyed && tickets.get(record) === ticket;
    };
    const flush = () => {
        scheduled = false;
        const batch = queue;
        queue = new Map();
        for (const [key, waiting] of batch)
            client.media(key, [...waiting.keys()], { signal: controller.signal }).then((renders) => {
                for (const [id, waiter] of waiting) {
                    const render = renders.get(id) ?? null;
                    if (render && !destroyed)
                        cache.set(cacheKey(key, id), render);
                    waiter.resolve(render);
                }
            }, (error) => {
                for (const waiter of waiting.values())
                    waiter.reject(error);
            });
    };
    const lookup = (key, id) => {
        const slot = cacheKey(key, id);
        const hit = cache.get(slot);
        if (hit)
            return Promise.resolve(hit);
        if (destroyed)
            return Promise.reject(abortError());
        const running = inflight.get(slot);
        if (running)
            return running;
        const promise = new Promise((resolve, reject) => {
            const waiting = queue.get(key) ?? new Map();
            waiting.set(id, { resolve, reject });
            queue.set(key, waiting);
        });
        inflight.set(slot, promise);
        const release = () => {
            if (inflight.get(slot) === promise)
                inflight.delete(slot);
        };
        promise.then(release, release);
        if (!scheduled) {
            scheduled = true;
            queueMicrotask(flush);
        }
        return promise;
    };
    return {
        cached: (key, id) => cache.get(cacheKey(key, id)),
        remember: (key, media) => {
            if (!destroyed)
                cache.set(cacheKey(key, media.id), media.render);
        },
        resolve: async (key, ids) => {
            const renders = new Map();
            const found = await Promise.all([...new Set(ids)].map(async (id) => [id, await lookup(key, id)]));
            for (const [id, render] of found)
                if (render)
                    renders.set(id, render);
            return renders;
        },
        render: async ({ record, field, key, path, value, previous }) => {
            if (destroyed)
                return { status: "stale" };
            const current = take(record);
            const read = readMediaValue(value);
            let render;
            if (read.status === "empty")
                render = undefined;
            else if (read.status === "unreadable")
                render = null;
            else {
                render = await lookup(key, read.media.id).catch(() => null);
                if (!current())
                    return { status: "stale" };
            }
            const proceed = dispatchMediaChange(field, { key, path, value, render });
            // A listener may have started a newer render, or destroyed the editor.
            if (!current())
                return { status: "stale" };
            if (!proceed) {
                refreshEmpty(field);
                return { status: "prevented" };
            }
            if (read.status === "unreadable" || render === null)
                return { status: "unresolved" };
            const target = findTarget(field);
            if (target.kind === "none")
                return { status: "skipped" };
            if (target.kind !== "video" && render?.kind === "video") {
                warn?.(field, "kind", `got a render of kind "video" for an image: nothing was written. Render it from cms:change.`);
                return { status: "skipped" };
            }
            const was = previous === undefined ? undefined : readMediaValue(previous);
            const write = applyRender(target, render, read.status === "media" ? read.media : null, {
                previous: was?.status === "media" ? was.media : null,
                warn: (kind) => warn?.(field, kind, VIDEO_WARNINGS[kind]),
            });
            return { status: "written", write };
        },
        announce: ({ record, field, key, path, value }) => {
            if (destroyed)
                return;
            take(record);
            dispatchMediaChange(field, { key, path, value, render: undefined });
        },
        restore: ({ record, field, key, path, value }, writes) => {
            if (destroyed)
                return false;
            const current = take(record);
            const read = readMediaValue(value);
            const render = read.status === "empty"
                ? undefined
                : read.status === "media"
                    ? (cache.get(cacheKey(key, read.media.id)) ?? null)
                    : null;
            const proceed = dispatchMediaChange(field, { key, path, value, render });
            if (!current())
                return false;
            if (!proceed) {
                refreshEmpty(field);
                return false;
            }
            restoreWrites(field, writes);
            refreshEmpty(field);
            return true;
        },
        destroy: () => {
            if (destroyed)
                return;
            destroyed = true;
            controller.abort(abortError());
            cache.clear();
            for (const waiting of queue.values())
                for (const waiter of waiting.values())
                    waiter.reject(abortError());
            queue = new Map();
            inflight.clear();
        },
    };
}
//# sourceMappingURL=media-render.js.map