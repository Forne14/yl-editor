// Drop and paste on the default media widget's fields and on the page, the page-wide drop guard, and the veil (spec
// docs/specs/artefacts/2026-11-media-widget.html §2.1, §3, §8.7, §8.13 rulings 6 and 7; option B of
// 2026-11-media-background-save.html). DOM only, no zod: it ships to the browser. `mount.ts` decides which fields are
// dressed media fields and what opening one does; this file only reads events and draws the veils.
//
// Invariants
// - When it listens. `DropGuard.set(true)` is called by the mount only while editing with at least one dressed media
//   field of the default widget; `set(false)` (Done, `destroy()`, a rescan that leaves none) removes every listener it
//   added, and clears the drag it was tracking. Idempotent both ways: at most one set of listeners.
// - What it listens to. On the document, capture phase: `dragstart` (marks the drag as started here, and cancels it
//   inside a dressed media field, so image A dragged onto field B never uploads a copy), `dragend` (unmarks it). On the
//   window, capture phase: `dragenter`, `dragleave` and `drop`, which only count and track the field under the pointer
//   (so a host's stopPropagation can't leave the class on). On the window, bubble phase: `dragenter`, `dragover` and
//   `drop`, which act, and only when no one called preventDefault before (a host drop zone, the popover's own drop
//   target, a file input's own handling keep theirs). On the document, bubble phase: `paste`.
// - What it acts on. File drags only (`Files` in the types), never one started in this document: over a dressed media
//   field it accepts the drop (`copy`); anywhere else it refuses it (`dropEffect = "none"`), except over a file input,
//   which keeps its native drop. A drop on a media field opens it through the mount with the first file
//   (`DroppedFile`: several say `mediaManyFiles`, a directory is unreadable); a Files drop with no File does nothing.
//   The mount's open says `notEditable` for a locked field and `listBusy` inside a busy list, as a click would, and a
//   drop on a running task replaces it. A URL-only drag (`text/uri-list`, no Files) over a media field is accepted and
//   swallowed with `mediaUrlDrop`; elsewhere it is left alone. A drag started here over a media field is refused.
// - Paste. On a focused media field (the event's target inside it, not a text entry), a clipboard image
//   (`clipboardImage`, ruling 6: ignored beside RTF or HTML beyond one img) opens it the same way; text is ignored.
// - Drag enter and leave are counted on the window: the field under the pointer is the one the last `dragenter` named,
//   so moving between a field's children never flickers. The count is reset by a drop, a `dragend`, the count reaching
//   0 (the drag left the window) and `set(false)`. `over` is told each change once, which drives the badge.
// - What it writes to host markup: only `cms-field--drop`, through `addHostClass`, on the one editable field a file is
//   over (never a locked one, never one in a busy list), taken off with `removeHostClass` when the drag moves off it,
//   ends, or the guard is removed. `fields.ts` detach also takes it off, whichever part lets go first.
// - Veils (`Veils`). One `.cms-media-veil` per element the mount names in `sync` (every connected copy of a field
//   whose slot's task runs, with its popover closed), appended to the chrome's root, `aria-hidden` and
//   `pointer-events: none`; nothing goes into host markup. Text and progress are set at `sync`; the position is set
//   only through `--cms-veil-*` custom properties (`style.setProperty`), from the box element's rendered box
//   (`getBoundingClientRect`), in viewport coordinates. A box with no client rects or no area hides its veil.
// - Veil bounds: at most one veil per named element; one ResizeObserver, observing exactly the box elements veiled
//   now; one capture-phase `scroll` and one `resize` listener on the window, added with the first veil and removed with
//   the last; at most one pending animation frame, which measures every veil. `destroy()` removes every veil, the
//   observer, the listeners and the frame.
import type { FieldRecord } from "./fields.ts";

/** A file taken from a drop or a paste, with what the popover says about it. */
export interface DroppedFile {
  readonly file: File;
  /** A dropped directory: the popover says `mediaUnreadable` and uploads nothing. */
  readonly unreadable: boolean;
  /** The drop held several files: the first is used, and the popover says `mediaManyFiles`. */
  readonly many: boolean;
}

/** Whether a drag or drop carries files from outside the page. */
export function hasFiles(transfer: DataTransfer | null | undefined): boolean {
  throw new Error("not implemented");
}

/** The first file of a drop; undefined for a Files drop with no File. Call during the drop event. */
export function droppedFile(transfer: DataTransfer | null | undefined): DroppedFile | undefined {
  throw new Error("not implemented");
}

/** The clipboard's image, unless it also holds RTF or HTML beyond one img (an Excel or Word copy): ruling 6. */
export function clipboardImage(data: DataTransfer | null | undefined): File | undefined {
  throw new Error("not implemented");
}

/** A target a paste types into: a paste there is text, whatever else the clipboard holds. */
export function isTextEntry(target: EventTarget | null): boolean {
  throw new Error("not implemented");
}

export interface DropGuardHost {
  /** The dressed media field `node` is in (outside the chrome's surfaces), while editing. */
  fieldAt(node: Element): FieldRecord | undefined;
  /** Whether a file dropped on `record` would upload now: editable, and not inside a busy list. */
  takes(record: FieldRecord): boolean;
  /** A file drag is over `record` now, or over no media field: the badge follows. */
  over(record: FieldRecord | undefined): void;
  /** Opens `record`'s popover with the file. The mount refuses a locked field or a busy list, as a click would. */
  open(record: FieldRecord, dropped: DroppedFile): void;
  /** A URL-only drag was dropped on `record`: say `mediaUrlDrop`. */
  urlDrop(record: FieldRecord): void;
}

export class DropGuard {
  constructor(
    private readonly host: DropGuardHost,
    private readonly view: Window = window,
  ) {}

  get installed(): boolean {
    throw new Error("not implemented");
  }

  /** Installs (true) or removes (false) the guard's listeners. Idempotent. */
  set(on: boolean): void {
    throw new Error("not implemented");
  }
}

/** One veil the mount wants now. */
export interface VeilSpec {
  /** The field element it is for: one veil per element. */
  readonly element: HTMLElement;
  /** The element whose rendered box it covers: the field's image, or the field. */
  readonly box: Element;
  /** `{name} · {status}`. */
  readonly text: string;
  /** 0..100, or null for an indeterminate bar. */
  readonly percent: number | null;
}

export class Veils {
  constructor(
    private readonly container: HTMLElement,
    private readonly view: Window = window,
  ) {}

  /** The veils shown now, by field element. For tests and the mount's checks. */
  get shown(): ReadonlyMap<HTMLElement, HTMLElement> {
    throw new Error("not implemented");
  }

  /** Shows exactly `specs`: adds, updates and removes veils, and measures them in the next frame. */
  sync(specs: readonly VeilSpec[]): void {
    throw new Error("not implemented");
  }

  destroy(): void {
    throw new Error("not implemented");
  }
}
