import { readMediaValue } from "./media-value.js";
const CANDIDATES = "img, picture, video, svg, canvas, object, embed, iframe";
const OTHER_TAGS = new Set(["svg", "canvas", "object", "embed", "iframe"]);
const isChrome = (node) => node.classList.contains("cms-root");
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
    const candidates = [...field.querySelectorAll(CANDIDATES)].filter((node) => !outsideField(node, field) && !(node.localName === "img" && node.parentElement?.localName === "picture"));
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
        warn(field, "video", `targets a <video>: video fields get no content render yet, so it ${noRender}`);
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
            warn(field, "inline", `is display: ${display}, so the badge and popover anchor on its image instead. Make it block-level or inline-block.`);
    }
    return target;
}
/** What the badge and popover anchor on: the field, or its target's element when the field has no client rects. */
export function anchorElement(field) {
    if (field.getClientRects().length > 0)
        return field;
    const target = findTarget(field);
    return targetImage(target) ?? (target.kind === "video" ? target.video : field);
}
/** The current value's preview, with no request: the image's currentSrc, else its src attribute, else none (the tile). */
export function previewSource(target) {
    const img = targetImage(target);
    if (!img)
        return null;
    const current = typeof img.currentSrc === "string" ? img.currentSrc : "";
    return current !== "" ? current : img.getAttribute("src") || null;
}
/** Fields dressed with data-cms-empty: the value the host had on that attribute (null: none), and the text it shows. */
const dressed = new WeakMap();
/** Matches data-cms-empty to the wrapper, on a dressed field only. Call after a cancelled cms:change too. */
export function refreshEmpty(field) {
    const dress = dressed.get(field);
    if (!dress)
        return;
    if (findTarget(field).kind === "empty")
        field.setAttribute("data-cms-empty", dress.text);
    else
        field.removeAttribute("data-cms-empty");
}
/**
 * Dresses `field` with data-cms-empty while it is an empty wrapper; its value is `text` (`mediaAdd`), which the
 * stylesheet's `::before` shows. The closure gives the attribute back.
 */
export function markEmpty(field, text = "") {
    if (!dressed.has(field))
        dressed.set(field, { before: field.getAttribute("data-cms-empty"), text });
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
 * restoreRender can give it back. `render` null (unresolved) or of kind video writes nothing, except an alt-only change
 * (`previous` has the same id), which needs no render.
 */
export function applyRender(target, render, value, options = {}) {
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
    if (target.kind === "none" || target.kind === "video")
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
/** Fires the bubbling, cancelable `cms:change` for a media field. False when a listener called preventDefault(). */
export function dispatchMediaChange(field, detail) {
    return field.dispatchEvent(new CustomEvent("cms:change", { bubbles: true, cancelable: true, detail }));
}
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
            if (render?.kind === "video") {
                warn?.(field, "kind", `got a render of kind "video": video gets no content render yet; listen for cms:change.`);
                return { status: "skipped" };
            }
            const target = findTarget(field);
            if (target.kind === "none" || target.kind === "video")
                return { status: "skipped" };
            const was = previous === undefined ? undefined : readMediaValue(previous);
            const write = applyRender(target, render, read.status === "media" ? read.media : null, {
                previous: was?.status === "media" ? was.media : null,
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
            for (const write of [...writes].reverse())
                restoreRender(write);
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