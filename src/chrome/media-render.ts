// The content render of a media field: which element it targets, what it writes there, how it is given back, the
// console warnings about host markup, and the session cache of renders behind it. DOM only, no zod, no lifecycle: the
// mount wires these in (spec docs/specs/artefacts/2026-11-media-widget.html §6.1-6.3, §8.5, §8.6, §8.13).
//
// Invariants
// - Target: worked out again from the markup on every findTarget call, never cached and never from layout. `.cms-root`
//   descendants (list toolbar, band) and anything inside a nested `[data-edit-field]` are not candidates. A wrapper is
//   empty when it has no element children outside `.cms-root`.
// - May write (applyRender), and only on the target the markup names:
//   - on an `<img>`: `src`, `srcset` (removed when the render has none), `alt`, and `height` (from the render's aspect
//     ratio and the host's own `width`) only when the host's element already had both `width` and `height`;
//   - in a `<picture>`: the same on its `<img>`; each existing `<source>` gets `type` and `srcset` in place and loses
//     its own `width` and `height`; only the surplus is added (copying the first old source's `sizes`) or removed;
//   - in an empty wrapper: one inserted `<img>`, or `<picture>` when the render has sources, before the first
//     non-chrome child; siblings and host text stay;
//   - for no value: a wrapper loses the element it targets; an `<img>` or `<picture>` field is never emptied;
//   - an alt-only change (same id) writes only `alt`;
//   - `data-cms-empty` (its value the text markEmpty was given, `mediaAdd`), only on a field dressed through markEmpty,
//     and only to match the wrapper after a write.
//   Render URLs go only into `src`/`srcset` of `img` and `source`, never `href` or CSS.
// - Never touches: `sizes`, `class`, `loading`, `decoding`, `style`, any other attribute, any element outside the
//   target, a `<video>`, an "other" target, an art direction `media` attribute. No `textContent` write.
// - Restore: applyRender returns every change in order (attribute before-values, inserted and removed nodes with their
//   place); restoreRender undoes them in reverse, so an attribute the host never had is removed again and a removed
//   node goes back before the same sibling. markEmpty's closure removes `data-cms-empty`, or puts back a value the
//   host had; calling it twice does nothing more.
// - cms:change for media is dispatched before the write, cancelable; a listener that calls preventDefault() gets no
//   write at all.
// - Warnings: one console.warn per field element per kind per warnings instance (one instance per mount), so a rescan
//   doesn't repeat them and a new mount does.
// - Cache: one MediaRender per document key and id, filled from ready answers (remember) and GET media, so a render is
//   only ever handed to the document whose access let it be read (GET media is gated per key). It holds at most one
//   entry per distinct key and id seen this session and is emptied by destroy(). Failures and missing ids are not
//   cached.
// - Batching: lookups made in one microtask are one `client.media` call per document key (the client splits it at 100
//   ids or about 6 kB of query); an id already in flight for a key is not asked again. destroy() aborts what is in
//   flight and rejects what is queued.
// - Tickets: every call that shows a value (render, announce, restore) takes a new ticket for its record; a render
//   whose ticket is no longer the record's newest, or that finishes after destroy(), fires nothing and writes nothing.
//   announce and restore run synchronously, so only a render can be overtaken.
import type { ContentClient } from "../http/client.ts";
import type { WireMedia, WireMediaRender } from "../http/wire-types.ts";
import { readMediaValue, type CanonicalMedia } from "./media-value.ts";

export type MediaTarget =
  | { kind: "img"; field: HTMLElement; img: HTMLImageElement }
  | { kind: "picture"; field: HTMLElement; picture: HTMLPictureElement; img: HTMLImageElement }
  | { kind: "empty"; field: HTMLElement }
  | { kind: "video"; field: HTMLElement; video: HTMLVideoElement }
  | { kind: "none"; field: HTMLElement; reason: "other" | "many" | "nested" | "picture-without-img" };

const CANDIDATES = "img, picture, video, svg, canvas, object, embed, iframe";
const OTHER_TAGS = new Set(["svg", "canvas", "object", "embed", "iframe"]);

const isChrome = (node: Element) => node.classList.contains("cms-root");

/** Whether `node` sits in the chrome's own nodes or in another field, between itself and `field`. */
function outsideField(node: Element, field: HTMLElement): boolean {
  for (let at: Element | null = node; at && at !== field; at = at.parentElement)
    if (isChrome(at) || at.hasAttribute("data-edit-field")) return true;
  return false;
}

const ownImg = (picture: Element) =>
  [...picture.children].find((child): child is HTMLImageElement => child.localName === "img");

/** The target `element` (the field itself or its one candidate) makes. */
function targetOf(field: HTMLElement, element: Element): MediaTarget {
  const tag = element.localName;
  if (tag === "img") return { kind: "img", field, img: element as HTMLImageElement };
  if (tag === "picture") {
    const img = ownImg(element);
    return img
      ? { kind: "picture", field, picture: element as HTMLPictureElement, img }
      : { kind: "none", field, reason: "picture-without-img" };
  }
  if (tag === "video") return { kind: "video", field, video: element as HTMLVideoElement };
  return { kind: "none", field, reason: "other" };
}

/**
 * What the content render of `field` targets, from its markup now: the field itself when it is an `<img>`, `<picture>`
 * or `<video>`; else its one candidate (an `<img>` inside a `<picture>` counts as the picture); an empty wrapper; or
 * none (other content, several candidates, a nested media field, a `<picture>` without an `<img>`).
 */
export function findTarget(field: HTMLElement): MediaTarget {
  const tag = field.localName;
  if (tag === "img" || tag === "picture" || tag === "video" || OTHER_TAGS.has(tag)) return targetOf(field, field);
  const nested = [...field.querySelectorAll('[data-edit-field][data-edit-type="media"]')].some(
    (inner) => !outsideField(inner.parentElement ?? field, field),
  );
  if (nested) return { kind: "none", field, reason: "nested" };
  const candidates = [...field.querySelectorAll(CANDIDATES)].filter(
    (node) => !outsideField(node, field) && !(node.localName === "img" && node.parentElement?.localName === "picture"),
  );
  const [only] = candidates;
  if (candidates.length > 1) return { kind: "none", field, reason: "many" };
  if (only) return targetOf(field, only);
  return [...field.children].some((child) => !isChrome(child))
    ? { kind: "none", field, reason: "other" }
    : { kind: "empty", field };
}

export type MediaWarningKind = "other" | "nested" | "picture" | "lazy" | "video" | "inline" | "art" | "item" | "kind";
export type MediaWarnings = (field: Element, kind: MediaWarningKind, message: string) => void;

/** `<div data-edit-field="page:hero" data-edit-type="media">`: enough for a developer to find the element. */
function describe(node: Element): string {
  const attributes = [...node.attributes]
    .filter((attribute) => attribute.name === "id" || attribute.name.startsWith("data-edit-"))
    .map((attribute) => (attribute.value === "" ? attribute.name : `${attribute.name}="${attribute.value}"`));
  return `<${[node.localName, ...attributes].join(" ")}>`;
}

/** Warns once per field element per kind. Make one per mount, so a rescan doesn't repeat a warning but a new mount does. */
export function createMediaWarnings(): MediaWarnings {
  const told = new WeakMap<Element, Set<MediaWarningKind>>();
  return (field, kind, message) => {
    const kinds = told.get(field) ?? new Set<MediaWarningKind>();
    if (kinds.has(kind)) return;
    kinds.add(kind);
    told.set(field, kinds);
    console.warn(`[yl-editor] ${describe(field)} ${message} See docs/chrome.md → Media fields.`);
  };
}

/** The image element a target shows, if it has one. */
function targetImage(target: MediaTarget): HTMLImageElement | undefined {
  return target.kind === "img" || target.kind === "picture" ? target.img : undefined;
}

/** findTarget plus the warnings about the field's markup. Call at scan, attach, swap and refresh. */
export function checkMediaField(field: HTMLElement, warn: MediaWarnings): MediaTarget {
  const target = findTarget(field);
  const noRender = "gets no content render; listen for cms:change and render it yourself.";
  if (target.kind === "none") {
    if (target.reason === "other")
      warn(field, "other", `is not an image, picture, video or a wrapper of at most one, so it ${noRender}`);
    else if (target.reason === "many") warn(field, "other", `holds more than one image, so it ${noRender}`);
    else if (target.reason === "nested")
      warn(field, "nested", `holds another media field inside it, so it ${noRender} The inner field renders.`);
    else warn(field, "picture", "is a <picture> without an <img>, so it gets no content render. Give it an <img>.");
  }
  if (target.kind === "video")
    warn(field, "video", `targets a <video>: video fields get no content render yet, so it ${noRender}`);
  const img = targetImage(target);
  if (img) {
    const sources = target.kind === "picture" ? [...target.picture.querySelectorAll("source")] : [];
    if (
      img.hasAttribute("data-src") ||
      img.hasAttribute("data-srcset") ||
      sources.some((s) => s.hasAttribute("data-srcset"))
    )
      warn(
        field,
        "lazy",
        "has data-src or data-srcset (a lazy loader): the content render sets src and srcset, which the loader may overwrite. Render it from cms:change instead.",
      );
    if (sources.some((source) => source.hasAttribute("media")))
      warn(
        field,
        "art",
        "has <source media> (art direction): while editing, the new image shows one crop at every width. Render it from cms:change to keep it.",
      );
    const element = target.kind === "picture" ? target.picture : img;
    if (element.hasAttribute("data-edit-item"))
      warn(
        field,
        "item",
        `is an <${element.localName}> that is a data-edit-item, which can't hold the list's item chrome. Wrap it in an element.`,
      );
  }
  if (!["img", "picture", "video"].includes(field.localName)) {
    const display = getComputedStyle(field).display;
    if (display === "inline" || display === "contents")
      warn(
        field,
        "inline",
        `is display: ${display}, so the badge and popover anchor on its image instead. Make it block-level or inline-block.`,
      );
  }
  return target;
}

/** What the badge and popover anchor on: the field, or its target's element when the field has no client rects. */
export function anchorElement(field: HTMLElement): Element {
  if (field.getClientRects().length > 0) return field;
  const target = findTarget(field);
  return targetImage(target) ?? (target.kind === "video" ? target.video : field);
}

/** The current value's preview, with no request: the image's currentSrc, else its src attribute, else none (the tile). */
export function previewSource(target: MediaTarget): string | null {
  const img = targetImage(target);
  if (!img) return null;
  const current = typeof img.currentSrc === "string" ? img.currentSrc : "";
  return current !== "" ? current : img.getAttribute("src") || null;
}

export type MarkupChange =
  | { type: "attribute"; element: Element; name: string; before: string | null }
  | { type: "insert"; node: Node }
  | { type: "remove"; node: Node; parent: Node; next: Node | null };

export interface MediaWrite {
  readonly field: HTMLElement;
  readonly changes: readonly MarkupChange[];
}

/** Whether `field` shows nothing: an empty wrapper ("image"), or a video with no src and no `<source src>`. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a stub until the video render lands
export function emptyKind(_field: HTMLElement): "image" | "video" | undefined {
  throw new Error("not implemented");
}

/** Fields dressed with data-cms-empty: the value the host had on that attribute (null: none), and the text it shows. */
const dressed = new WeakMap<HTMLElement, { before: string | null; text: string }>();

/** Matches data-cms-empty to the wrapper, on a dressed field only. Call after a cancelled cms:change too. */
export function refreshEmpty(field: HTMLElement): void {
  const dress = dressed.get(field);
  if (!dress) return;
  if (findTarget(field).kind === "empty") field.setAttribute("data-cms-empty", dress.text);
  else field.removeAttribute("data-cms-empty");
}

/**
 * Dresses `field` with data-cms-empty while it is an empty wrapper; its value is `text` (`mediaAdd`), which the
 * stylesheet's `::before` shows. The closure gives the attribute back.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a stub until the video render lands
export function markEmpty(field: HTMLElement, text = "", _videoText = ""): () => void {
  if (!dressed.has(field)) dressed.set(field, { before: field.getAttribute("data-cms-empty"), text });
  refreshEmpty(field);
  let done = false;
  return () => {
    if (done || !dressed.has(field)) return;
    done = true;
    const before = dressed.get(field)?.before ?? null;
    dressed.delete(field);
    if (before === null) field.removeAttribute("data-cms-empty");
    else field.setAttribute("data-cms-empty", before);
  };
}

const altOf = (value: CanonicalMedia) => (value.decorative ? "" : (value.alt ?? ""));

/**
 * Writes `value` with `render` into `target`, within the rules at the top of this file, and returns every change so
 * restoreRender can give it back. `render` null (unresolved) or of kind video writes nothing, except an alt-only change
 * (`previous` has the same id), which needs no render.
 */
export function applyRender(
  target: MediaTarget,
  render: WireMediaRender | null | undefined,
  value: CanonicalMedia | null,
  options: { previous?: CanonicalMedia | null } = {},
): MediaWrite {
  const { field } = target;
  const changes: MarkupChange[] = [];
  const write: MediaWrite = { field, changes };
  const set = (element: Element, name: string, next: string | null) => {
    const before = element.getAttribute(name);
    if (before === next) return;
    changes.push({ type: "attribute", element, name, before });
    if (next === null) element.removeAttribute(name);
    else element.setAttribute(name, next);
  };
  const remove = (node: Element) => {
    const parent = node.parentNode;
    if (!parent) return;
    changes.push({ type: "remove", node, parent, next: node.nextSibling });
    node.remove();
  };
  const finish = () => {
    refreshEmpty(field);
    return write;
  };

  if (target.kind === "none" || target.kind === "video") return write;
  const element = target.kind === "picture" ? target.picture : target.kind === "img" ? target.img : undefined;
  if (value === null) {
    // A wrapper is emptied of what it shows; an <img> or <picture> field can't be.
    if (element && element !== field) remove(element);
    return finish();
  }
  const img = targetImage(target);
  if (img && options.previous && options.previous.id === value.id) {
    set(img, "alt", altOf(value));
    return finish();
  }
  if (!render || render.kind !== "image") return write;
  const sources = (render.sources ?? []).filter((source) => source.type.trim() !== "" && source.srcset.trim() !== "");

  const writeImg = (node: HTMLImageElement) => {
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
    if (render.srcset !== undefined) image.setAttribute("srcset", render.srcset);
    image.setAttribute("alt", altOf(value));
    let node: Element = image;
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
      if (sizes !== null) entry.setAttribute("sizes", sizes);
      target.picture.insertBefore(entry, target.img);
      changes.push({ type: "insert", node: entry });
    });
    for (const old of existing.slice(sources.length)) remove(old);
  }
  writeImg(target.img);
  return finish();
}

/** Gives back what `write` changed, in reverse order. */
export function restoreRender(write: MediaWrite): void {
  for (const change of [...write.changes].reverse()) {
    if (change.type === "attribute") {
      if (change.before === null) change.element.removeAttribute(change.name);
      else change.element.setAttribute(change.name, change.before);
    } else if (change.type === "insert") change.node.parentNode?.removeChild(change.node);
    else change.parent.insertBefore(change.node, change.next?.parentNode === change.parent ? change.next : null);
  }
  refreshEmpty(write.field);
}

export interface MediaChangeDetail {
  key: string;
  path: string;
  value: unknown;
  /** The render shown; null when it couldn't be resolved, undefined when there is no value. */
  render: WireMediaRender | null | undefined;
}

/** Fires the bubbling, cancelable `cms:change` for a media field. False when a listener called preventDefault(). */
export function dispatchMediaChange(field: HTMLElement, detail: MediaChangeDetail): boolean {
  return field.dispatchEvent(new CustomEvent("cms:change", { bubbles: true, cancelable: true, detail }));
}

export interface MediaRenderRequest {
  /** What the ticket belongs to: the field record (one per element per scan). */
  record: object;
  field: HTMLElement;
  key: string;
  path: string;
  value: unknown;
  /** The value the field showed before, for the alt-only rule. */
  previous?: unknown;
}

export type MediaRenderResult =
  | { status: "written"; write: MediaWrite }
  | { status: "prevented" }
  | { status: "unresolved" }
  | { status: "skipped" }
  | { status: "stale" };

export interface MediaRenderer {
  /** The render of `id` this session has for document `key`, if any. */
  cached(key: string, id: string): WireMediaRender | undefined;
  /** Caches a ready answer's render for the document the upload was for. */
  remember(key: string, media: WireMedia): void;
  /** The renders of `ids` the store knows, batched per microtask; rejects when the request fails (a 403, say). */
  resolve(key: string, ids: readonly string[]): Promise<Map<string, WireMediaRender>>;
  /** Fires cms:change for `value`, then writes it unless prevented, stale, unresolved or unsupported. */
  render(request: MediaRenderRequest): Promise<MediaRenderResult>;
  /** Takes a ticket and fires cms:change with `render: undefined`, writing nothing: a repaint with nothing to show. */
  announce(request: MediaRenderRequest): void;
  /**
   * Takes a ticket, fires cms:change with the cached render (null when none is cached; undefined for no value), then
   * gives `writes` back in reverse unless a listener prevented it. No lookup. True when it gave them back.
   */
  restore(request: MediaRenderRequest, writes: readonly MediaWrite[]): boolean;
  /** Aborts what is in flight; no render, cms:change or cache write after it. */
  destroy(): void;
}

export interface MediaRendererOptions {
  client: Pick<ContentClient, "media">;
  warn?: MediaWarnings;
}

interface Waiter {
  resolve(render: WireMediaRender | null): void;
  reject(error: unknown): void;
}

const abortError = () => new DOMException("The editor was destroyed", "AbortError");

export function createMediaRenderer({ client, warn }: MediaRendererOptions): MediaRenderer {
  const cache = new Map<string, WireMediaRender>();
  /** One promise per `key` + id while its request is queued or in flight. */
  const inflight = new Map<string, Promise<WireMediaRender | null>>();
  let queue = new Map<string, Map<string, Waiter>>();
  let scheduled = false;
  let destroyed = false;
  const controller = new AbortController();
  const tickets = new WeakMap<object, number>();
  const cacheKey = (key: string, id: string) => `${key}\n${id}`;
  /** A new ticket for `record`, and the check that it is still the newest. */
  const take = (record: object) => {
    const ticket = (tickets.get(record) ?? 0) + 1;
    tickets.set(record, ticket);
    return () => !destroyed && tickets.get(record) === ticket;
  };

  const flush = () => {
    scheduled = false;
    const batch = queue;
    queue = new Map();
    for (const [key, waiting] of batch)
      client.media(key, [...waiting.keys()], { signal: controller.signal }).then(
        (renders) => {
          for (const [id, waiter] of waiting) {
            const render = renders.get(id) ?? null;
            if (render && !destroyed) cache.set(cacheKey(key, id), render);
            waiter.resolve(render);
          }
        },
        (error: unknown) => {
          for (const waiter of waiting.values()) waiter.reject(error);
        },
      );
  };

  const lookup = (key: string, id: string): Promise<WireMediaRender | null> => {
    const slot = cacheKey(key, id);
    const hit = cache.get(slot);
    if (hit) return Promise.resolve(hit);
    if (destroyed) return Promise.reject(abortError());
    const running = inflight.get(slot);
    if (running) return running;
    const promise = new Promise<WireMediaRender | null>((resolve, reject) => {
      const waiting = queue.get(key) ?? new Map<string, Waiter>();
      waiting.set(id, { resolve, reject });
      queue.set(key, waiting);
    });
    inflight.set(slot, promise);
    const release = () => {
      if (inflight.get(slot) === promise) inflight.delete(slot);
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
      if (!destroyed) cache.set(cacheKey(key, media.id), media.render);
    },
    resolve: async (key, ids) => {
      const renders = new Map<string, WireMediaRender>();
      const found = await Promise.all([...new Set(ids)].map(async (id) => [id, await lookup(key, id)] as const));
      for (const [id, render] of found) if (render) renders.set(id, render);
      return renders;
    },
    render: async ({ record, field, key, path, value, previous }) => {
      if (destroyed) return { status: "stale" };
      const current = take(record);
      const read = readMediaValue(value);
      let render: WireMediaRender | null | undefined;
      if (read.status === "empty") render = undefined;
      else if (read.status === "unreadable") render = null;
      else {
        render = await lookup(key, read.media.id).catch(() => null);
        if (!current()) return { status: "stale" };
      }
      const proceed = dispatchMediaChange(field, { key, path, value, render });
      // A listener may have started a newer render, or destroyed the editor.
      if (!current()) return { status: "stale" };
      if (!proceed) {
        refreshEmpty(field);
        return { status: "prevented" };
      }
      if (read.status === "unreadable" || render === null) return { status: "unresolved" };
      if (render?.kind === "video") {
        warn?.(field, "kind", `got a render of kind "video": video gets no content render yet; listen for cms:change.`);
        return { status: "skipped" };
      }
      const target = findTarget(field);
      if (target.kind === "none" || target.kind === "video") return { status: "skipped" };
      const was = previous === undefined ? undefined : readMediaValue(previous);
      const write = applyRender(target, render, read.status === "media" ? read.media : null, {
        previous: was?.status === "media" ? was.media : null,
      });
      return { status: "written", write };
    },
    announce: ({ record, field, key, path, value }) => {
      if (destroyed) return;
      take(record);
      dispatchMediaChange(field, { key, path, value, render: undefined });
    },
    restore: ({ record, field, key, path, value }, writes) => {
      if (destroyed) return false;
      const current = take(record);
      const read = readMediaValue(value);
      const render =
        read.status === "empty"
          ? undefined
          : read.status === "media"
            ? (cache.get(cacheKey(key, read.media.id)) ?? null)
            : null;
      const proceed = dispatchMediaChange(field, { key, path, value, render });
      if (!current()) return false;
      if (!proceed) {
        refreshEmpty(field);
        return false;
      }
      for (const write of [...writes].reverse()) restoreRender(write);
      refreshEmpty(field);
      return true;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      controller.abort(abortError());
      cache.clear();
      for (const waiting of queue.values()) for (const waiter of waiting.values()) waiter.reject(abortError());
      queue = new Map();
      inflight.clear();
    },
  };
}
