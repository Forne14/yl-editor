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
//   - `data-cms-empty`, only on a field dressed through markEmpty, and only to match the wrapper after a write.
//   Render URLs go only into `src`/`srcset` of `img` and `source`, never `href` or CSS.
// - Never touches: `sizes`, `class`, `loading`, `decoding`, `style`, any other attribute, any element outside the
//   target, a `<video>`, an "other" target, an art direction `media` attribute. No `textContent` write.
// - Restore: applyRender returns every change in order (attribute before-values, inserted and removed nodes with their
//   place); restoreRender undoes them in reverse, so an attribute the host never had is removed again and a removed
//   node goes back before the same sibling. markEmpty's closure removes `data-cms-empty`, or puts back a value the
//   host had, whichever part lets go first; calling it twice does nothing more.
// - cms:change for media is dispatched before the write, cancelable; a listener that calls preventDefault() gets no
//   write at all.
// - Warnings: one console.warn per field element per kind per warnings instance (one instance per mount), so a rescan
//   doesn't repeat them and a new mount does.
// - Cache: one MediaRender per id, filled from ready answers (remember) and GET media; it holds at most one entry per
//   distinct id seen this session and is emptied by destroy(). Failures and missing ids are not cached.
// - Batching: lookups made in one microtask are one `client.media` call per document key (the client splits it at 100
//   ids or about 6 kB of query); an id already in flight for a key is not asked again. destroy() aborts what is in
//   flight and rejects what is queued.
// - Tickets: each render call takes a new ticket for its record; a render whose ticket is no longer the record's
//   newest, or that finishes after destroy(), fires nothing and writes nothing.
import type { ContentClient } from "../http/client.ts";
import type { WireMedia, WireMediaRender } from "../http/wire-types.ts";
import type { CanonicalMedia } from "./media-value.ts";

export type MediaTarget =
  | { kind: "img"; field: HTMLElement; img: HTMLImageElement }
  | { kind: "picture"; field: HTMLElement; picture: HTMLPictureElement; img: HTMLImageElement }
  | { kind: "empty"; field: HTMLElement }
  | { kind: "video"; field: HTMLElement; video: HTMLVideoElement }
  | { kind: "none"; field: HTMLElement; reason: "other" | "many" | "nested" | "picture-without-img" };

export function findTarget(_field: HTMLElement): MediaTarget {
  throw new Error("not implemented");
}

export type MediaWarningKind = "other" | "nested" | "picture" | "lazy" | "video" | "inline" | "art" | "item" | "kind";
export type MediaWarnings = (field: Element, kind: MediaWarningKind, message: string) => void;

export function createMediaWarnings(): MediaWarnings {
  throw new Error("not implemented");
}

export function checkMediaField(_field: HTMLElement, _warn: MediaWarnings): MediaTarget {
  throw new Error("not implemented");
}

export function anchorElement(_field: HTMLElement): Element {
  throw new Error("not implemented");
}

export function previewSource(_target: MediaTarget): string | null {
  throw new Error("not implemented");
}

export type MarkupChange =
  | { type: "attribute"; element: Element; name: string; before: string | null }
  | { type: "insert"; node: Node }
  | { type: "remove"; node: Node; parent: Node; next: Node | null };

export interface MediaWrite {
  readonly field: HTMLElement;
  readonly changes: readonly MarkupChange[];
}

export function applyRender(
  _target: MediaTarget,
  _render: WireMediaRender | null | undefined,
  _value: CanonicalMedia | null,
  _options?: { previous?: CanonicalMedia | null },
): MediaWrite {
  throw new Error("not implemented");
}

export function restoreRender(_write: MediaWrite): void {
  throw new Error("not implemented");
}

export function markEmpty(_field: HTMLElement): () => void {
  throw new Error("not implemented");
}

export interface MediaChangeDetail {
  key: string;
  path: string;
  value: unknown;
  /** The render shown; null when it couldn't be resolved, undefined when there is no value. */
  render: WireMediaRender | null | undefined;
}

export function dispatchMediaChange(_field: HTMLElement, _detail: MediaChangeDetail): boolean {
  throw new Error("not implemented");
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
  cached(id: string): WireMediaRender | undefined;
  remember(media: WireMedia): void;
  resolve(key: string, ids: readonly string[]): Promise<Map<string, WireMediaRender>>;
  render(request: MediaRenderRequest): Promise<MediaRenderResult>;
  destroy(): void;
}

export interface MediaRendererOptions {
  client: Pick<ContentClient, "media">;
  warn?: MediaWarnings;
}

export function createMediaRenderer(_options: MediaRendererOptions): MediaRenderer {
  throw new Error("not implemented");
}
