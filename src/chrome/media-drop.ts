// Drop and paste on the default media widget's fields and on the page, the page-wide drop guard, and the veil (spec
// docs/specs/artefacts/2026-11-media-widget.html §2.1, §3, §8.7, §8.13 rulings 6 and 7; option B of
// 2026-11-media-background-save.html). DOM only, no zod: it ships to the browser. `mount.ts` decides which fields are
// dressed media fields and what opening one does; this file only reads events and draws the veils.
//
// Invariants
// - When it listens. `DropGuard.set(true)` is called by the mount only while editing with at least one dressed media
//   field of the default widget; `set(false)` (Done, `destroy()`, a rescan that leaves none) removes every listener it
//   added, and clears the drag it was tracking. Idempotent both ways: at most one set of listeners.
// - What it listens to. On the document, capture phase: `dragstart` (cancels it inside a dressed media field, so image
//   A dragged onto field B never uploads a copy; else marks the drag as started here), `dragend` (unmarks it). On the
//   document, bubble phase: `dragstart` (a host that cancelled it unmarks it: there will be no dragend). On the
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
// - Paste. On a focused media field (the event's target inside it, or the focused element: Firefox fires it on the
//   body), never when the target or the focused element is a text entry, a clipboard image (`clipboardImage`, ruling
//   6: ignored beside RTF or HTML beyond one img) opens it the same way; text is ignored. A video field (`isVideoField`)
//   takes no paste (M26).
// - Started here (`fromHere`, a claim): set only by a dragstart nobody cancelled, which also writes the STARTED_HERE
//   type into its own drag store when that already has data (never into an empty one, which Firefox would then
//   drag; an empty store can't carry Files, so the backstop never needs it there); data a host adds in its own
//   dragstart gets it in the bubble phase, after the host. Known limit: a host whose dragstart calls stopPropagation
//   (and had no data at capture time) never reaches that bubble listener, so its drag carries no marker; a WebKit
//   page-image drag of that host would then count as a file drop once its started-here flag goes stale. Released by its `dragend`, any drop (capture phase), a host cancelling the dragstart,
//   `set(false)`, and the backstop: a file drag entering whose types lack STARTED_HERE came from outside the window.
//   Bound: it outlives its drag only until the next drop or outside file drag, whichever comes first.
// - Takes. The field's class and badge follow `takes()` as it is now: checked at every dragenter and again at every
//   dragover over the same field, so a field that locks or whose list goes busy mid-drag loses the class.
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
//   now plus the document root (its box moves with layout above a field that is no scroll, resize or change of the
//   field's own box), the root added with the first veil and removed with the last, as are one capture-phase `scroll`
//   and one `resize` listener on the window; at most one pending animation frame, which measures every veil and which
//   `remeasure()` (the mount calls it on every `cms:change`, so after every content render) asks for only while veils
//   exist. `destroy()` removes every veil, the
//   observer, the listeners and the frame.
import { addHostClass, element, removeHostClass } from "./dom.ts";
import type { FieldRecord } from "./fields.ts";
import { isVideoField } from "./media-value.ts";

/** A file taken from a drop or a paste, with what the popover says about it. */
export interface DroppedFile {
  readonly file: File;
  /** A dropped directory: the popover says `mediaUnreadable` and uploads nothing. */
  readonly unreadable: boolean;
  /** The drop held several files: the first is used, and the popover says `mediaManyFiles`. */
  readonly many: boolean;
}

const typesOf = (transfer: DataTransfer | null | undefined): string[] => [...(transfer?.types ?? [])];

/** Whether a drag or drop carries files from outside the page. */
export function hasFiles(transfer: DataTransfer | null | undefined): boolean {
  return typesOf(transfer).includes("Files");
}

/** A drag that carries a link and no file: an image dragged from another page, a link from the address bar. */
const isUrlOnly = (transfer: DataTransfer | null | undefined): boolean =>
  !hasFiles(transfer) && typesOf(transfer).includes("text/uri-list");

/** The first file of a drop; undefined for a Files drop with no File. Call during the drop event. */
export function droppedFile(transfer: DataTransfer | null | undefined): DroppedFile | undefined {
  const files = [...(transfer?.files ?? [])];
  const file = files[0];
  if (!file) return undefined;
  // Entries are readable only during the drop event. A folder has a File of its own, which can't be read.
  const entry = transfer?.items?.[0]?.webkitGetAsEntry?.();
  return { file, unreadable: entry?.isDirectory === true, many: files.length > 1 };
}

/** HTML on the clipboard that is nothing but one image (a browser's "Copy image"). */
function isOneImage(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const nodes = [...doc.body.querySelectorAll("*")].filter(
    (node) => !["meta", "style", "link"].includes(node.localName),
  );
  return nodes.length === 1 && nodes[0]?.localName === "img" && (doc.body.textContent ?? "").trim() === "";
}

/** The clipboard's image, unless it also holds RTF or HTML beyond one img (an Excel or Word copy): ruling 6. */
export function clipboardImage(data: DataTransfer | null | undefined): File | undefined {
  if (!data) return undefined;
  const types = typesOf(data);
  if (types.includes("text/rtf")) return undefined;
  if (types.includes("text/html") && !isOneImage(data.getData("text/html"))) return undefined;
  return [...data.files].find((file) => file.type.startsWith("image/"));
}

/** A target a paste types into: a paste there is text, whatever else the clipboard holds. */
export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "file") ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** The element an event is on: a text node's parent. */
function elementOf(target: EventTarget | null): Element | undefined {
  if (target instanceof Element) return target;
  return target instanceof Node ? (target.parentElement ?? undefined) : undefined;
}

/**
 * The type a drag started in this page carries (set at its dragstart): a file drag without it came from outside, so a
 * started-here flag still up then is stale.
 */
const STARTED_HERE = "application/x-yl-editor-drag";

const isFileInput = (node: Element | undefined): boolean => node instanceof HTMLInputElement && node.type === "file";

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

type Listener = [target: EventTarget, type: string, listener: (event: Event) => void, capture: boolean];

export class DropGuard {
  private listeners: Listener[] | undefined;
  /**
   * A drag started in this document (a `dragstart` nobody cancelled), until its `dragend`, a drop, a host cancelling it
   * in the bubble phase, or the next file drag entering without the STARTED_HERE type.
   */
  private fromHere = false;
  /** Whether the drop being dispatched now started here: the capture-phase drop clears `fromHere` before bubbling. */
  private dropFromHere = false;
  /** Drag enters minus leaves on the window: 0 means the drag isn't over the page. */
  private depth = 0;
  /** The media field the last `dragenter` of a file drag named, and the one carrying `cms-field--drop`. */
  private current: FieldRecord | undefined;
  /** Whether `current` took a drop when last checked: dragover checks again. */
  private currentTakes = false;
  private marked: HTMLElement | undefined;

  constructor(
    private readonly host: DropGuardHost,
    private readonly view: Window = window,
  ) {}

  get installed(): boolean {
    return this.listeners !== undefined;
  }

  /** Installs (true) or removes (false) the guard's listeners. Idempotent. */
  set(on: boolean): void {
    if (on === this.installed) return;
    if (!on) {
      for (const [target, type, listener, capture] of this.listeners ?? [])
        target.removeEventListener(type, listener, capture);
      this.listeners = undefined;
      this.reset();
      this.fromHere = false;
      return;
    }
    const doc = this.view.document;
    this.listeners = [
      [doc, "dragstart", (event) => this.onDragStart(event as DragEvent), true],
      [doc, "dragstart", (event) => this.onDragStartBubble(event as DragEvent), false],
      [doc, "dragend", () => this.onDragEnd(), true],
      [this.view, "dragenter", (event) => this.track(event), true],
      [this.view, "dragleave", () => this.leave(), true],
      [this.view, "drop", () => this.onDropCapture(), true],
      [this.view, "dragenter", (event) => this.accept(event as DragEvent), false],
      [this.view, "dragover", (event) => this.accept(event as DragEvent), false],
      [this.view, "drop", (event) => this.onDrop(event as DragEvent), false],
      [doc, "paste", (event) => this.onPaste(event as ClipboardEvent), false],
    ];
    for (const [target, type, listener, capture] of this.listeners) target.addEventListener(type, listener, capture);
  }

  private fieldOf(target: EventTarget | null): FieldRecord | undefined {
    const node = elementOf(target);
    return node ? this.host.fieldAt(node) : undefined;
  }

  private onDragStart(event: DragEvent): void {
    // Image A dragged onto field B would upload a copy of A: a drag out of a dressed media field never starts. A
    // cancelled dragstart gets no dragend, so it is never marked.
    if (this.fieldOf(event.target)) {
      event.preventDefault();
      return;
    }
    this.fromHere = true;
    // Only into a store that already has data (an image, a link, a selection): Firefox starts no drag from an empty
    // one, and writing would start one the host never had. An empty store's drag can't carry Files, so the backstop
    // never needs the type for it. (Remembering the drag by identity instead doesn't work: Firefox hands each event
    // its own DataTransfer.)
    if (typesOf(event.dataTransfer).length === 0) return;
    try {
      event.dataTransfer?.setData(STARTED_HERE, "");
    } catch {
      // A drag store that can't be written: the flag alone tells, until its dragend or a drop.
    }
  }

  /**
   * A host that cancelled the drag in its own dragstart: there will be no dragend. One that went on and put data in a
   * store that had none at capture time gets the marker now, after its data.
   */
  private onDragStartBubble(event: DragEvent): void {
    if (event.defaultPrevented) {
      this.fromHere = false;
      return;
    }
    if (!this.fromHere) return;
    const types = typesOf(event.dataTransfer);
    if (types.length === 0 || types.includes(STARTED_HERE)) return;
    try {
      event.dataTransfer?.setData(STARTED_HERE, "");
    } catch {
      // A drag store that can't be written: the flag alone tells, until its dragend or a drop.
    }
  }

  private onDragEnd(): void {
    this.fromHere = false;
    this.reset();
  }

  /** Counts the enter, and follows the field under the pointer: the one this enter names. */
  private track(event: Event): void {
    this.depth += 1;
    const transfer = (event as DragEvent).dataTransfer;
    // Backstop: files from outside the window, while a drag started here is still marked (its dragend never came).
    if (this.fromHere && hasFiles(transfer) && !typesOf(transfer).includes(STARTED_HERE)) this.fromHere = false;
    this.show(!this.fromHere && hasFiles(transfer) ? this.fieldOf(event.target) : undefined);
  }

  private leave(): void {
    this.depth = Math.max(0, this.depth - 1);
    if (this.depth === 0) this.show(undefined);
  }

  /** Marks the field a file is over: the class on an editable one, the badge on any. */
  private show(record: FieldRecord | undefined): void {
    const takes = record !== undefined && this.host.takes(record);
    if (record === this.current && takes === this.currentTakes) return;
    this.current = record;
    this.currentTakes = takes;
    const mark = record && takes ? record.element : undefined;
    if (mark !== this.marked) {
      if (this.marked) removeHostClass(this.marked, "cms-field--drop");
      if (mark) addHostClass(mark, "cms-field--drop");
      this.marked = mark;
    }
    this.host.over(record);
  }

  private reset(): void {
    this.depth = 0;
    this.show(undefined);
  }

  private onDropCapture(): void {
    // A drop ends every drag, including one started here whose dragend never comes (its source left the page).
    this.dropFromHere = this.fromHere;
    this.fromHere = false;
    this.reset();
  }

  /** dragenter and dragover, once nobody else took them: accept over a media field, refuse elsewhere. */
  private accept(event: DragEvent): void {
    if (event.defaultPrevented) return;
    const transfer = event.dataTransfer;
    const record = this.fieldOf(event.target);
    if (this.fromHere) {
      // A page image dragged onto a field: never a file drop, and never a navigation (Firefox).
      if (!record) return;
      event.preventDefault();
      if (transfer) transfer.dropEffect = "none";
      return;
    }
    if (hasFiles(transfer)) {
      if (!record && isFileInput(elementOf(event.target))) return;
      event.preventDefault();
      if (transfer) transfer.dropEffect = record ? "copy" : "none";
      // The field may have stopped taking a drop (its list went busy, or it was locked): the class and badge follow.
      if (record && record === this.current) this.show(record);
      return;
    }
    if (record && isUrlOnly(transfer)) {
      event.preventDefault();
      if (transfer) transfer.dropEffect = "copy";
    }
  }

  private onDrop(event: DragEvent): void {
    const fromHere = this.dropFromHere;
    this.dropFromHere = false;
    if (event.defaultPrevented) return;
    const transfer = event.dataTransfer;
    const record = this.fieldOf(event.target);
    if (fromHere) {
      if (record) event.preventDefault();
      return;
    }
    if (hasFiles(transfer)) {
      if (!record && isFileInput(elementOf(event.target))) return;
      // A missed drop never navigates away to the file.
      event.preventDefault();
      if (!record) return;
      const dropped = droppedFile(transfer);
      if (dropped) this.host.open(record, dropped);
      return;
    }
    if (record && isUrlOnly(transfer)) {
      event.preventDefault();
      this.host.urlDrop(record);
    }
  }

  private onPaste(event: ClipboardEvent): void {
    // Firefox fires a paste with a non-editable element focused on the body, not on that element: the focused field
    // is the one pasted on.
    const focused = this.view.document.activeElement;
    if (event.defaultPrevented || isTextEntry(event.target) || isTextEntry(focused)) return;
    const record = this.fieldOf(event.target) ?? this.fieldOf(focused);
    // A video field takes no paste (M26): a clipboard rarely holds a video, and an image would abort its upload.
    if (!record || isVideoField(record.element)) return;
    const file = clipboardImage(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    this.host.open(record, { file, unreadable: false, many: false });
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

interface Veil {
  readonly node: HTMLElement;
  readonly progress: HTMLProgressElement;
  readonly status: HTMLElement;
  box: Element;
}

export class Veils {
  private readonly veils = new Map<HTMLElement, Veil>();
  private observer: ResizeObserver | undefined;
  private frame: number | undefined;
  private listening = false;
  private readonly schedule = () => {
    if (this.frame !== undefined) return;
    this.frame = this.view.requestAnimationFrame(() => {
      this.frame = undefined;
      this.measure();
    });
  };

  constructor(
    private readonly container: HTMLElement,
    private readonly view: Window = window,
  ) {}

  /** The veils shown now, by field element. For tests and the mount's checks. */
  get shown(): ReadonlyMap<HTMLElement, HTMLElement> {
    return new Map([...this.veils].map(([field, veil]) => [field, veil.node]));
  }

  /** Shows exactly `specs`: adds, updates and removes veils, and measures them in the next frame. */
  /** Measures every veil again in the next frame: a content render or a `cms:change` may have moved the page. */
  remeasure(): void {
    if (this.veils.size > 0) this.schedule();
  }

  sync(specs: readonly VeilSpec[]): void {
    const wanted = new Map(specs.map((spec) => [spec.element, spec]));
    for (const [field, veil] of this.veils) {
      if (wanted.has(field)) continue;
      this.observer?.unobserve(veil.box);
      veil.node.remove();
      this.veils.delete(field);
    }
    for (const spec of wanted.values()) {
      let veil = this.veils.get(spec.element);
      if (!veil) {
        const progress = element("progress", { class: "cms-progress", max: "100" });
        const status = element("p", { class: "cms-media__status cms-media-veil__text" });
        const node = element("div", { class: "cms-media-veil", "aria-hidden": "true", hidden: true }, [
          progress,
          status,
        ]);
        veil = { node, progress, status, box: spec.box };
        this.veils.set(spec.element, veil);
        this.container.append(node);
        this.observe(spec.box);
      } else if (veil.box !== spec.box) {
        this.observer?.unobserve(veil.box);
        veil.box = spec.box;
        this.observe(spec.box);
      }
      veil.status.textContent = spec.text;
      if (spec.percent === null) veil.progress.removeAttribute("value");
      else veil.progress.value = spec.percent;
    }
    this.listen(this.veils.size > 0);
    if (this.veils.size > 0) this.schedule();
  }

  destroy(): void {
    this.sync([]);
    this.observer?.disconnect();
    this.observer = undefined;
    if (this.frame !== undefined) this.view.cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private observe(box: Element): void {
    const Observer = (this.view as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (!Observer) return;
    this.observer ??= new Observer(this.schedule);
    this.observer.observe(box);
  }

  /** A scroll anywhere (capture: a scrolling container's doesn't bubble) or a resize moves the boxes. */
  private listen(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    // The root's box changes with layout above a field that is no scroll, resize or change of the field's own box.
    const root = this.view.document.documentElement;
    if (on) this.observe(root);
    else this.observer?.unobserve(root);
    const method = on ? "addEventListener" : "removeEventListener";
    this.view[method]("scroll", this.schedule, { capture: true, passive: true } as AddEventListenerOptions);
    this.view[method]("resize", this.schedule);
    if (!on && this.frame !== undefined) {
      this.view.cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
  }

  private measure(): void {
    for (const veil of this.veils.values()) {
      const { box, node } = veil;
      const rect = box.getBoundingClientRect();
      if (!box.isConnected || box.getClientRects().length === 0 || rect.width <= 0 || rect.height <= 0) {
        node.hidden = true;
        continue;
      }
      node.style.setProperty("--cms-veil-top", `${rect.top}px`);
      node.style.setProperty("--cms-veil-left", `${rect.left}px`);
      node.style.setProperty("--cms-veil-width", `${rect.width}px`);
      node.style.setProperty("--cms-veil-height", `${rect.height}px`);
      node.hidden = false;
    }
  }
}
