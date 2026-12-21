// @vitest-environment happy-dom
// Drop and paste on media fields, the page-wide drop guard and the veil (spec
// docs/specs/artefacts/2026-11-media-widget.html §2.1, §3, §8.7, §8.13). happy-dom only: it proves which events are
// read and what is written, not browser behaviour (real drags, the clipboard, layout). e2e/media.spec.ts runs them on
// three engines.
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import type { FieldRecord } from "./fields.ts";
import { mountEditor } from "./index.ts";
import {
  clipboardImage,
  DropGuard,
  droppedFile,
  hasFiles,
  isTextEntry,
  Veils,
  type DropGuardHost,
} from "./media-drop.ts";
import { defaultStrings, format } from "./strings.ts";
import type { EditorHandle } from "./types.ts";

// ---------- Fakes ----------

interface TransferInit {
  types?: string[];
  files?: File[];
  directory?: boolean;
  data?: Record<string, string>;
}

/** A DataTransfer as a drop or a paste carries it; happy-dom has no DragEvent. */
function transfer({
  files = [],
  types = files.length > 0 ? ["Files"] : [],
  directory = false,
  data = {},
}: TransferInit) {
  return {
    types,
    files,
    items: files.map((_file, index) => ({
      kind: "file",
      webkitGetAsEntry: () => ({ isDirectory: directory && index === 0, isFile: !(directory && index === 0) }),
    })),
    dropEffect: "none",
    getData: (type: string) => data[type] ?? "",
    setData(type: string, value: string) {
      if (!types.includes(type)) types.push(type);
      data[type] = value;
    },
  } as unknown as DataTransfer;
}

const image = (name = "buns.png", type = "image/png") => new File([new Uint8Array([1, 2, 3])], name, { type });

function drag(target: EventTarget, type: string, data: DataTransfer | undefined): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: data ?? null });
  target.dispatchEvent(event);
  return event;
}

function paste(target: EventTarget, data: DataTransfer): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  target.dispatchEvent(event);
  return event;
}

const byId = (id: string) => document.getElementById(id) as HTMLElement;

// ---------- Units: what a drop and a paste carry ----------

describe("what a drop carries", () => {
  test("Files in the types is a file drag", () => {
    expect(hasFiles(transfer({ files: [image()] }))).toBe(true);
    expect(hasFiles(transfer({ types: ["text/uri-list"] }))).toBe(false);
    expect(hasFiles(null)).toBe(false);
  });

  test("the first file, saying when there were several", () => {
    const first = image("a.png");
    expect(droppedFile(transfer({ files: [first] }))).toEqual({ file: first, unreadable: false, many: false });
    expect(droppedFile(transfer({ files: [first, image("b.png")] }))).toEqual({
      file: first,
      unreadable: false,
      many: true,
    });
  });

  test("a directory is unreadable, and a Files drop with no File is nothing", () => {
    const folder = new File([], "Holiday photos");
    expect(droppedFile(transfer({ files: [folder], directory: true }))).toMatchObject({ unreadable: true });
    expect(droppedFile(transfer({ types: ["Files"] }))).toBeUndefined();
    expect(droppedFile(undefined)).toBeUndefined();
  });
});

describe("what a paste carries (ruling 6)", () => {
  test("an image, or nothing beside RTF or HTML that is more than one img", () => {
    const file = image();
    expect(clipboardImage(transfer({ files: [file], types: ["Files"] }))).toBe(file);
    expect(clipboardImage(transfer({ files: [file], types: ["Files", "text/rtf"] }))).toBeUndefined();
    expect(
      clipboardImage(
        transfer({ files: [file], types: ["Files", "text/html"], data: { "text/html": "<table><tr><td>1</td></tr>" } }),
      ),
    ).toBeUndefined();
    expect(
      clipboardImage(
        transfer({
          files: [file],
          types: ["Files", "text/html"],
          data: { "text/html": '<meta charset="utf-8"><img src="x">' },
        }),
      ),
    ).toBe(file);
    expect(clipboardImage(transfer({ types: ["text/plain"], data: { "text/plain": "hi" } }))).toBeUndefined();
    expect(clipboardImage(transfer({ files: [new File(["x"], "a.txt", { type: "text/plain" })] }))).toBeUndefined();
  });

  test("text inputs, text areas and contenteditable are text entries; checkboxes and buttons are not", () => {
    document.body.innerHTML = `<input id="t"><textarea id="a"></textarea><div id="e" contenteditable="true"></div>
      <input id="c" type="checkbox"><button id="b"></button>`;
    expect(isTextEntry(byId("t"))).toBe(true);
    expect(isTextEntry(byId("a"))).toBe(true);
    expect(isTextEntry(byId("c"))).toBe(false);
    expect(isTextEntry(byId("b"))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

// ---------- The guard, on a fake host ----------

describe("the drop guard", () => {
  let records: Map<HTMLElement, FieldRecord>;
  let host: DropGuardHost & {
    over: Mock<DropGuardHost["over"]>;
    open: Mock<DropGuardHost["open"]>;
    urlDrop: Mock<DropGuardHost["urlDrop"]>;
  };
  let guard: DropGuard;

  const record = (id: string, editable: boolean) =>
    ({ element: byId(id), editable, id, info: { key: "k", path: id, type: "media" } }) as unknown as FieldRecord;

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="hero" data-edit-field="k:hero" data-edit-type="media"><img id="hero-img" src="/a.jpg"><span id="hero-child"></span></div>
      <div id="logo" class="logo" data-edit-field="k:logo" data-edit-type="media"><img id="logo-img" src="/b.jpg"></div>
      <p id="outside">Text <img id="page-img" src="/c.jpg"></p>
      <input id="file-input" type="file">
      <div id="zone"></div>
      <input id="text">`;
    records = new Map([
      [byId("hero"), record("hero", true)],
      [byId("logo"), record("logo", false)],
    ]);
    host = {
      fieldAt: (node) => {
        const at = node.closest<HTMLElement>("[data-edit-field]");
        return at ? records.get(at) : undefined;
      },
      takes: (target) => target.editable,
      over: vi.fn<DropGuardHost["over"]>(),
      open: vi.fn<DropGuardHost["open"]>(),
      urlDrop: vi.fn<DropGuardHost["urlDrop"]>(),
    };
    guard = new DropGuard(host);
  });

  afterEach(() => guard.set(false));

  const files = (...list: File[]) => transfer({ files: list.length > 0 ? list : [image()] });

  test("listens only once set, and set(false) removes every listener", () => {
    expect(guard.installed).toBe(false);
    expect(drag(byId("outside"), "dragover", files()).defaultPrevented).toBe(false);
    guard.set(true);
    guard.set(true);
    expect(guard.installed).toBe(true);
    const over = files();
    expect(drag(byId("outside"), "dragover", over).defaultPrevented).toBe(true);
    expect(over.dropEffect).toBe("none");
    guard.set(false);
    expect(guard.installed).toBe(false);
    expect(drag(byId("outside"), "dragover", files()).defaultPrevented).toBe(false);
    expect(paste(byId("hero"), files()).defaultPrevented).toBe(false);
  });

  test("a file over an editable media field accepts the drop, adds cms-field--drop and tells over once", () => {
    guard.set(true);
    const data = files();
    drag(byId("hero-img"), "dragenter", data);
    const over = drag(byId("hero-img"), "dragover", data);
    expect(over.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("copy");
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    expect(host.over).toHaveBeenCalledTimes(1);
    expect(host.over).toHaveBeenLastCalledWith(records.get(byId("hero")));
  });

  test("moving between a field's children never flickers the class; leaving the window takes it off", () => {
    guard.set(true);
    const data = files();
    drag(byId("hero-img"), "dragenter", data);
    // The browser enters the new element before it leaves the old one.
    drag(byId("hero-child"), "dragenter", data);
    drag(byId("hero-img"), "dragleave", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    expect(host.over).toHaveBeenCalledTimes(1);
    drag(byId("outside"), "dragenter", data);
    drag(byId("hero-child"), "dragleave", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(host.over).toHaveBeenLastCalledWith(undefined);
    drag(byId("hero-img"), "dragenter", data);
    drag(byId("outside"), "dragleave", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    drag(byId("hero-img"), "dragleave", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    // The class attribute the chrome made goes with it.
    expect(byId("hero").hasAttribute("class")).toBe(false);
  });

  test("a drop opens the field with the first file, says many, and takes the class off", () => {
    guard.set(true);
    const first = image("a.png");
    const data = files(first, image("b.png"));
    drag(byId("hero-img"), "dragenter", data);
    const drop = drag(byId("hero-img"), "drop", data);
    expect(drop.defaultPrevented).toBe(true);
    expect(host.open).toHaveBeenCalledWith(records.get(byId("hero")), { file: first, unreadable: false, many: true });
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(host.over).toHaveBeenLastCalledWith(undefined);
  });

  test("a folder drop opens it as unreadable; a Files drop with no File does nothing", () => {
    guard.set(true);
    drag(byId("hero"), "drop", transfer({ files: [new File([], "Holiday photos")], directory: true }));
    expect(host.open).toHaveBeenCalledWith(records.get(byId("hero")), expect.objectContaining({ unreadable: true }));
    host.open.mockClear();
    const empty = drag(byId("hero"), "drop", transfer({ types: ["Files"] }));
    expect(empty.defaultPrevented).toBe(true);
    expect(host.open).not.toHaveBeenCalled();
  });

  test("a locked field never gets the class, the badge still follows, and the drop goes to the mount to refuse", () => {
    guard.set(true);
    const data = files();
    drag(byId("logo-img"), "dragenter", data);
    drag(byId("logo-img"), "dragover", data);
    expect(byId("logo").className).toBe("logo");
    expect(host.over).toHaveBeenLastCalledWith(records.get(byId("logo")));
    drag(byId("logo-img"), "drop", data);
    expect(host.open).toHaveBeenCalledWith(records.get(byId("logo")), expect.anything());
    expect(byId("logo").className).toBe("logo");
  });

  test("a file dropped off target is swallowed with dropEffect none, so the page never navigates", () => {
    guard.set(true);
    const data = files();
    const enter = drag(byId("outside"), "dragenter", data);
    expect(enter.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("none");
    expect(drag(byId("outside"), "drop", data).defaultPrevented).toBe(true);
    expect(host.open).not.toHaveBeenCalled();
    expect(host.over).not.toHaveBeenCalledWith(expect.anything());
  });

  test("a host drop zone that handled the event, and a file input, keep their drop", () => {
    guard.set(true);
    const zone = byId("zone");
    const seen: string[] = [];
    for (const type of ["dragover", "drop"])
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        (event as DragEvent).dataTransfer!.dropEffect = "copy";
        seen.push(type);
      });
    const data = files();
    drag(zone, "dragover", data);
    expect(data.dropEffect).toBe("copy");
    drag(zone, "drop", data);
    expect(seen).toEqual(["dragover", "drop"]);
    expect(host.open).not.toHaveBeenCalled();
    const input = files();
    expect(drag(byId("file-input"), "dragover", input).defaultPrevented).toBe(false);
    expect(drag(byId("file-input"), "drop", input).defaultPrevented).toBe(false);
  });

  test("a drag started in this document is not a file drop, even with Files in its types (WebKit)", () => {
    guard.set(true);
    // The same drag store all the way: its dragstart marked it.
    const data = transfer({ types: ["Files", "text/uri-list"], files: [image("page.png")] });
    const start = drag(byId("page-img"), "dragstart", data);
    expect(start.defaultPrevented).toBe(false);
    drag(byId("hero-img"), "dragenter", data);
    const over = drag(byId("hero-img"), "dragover", data);
    expect(over.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("none");
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    drag(byId("hero-img"), "drop", data);
    expect(host.open).not.toHaveBeenCalled();
    drag(byId("page-img"), "dragend", undefined);
    // Over: a file from outside is one again.
    drag(byId("hero-img"), "drop", files());
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  test("a drop ends a drag started here even when its dragend never comes", () => {
    guard.set(true);
    drag(byId("page-img"), "dragstart", transfer({ types: ["text/uri-list"] }));
    drag(byId("outside"), "drop", files());
    drag(byId("hero-img"), "drop", files());
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  test("a dragstart we cancel leaves no started-here mark: the next desktop file drop still uploads", () => {
    guard.set(true);
    expect(drag(byId("hero-img"), "dragstart", transfer({ types: ["text/uri-list"] })).defaultPrevented).toBe(true);
    // A cancelled dragstart gets no dragend.
    drag(byId("logo-img"), "dragenter", files());
    expect(drag(byId("hero-img"), "dragover", files()).defaultPrevented).toBe(true);
    drag(byId("hero-img"), "drop", files());
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  test("the marker type is written only into a drag store that already has data (Firefox drags no empty one)", () => {
    guard.set(true);
    const empty = transfer({ types: [] });
    const writeEmpty = vi.spyOn(empty, "setData");
    drag(byId("page-img"), "dragstart", empty);
    expect(writeEmpty).not.toHaveBeenCalled();
    expect([...empty.types]).toEqual([]);
    drag(byId("page-img"), "dragend", undefined);
    const image = transfer({ types: ["text/uri-list"] });
    drag(byId("page-img"), "dragstart", image);
    expect([...image.types]).toContain("application/x-yl-editor-drag");
  });

  test("data a host adds in its own dragstart gets the marker after it, in the bubble phase", () => {
    guard.set(true);
    byId("page-img").addEventListener("dragstart", (event) =>
      (event as DragEvent).dataTransfer?.setData("text/plain", "card 3"),
    );
    const data = transfer({ types: [] });
    drag(byId("page-img"), "dragstart", data);
    expect([...data.types]).toEqual(["text/plain", "application/x-yl-editor-drag"]);
  });

  test("a dragstart the host cancelled leaves no started-here mark", () => {
    guard.set(true);
    byId("page-img").addEventListener("dragstart", (event) => event.preventDefault());
    drag(byId("page-img"), "dragstart", transfer({ types: ["text/uri-list"] }));
    drag(byId("hero-img"), "drop", files());
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  test("a stale mark goes at the next file drag that doesn't carry it; a drag started here keeps it", () => {
    guard.set(true);
    // WebKit hands a page image over as Files: the drag carries the guard's mark.
    const own = transfer({ types: ["Files", "text/uri-list"], files: [image("page.png")] });
    drag(byId("page-img"), "dragstart", own);
    drag(byId("hero-img"), "dragenter", own);
    drag(byId("hero-img"), "drop", own);
    expect(host.open).not.toHaveBeenCalled();
    // Its dragend never came (the source left the page) and no drop ended it either.
    drag(byId("page-img"), "dragstart", transfer({ types: ["text/uri-list"] }));
    const desktop = files();
    drag(byId("hero-img"), "dragenter", desktop);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    drag(byId("hero-img"), "drop", desktop);
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  test("dragover re-checks whether the field takes a drop, and the class and badge follow", () => {
    guard.set(true);
    let takes = true;
    host.takes = () => takes;
    const data = files();
    drag(byId("hero-img"), "dragenter", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    const told = host.over.mock.calls.length;
    takes = false;
    drag(byId("hero-img"), "dragover", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(host.over.mock.calls.length).toBe(told + 1);
    drag(byId("hero-img"), "dragover", data);
    expect(host.over.mock.calls.length).toBe(told + 1);
    takes = true;
    drag(byId("hero-img"), "dragover", data);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
  });

  test("dragstart inside a dressed media field is cancelled, locked or not", () => {
    guard.set(true);
    expect(drag(byId("hero-img"), "dragstart", transfer({ types: ["text/uri-list"] })).defaultPrevented).toBe(true);
    expect(drag(byId("logo-img"), "dragstart", transfer({ types: ["text/uri-list"] })).defaultPrevented).toBe(true);
  });

  test("a URL-only drag over a media field is swallowed with mediaUrlDrop; elsewhere it is left alone", () => {
    guard.set(true);
    const url = transfer({ types: ["text/uri-list", "text/plain"], data: { "text/uri-list": "https://x/y.jpg" } });
    expect(drag(byId("hero-img"), "dragover", url).defaultPrevented).toBe(true);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(drag(byId("hero-img"), "drop", url).defaultPrevented).toBe(true);
    expect(host.urlDrop).toHaveBeenCalledWith(records.get(byId("hero")));
    expect(host.open).not.toHaveBeenCalled();
    expect(drag(byId("outside"), "dragover", url).defaultPrevented).toBe(false);
    expect(drag(byId("outside"), "drop", url).defaultPrevented).toBe(false);
  });

  test("a paste Firefox fires on the body still goes to the focused field; one with a text input focused never", () => {
    guard.set(true);
    byId("hero").tabIndex = 0;
    byId("hero").focus();
    const file = image();
    expect(paste(document.body, transfer({ files: [file] })).defaultPrevented).toBe(true);
    expect(host.open).toHaveBeenCalledWith(records.get(byId("hero")), { file, unreadable: false, many: false });
    host.open.mockClear();
    byId("text").focus();
    expect(paste(document.body, transfer({ files: [file] })).defaultPrevented).toBe(false);
    expect(host.open).not.toHaveBeenCalled();
  });

  test("set(false) mid-drag takes the class off and tells over", () => {
    guard.set(true);
    drag(byId("hero-img"), "dragenter", files());
    guard.set(false);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(host.over).toHaveBeenLastCalledWith(undefined);
  });

  test("paste: an image on the focused field opens it; text, a text entry and an Excel copy do nothing", () => {
    guard.set(true);
    const file = image();
    const pasted = paste(byId("hero"), transfer({ files: [file] }));
    expect(pasted.defaultPrevented).toBe(true);
    expect(host.open).toHaveBeenCalledWith(records.get(byId("hero")), { file, unreadable: false, many: false });
    host.open.mockClear();
    expect(
      paste(byId("hero"), transfer({ types: ["text/plain"], data: { "text/plain": "hi" } })).defaultPrevented,
    ).toBe(false);
    expect(paste(byId("text"), transfer({ files: [file] })).defaultPrevented).toBe(false);
    expect(paste(byId("outside"), transfer({ files: [file] })).defaultPrevented).toBe(false);
    paste(byId("hero"), transfer({ files: [file], types: ["Files", "text/rtf"] }));
    expect(host.open).not.toHaveBeenCalled();
    // A paste on the locked field goes to the mount, which refuses it as a drop.
    paste(byId("logo"), transfer({ files: [file] }));
    expect(host.open).toHaveBeenCalledWith(records.get(byId("logo")), expect.anything());
  });

  test("M26: a paste on a video field does nothing, so it never aborts a running upload", () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<video id="loop" data-edit-field="k:loop" data-edit-type="media"></video>
       <div id="clip" data-edit-field="k:clip" data-edit-type="media" data-edit-accept="video/mp4,.webm"></div>`,
    );
    records.set(byId("loop"), record("loop", true));
    records.set(byId("clip"), record("clip", true));
    guard.set(true);
    const file = image();
    expect(paste(byId("loop"), transfer({ files: [file] })).defaultPrevented).toBe(false);
    expect(paste(byId("clip"), transfer({ files: [file] })).defaultPrevented).toBe(false);
    expect(host.open).not.toHaveBeenCalled();
  });
});

// ---------- Veils ----------

describe("veils", () => {
  let container: HTMLElement;
  let veils: Veils;
  let frames: FrameRequestCallback[];
  let observed: Set<Element>;

  const box = (node: Element, rect: { top: number; left: number; width: number; height: number }) => {
    node.getBoundingClientRect = () =>
      ({
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        x: rect.left,
        y: rect.top,
      }) as DOMRect;
    node.getClientRects = () => (rect.width > 0 ? [node.getBoundingClientRect()] : []) as unknown as DOMRectList;
  };
  const runFrames = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame(0);
  };

  beforeEach(() => {
    document.body.innerHTML = `<div class="cms-root" id="chrome"></div>
      <div id="hero" data-edit-field="k:hero"><img id="hero-img"></div><div id="copy" data-edit-field="k:hero"><img id="copy-img"></div>
      <div id="scroller"></div>`;
    container = byId("chrome");
    frames = [];
    observed = new Set();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {}
        observe(node: Element) {
          observed.add(node);
        }
        unobserve(node: Element) {
          observed.delete(node);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    box(byId("hero-img"), { top: 10, left: 20, width: 300, height: 200 });
    box(byId("copy-img"), { top: 400, left: 20, width: 150, height: 100 });
    veils = new Veils(container);
  });

  afterEach(() => {
    veils.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const spec = (id: string, percent: number | null = 62) => ({
    element: byId(id),
    box: byId(`${id}-img`),
    text: `buns.png · ${percent ?? "Uploading…"}`,
    percent,
  });

  test("one aria-hidden veil per element, in the chrome's root, with its text and progress", () => {
    veils.sync([spec("hero"), spec("copy", null)]);
    const shown = [...container.querySelectorAll<HTMLElement>(".cms-media-veil")];
    expect(shown).toHaveLength(2);
    expect(shown.every((node) => node.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(veils.shown.get(byId("hero"))?.textContent).toBe("buns.png · 62");
    expect(veils.shown.get(byId("hero"))?.querySelector("progress")?.getAttribute("value")).toBe("62");
    expect(veils.shown.get(byId("copy"))?.querySelector("progress")?.hasAttribute("value")).toBe(false);
    // Nothing goes into host markup.
    expect(byId("hero").innerHTML).toBe('<img id="hero-img">');
    expect(byId("hero").hasAttribute("style")).toBe(false);
  });

  test("placed in the next frame from the box's rendered box, through custom properties only", () => {
    veils.sync([spec("hero")]);
    const veil = veils.shown.get(byId("hero")) as HTMLElement;
    expect(veil.style.getPropertyValue("--cms-veil-top")).toBe("");
    runFrames();
    expect(veil.style.getPropertyValue("--cms-veil-top")).toBe("10px");
    expect(veil.style.getPropertyValue("--cms-veil-left")).toBe("20px");
    expect(veil.style.getPropertyValue("--cms-veil-width")).toBe("300px");
    expect(veil.style.getPropertyValue("--cms-veil-height")).toBe("200px");
    expect(veil.hidden).toBe(false);
  });

  test("a box with no client rects hides its veil", () => {
    box(byId("copy-img"), { top: 0, left: 0, width: 0, height: 0 });
    veils.sync([spec("copy")]);
    runFrames();
    expect(veils.shown.get(byId("copy"))?.hidden).toBe(true);
  });

  test("re-measured on a scroll anywhere (capture) and on resize, batched into one frame", () => {
    veils.sync([spec("hero")]);
    runFrames();
    box(byId("hero-img"), { top: -90, left: 20, width: 300, height: 200 });
    byId("scroller").dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(1);
    runFrames();
    expect(veils.shown.get(byId("hero"))?.style.getPropertyValue("--cms-veil-top")).toBe("-90px");
  });

  test("observes exactly the boxes veiled now and the document root, and lets go with the last veil", () => {
    veils.sync([spec("hero"), spec("copy")]);
    // The root's box moves with any layout change above a field that is no scroll, resize or change of its own box.
    expect(observed).toEqual(new Set([byId("hero-img"), byId("copy-img"), document.documentElement]));
    veils.sync([spec("copy")]);
    expect(observed).toEqual(new Set([byId("copy-img"), document.documentElement]));
    expect(container.querySelectorAll(".cms-media-veil")).toHaveLength(1);
    veils.sync([]);
    runFrames();
    expect(observed.size).toBe(0);
    expect(container.querySelectorAll(".cms-media-veil")).toHaveLength(0);
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(0);
  });

  test("an update keeps the same veil and changes its text and progress", () => {
    veils.sync([spec("hero", 10)]);
    const first = veils.shown.get(byId("hero"));
    veils.sync([spec("hero", 75)]);
    expect(veils.shown.get(byId("hero"))).toBe(first);
    expect(first?.querySelector("progress")?.getAttribute("value")).toBe("75");
    expect(first?.textContent).toBe("buns.png · 75");
  });

  test("remeasure asks for the one frame, only while there are veils", () => {
    veils.remeasure();
    expect(frames).toHaveLength(0);
    veils.sync([spec("hero")]);
    runFrames();
    box(byId("hero-img"), { top: 300, left: 20, width: 300, height: 200 });
    veils.remeasure();
    veils.remeasure();
    expect(frames).toHaveLength(1);
    runFrames();
    expect(veils.shown.get(byId("hero"))?.style.getPropertyValue("--cms-veil-top")).toBe("300px");
  });

  test("destroy removes every veil, the observer, the listeners and the frame", () => {
    veils.sync([spec("hero")]);
    veils.destroy();
    expect(container.querySelectorAll(".cms-media-veil")).toHaveLength(0);
    expect(observed.size).toBe(0);
    frames = [];
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(0);
  });
});

// ---------- In the editor ----------

describe("in the editor", () => {
  const KEY = "pages/home";
  let handle: EditorHandle | undefined;
  let sent: { url: string; body: Blob }[];
  let canEdit: boolean;

  class FakeXhr {
    status = 0;
    responseText = "";
    upload = { addEventListener() {} };
    private url = "";
    addEventListener() {}
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader() {}
    getResponseHeader() {
      return null;
    }
    send(body: Blob) {
      sent.push({ url: this.url, body });
    }
    abort() {}
  }

  const document_ = (payload: unknown) => ({
    id: 1,
    key: KEY,
    type: "page",
    slug: "home",
    payload,
    isDraft: true,
    publishedAt: null,
    draftUpdatedAt: null,
    previousSlugs: [],
    retiredAt: null,
    version: 3,
    scheduledAt: null,
  });

  beforeEach(() => {
    sent = [];
    canEdit = true;
    document.body.innerHTML = `
      <main>
        <div id="hero" data-edit-field="${KEY}:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/old.jpg" alt="Old"></div>
        <h1 id="title" data-edit-field="${KEY}:title" data-edit-type="text">Hello</h1>
        <p id="outside">Text</p>
        <input id="elsewhere">
      </main>`;
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://localhost");
        if (url.pathname === "/api/content/documents")
          return new Response(
            JSON.stringify({
              documents: {
                [KEY]: {
                  key: KEY,
                  type: "page",
                  version: 3,
                  isDraft: true,
                  draftUpdatedAt: null,
                  publishedAt: null,
                  access: { edit: canEdit, publish: true },
                },
              },
            }),
          );
        if (url.pathname === "/api/content/document")
          return new Response(
            JSON.stringify({
              document: document_({ hero: { id: "m1", alt: "Old" }, title: "Hello" }),
              published: { state: "none" },
            }),
          );
        if (url.pathname === "/api/content/media")
          return new Response(
            JSON.stringify({ media: { m1: { kind: "image", src: "/old.jpg", width: 10, height: 10 } } }),
          );
        return new Response(JSON.stringify({ error: { code: "not_found", message: "none" } }), { status: 404 });
      }),
    );
  });

  afterEach(async () => {
    handle?.destroy();
    handle = undefined;
    await settle();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function settle(): Promise<void> {
    for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const popover = () => document.querySelector<HTMLElement>(".cms-popover.cms-media");
  const toastText = () => {
    const node = document.querySelector<HTMLElement>(".cms-toast");
    return node && !node.hidden ? (node.textContent ?? "") : "";
  };
  const badge = () => document.querySelector<HTMLElement>(".cms-badge:not(.cms-badge--warning)") as HTMLElement;
  const files = (...list: File[]) => transfer({ files: list.length > 0 ? list : [image()] });
  const pressDone = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === defaultStrings.done)
      ?.click();

  async function mount(): Promise<EditorHandle> {
    handle = mountEditor();
    await handle.ready;
    await settle();
    return handle;
  }

  test("a file dropped on a media field opens its popover and uploads that file", async () => {
    await mount();
    const file = image("cardamom-buns.png");
    drag(byId("hero"), "dragenter", files(file));
    drag(byId("hero"), "drop", files(file));
    await settle();
    expect(popover()).not.toBeNull();
    expect(popover()?.querySelector(".cms-media__name")?.textContent).toBe("cardamom-buns.png");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(file);
  });

  test("the badge reads Drop to upload to {label} while a file is over the field, and goes when it leaves", async () => {
    await mount();
    drag(byId("hero"), "dragenter", files());
    expect(badge().hidden).toBe(false);
    expect(badge().textContent).toBe(format(defaultStrings.mediaDropHere, { label: "Hero image" }));
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    drag(byId("hero"), "dragleave", files());
    expect(badge().hidden).toBe(true);
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
  });

  test("several files: the first uploads and the popover says only one was used", async () => {
    await mount();
    const first = image("a.png");
    drag(byId("hero"), "drop", files(first, image("b.png")));
    await settle();
    expect(sent[0]?.body).toBe(first);
    expect(toastText()).toContain(defaultStrings.mediaManyFiles);
  });

  test("a folder drop says it can't be read and uploads nothing", async () => {
    await mount();
    drag(byId("hero"), "drop", transfer({ files: [new File([], "Holiday photos")], directory: true }));
    await settle();
    expect(popover()?.textContent).toContain(format(defaultStrings.mediaUnreadable, { name: "Holiday photos" }));
    expect(sent).toHaveLength(0);
  });

  test("a drop on a locked field says notEditable and opens nothing", async () => {
    canEdit = false;
    await mount();
    drag(byId("hero"), "drop", files());
    await settle();
    expect(toastText()).toContain(defaultStrings.notEditable);
    expect(popover()).toBeNull();
    expect(sent).toHaveLength(0);
  });

  test("a URL-only drop on a media field says mediaUrlDrop", async () => {
    await mount();
    const url = transfer({ types: ["text/uri-list"], data: { "text/uri-list": "https://x/y.jpg" } });
    expect(drag(byId("hero"), "drop", url).defaultPrevented).toBe(true);
    expect(toastText()).toContain(defaultStrings.mediaUrlDrop);
  });

  test("an image pasted on the focused field opens it and uploads", async () => {
    await mount();
    byId("hero").focus();
    const file = image("pasted.png");
    expect(paste(byId("hero"), transfer({ files: [file] })).defaultPrevented).toBe(true);
    await settle();
    expect(popover()).not.toBeNull();
    expect(sent[0]?.body).toBe(file);
  });

  test("the guard is on only while editing with a media field, and Done gives back cms-field--drop", async () => {
    await mount();
    drag(byId("hero"), "dragenter", files());
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(true);
    pressDone();
    await settle();
    expect(byId("hero").classList.contains("cms-field--drop")).toBe(false);
    expect(byId("hero").hasAttribute("class")).toBe(false);
    expect(drag(byId("outside"), "dragover", files()).defaultPrevented).toBe(false);
    expect(drag(byId("hero"), "drop", files()).defaultPrevented).toBe(false);
  });

  test("a cms:change anywhere re-measures the veils (a content render can move a field without a scroll)", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    await mount();
    drag(byId("hero"), "drop", files(image("buns.png")));
    await settle();
    byId("elsewhere").focus();
    await settle();
    const img = byId("hero").querySelector("img") as HTMLImageElement;
    const at = (top: number) => {
      img.getBoundingClientRect = () =>
        ({ top, left: 0, width: 100, height: 50, right: 100, bottom: top + 50 }) as DOMRect;
      img.getClientRects = () => [img.getBoundingClientRect()] as unknown as DOMRectList;
    };
    at(40);
    for (const frame of frames.splice(0)) frame(0);
    const veil = document.querySelector<HTMLElement>(".cms-media-veil") as HTMLElement;
    expect(veil.style.getPropertyValue("--cms-veil-top")).toBe("40px");
    // The title's text render pushes the hero down: no scroll, no resize, no change to the image's own box.
    at(90);
    byId("title").dispatchEvent(new CustomEvent("cms:change", { bubbles: true, detail: {} }));
    for (const frame of frames.splice(0)) frame(0);
    expect(veil.style.getPropertyValue("--cms-veil-top")).toBe("90px");
  });

  test("no media field dressed: no guard", async () => {
    byId("hero").remove();
    await mount();
    expect(drag(byId("outside"), "dragover", files()).defaultPrevented).toBe(false);
  });

  test("leaving mid-upload shows the veil over the field; reopening hides it; destroy removes it", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    await mount();
    drag(byId("hero"), "drop", files(image("buns.png")));
    await settle();
    expect(document.querySelector(".cms-media-veil")).toBeNull();
    // Leave the popover: the upload goes on in the background.
    byId("elsewhere").focus();
    await settle();
    const veil = document.querySelector<HTMLElement>(".cms-root .cms-media-veil");
    expect(popover()).toBeNull();
    expect(veil).not.toBeNull();
    expect(veil?.getAttribute("aria-hidden")).toBe("true");
    expect(veil?.textContent).toContain("buns.png · ");
    byId("hero").click();
    await settle();
    expect(document.querySelector(".cms-media-veil")).toBeNull();
    handle?.destroy();
    handle = undefined;
    expect(document.querySelector(".cms-media-veil")).toBeNull();
  });
});
