// @vitest-environment happy-dom
// The stacked list's shell (#83, D7), one test per kind of effect: the classes and nodes it adds to the host list and
// gives back (the frame, the skip button), the row in the editing bar (built once, refreshed, never rebuilt; emptied by
// Done), focus when the row takes a button away (B15), a chip drag a dress cancels (B16), what the mount feeds the row's
// core (the observer's ratios, focus, presses, the phone layout), the warnings (once per kind), the observers and
// listeners (one each), the frame's placement as custom properties. The rules themselves are list-stack-core.test.ts's
// and list-stack-row-core.test.ts's; geometry, focus order and touch in a real browser are e2e/lists-stack.spec.ts's
// (happy-dom proves none of them).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { editable, itemPath, type EditableListAttrs } from "../editable.ts";
import { applyArrayOp, parsePath } from "../path.ts";
import type { ArrayOp } from "../types.ts";
import { mountEditor } from "./index.ts";
import type { EditorHandle, EditorOptions } from "./types.ts";

interface Slide {
  _key?: string;
  title: string;
  caption: string;
}

const KEY = "pages/home";
const LIST = `${KEY}:hero`;
const EXTRA = `${KEY}:extra`;
let slides: Slide[];
/** A second stacked list in the same document, rendered by `renderExtra`. */
let extraSlides: Slide[];
let version: number;
let listAttrs: EditableListAttrs;
let arrayCalls: { op: ArrayOp }[];
let arrayGate: Promise<void> | undefined;
let handle: EditorHandle | undefined;
let checkAnswer: unknown = { ready: true };
/** A document the editor may read but not edit, listed beside the page when set: a list of it is never dressed. */
const LOCKED = "pages/locked";
let lockedListed: boolean;
/** A document the session doesn't know until a swap brings it in, listed (editable) from then on when set. */
const OUTER = "pages/outer";
let outerListed: boolean;

const attrs = (record: Record<string, string>) =>
  Object.entries(record)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");

function renderList(path: string, entries: readonly Slide[], extra: EditableListAttrs = listAttrs): string {
  const edit = editable(KEY);
  const items = entries
    .map(
      (slide, index) =>
        `<li${attrs(edit.item(path, slide, index))}><h2${attrs(edit(`${itemPath(path, slide, index)}.title`, "text"))}>${slide.title}</h2><p${attrs(edit(`${itemPath(path, slide, index)}.caption`, "text"))}>${slide.caption}</p></li>`,
    )
    .join("");
  return `<ul${attrs(edit.list(path, extra))}>${items}</ul>`;
}
const render = () => renderList("hero", slides);
const renderExtra = () => renderList("extra", extraSlides, { ...listAttrs, label: "Quotes", noun: "quote" });
/** What the server renders: the hero, and the second list when the page holds one. */
let pageHtml = () => render();

const wireDocument = () => ({
  id: 1,
  key: KEY,
  type: "page",
  slug: "home",
  payload: { hero: slides, extra: extraSlides },
  isDraft: true,
  publishedAt: null,
  draftUpdatedAt: null,
  previousSlugs: [],
  retiredAt: null,
  version,
  scheduledAt: null,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, location.href);
      const route = `${init.method ?? "GET"} ${url.pathname}`;
      if (route === "GET /api/content/documents") {
        return json({
          documents: {
            [KEY]: {
              key: KEY,
              type: "page",
              version,
              isDraft: true,
              draftUpdatedAt: null,
              publishedAt: null,
              access: { edit: true, publish: true },
            },
            ...(lockedListed
              ? {
                  [LOCKED]: {
                    key: LOCKED,
                    type: "page",
                    version: 1,
                    isDraft: false,
                    draftUpdatedAt: null,
                    publishedAt: null,
                    access: { edit: false, publish: false },
                  },
                }
              : {}),
            ...(outerListed
              ? {
                  [OUTER]: {
                    key: OUTER,
                    type: "page",
                    version: 1,
                    isDraft: false,
                    draftUpdatedAt: null,
                    publishedAt: null,
                    access: { edit: true, publish: true },
                  },
                }
              : {}),
          },
        });
      }
      if (route === "GET /api/content/document")
        return json({ document: wireDocument(), published: { state: "none" } });
      if (route === "POST /api/content/array") {
        await arrayGate;
        const body = JSON.parse(String(init.body)) as { op: ArrayOp; path: string };
        arrayCalls.push({ op: body.op });
        const next = applyArrayOp({ hero: slides, extra: extraSlides }, parsePath(body.path), body.op) as {
          hero: Slide[];
          extra: Slide[];
        };
        slides = next.hero;
        extraSlides = next.extra;
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route === "POST /api/content/publish-check") return json(checkAnswer);
      if (route === "POST /api/content/field") {
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route.startsWith("GET ") && !url.pathname.startsWith("/api/")) {
        return new Response(`<!doctype html><html><body><main id="page">${pageHtml()}</main></body></html>`);
      }
      return json({ error: { code: "not_found", message: "none" } }, 404);
    }),
  );
}

async function settle(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

// ---------- The browser parts happy-dom lacks: an IntersectionObserver that reports, and the bar's media query ----------

/** How much of each element is on screen (0 to 1), as the fake observer reports it: all of it by default. */
let onScreen: WeakMap<Element, number>;
const observers: FakeObserver[] = [];
class FakeObserver {
  readonly targets = new Set<Element>();
  disconnected = false;
  constructor(readonly callback: IntersectionObserverCallback) {
    observers.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
    // A real observer reports a new target after the next frame, never inside `observe`.
    setTimeout(() => this.report(target), 0);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    this.disconnected = true;
  }
  takeRecords() {
    return [];
  }
  /** A 500px list in an 800px window, `fraction` of it visible. */
  report(target: Element) {
    if (!this.targets.has(target)) return;
    const fraction = onScreen.get(target) ?? 1;
    const entry = {
      target,
      intersectionRect: { height: 500 * fraction },
      boundingClientRect: { height: 500 },
      rootBounds: { height: 800 },
      intersectionRatio: fraction,
      isIntersecting: fraction > 0,
    };
    this.callback([entry as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}
/** Scrolls `node` so `fraction` of it is on screen: the observer reports it. */
async function scrollTo(node: Element, fraction: number): Promise<void> {
  onScreen.set(node, fraction);
  for (const observer of observers) observer.report(node);
  await settle();
}

/** The bar's breakpoint (B23), `(max-width: 40em)`: the phone's layout while true. */
let compact: boolean;
const mediaListeners = new Set<(event: { matches: boolean }) => void>();
async function setCompact(on: boolean): Promise<void> {
  compact = on;
  for (const listener of mediaListeners) listener({ matches: on });
  await settle();
}

async function mount(extra: EditorOptions = {}): Promise<void> {
  handle = mountEditor({
    lists: {
      [LIST]: { newItem: () => ({ title: "New slide", caption: "" }) },
      [EXTRA]: { newItem: () => ({ title: "New quote", caption: "" }) },
    },
    ...extra,
  });
  await handle.ready;
  await settle();
}

const list = () => document.querySelector<HTMLElement>(`[data-edit-list="${LIST}"]`) as HTMLElement;
const extraList = () => document.querySelector<HTMLElement>(`[data-edit-list="${EXTRA}"]`) as HTMLElement;
const items = () => [...list().querySelectorAll<HTMLElement>("[data-edit-item]")];
const bar = () => document.querySelector<HTMLElement>(".cms-bar") as HTMLElement;
/** The row in the editing bar: the slide index (B1). */
const row = () => bar().querySelector<HTMLElement>(":scope > .cms-list__index") as HTMLElement;
const toolbar = () => row().querySelector<HTMLElement>(':scope > [role="toolbar"]') as HTMLElement;
const chips = () => [...row().querySelectorAll<HTMLButtonElement>(".cms-list__chip")];
const chipNames = () => chips().map((chip) => chip.textContent);
const current = () => chips().findIndex((chip) => chip.getAttribute("aria-current") === "true");
const tool = (action: string) =>
  row().querySelector<HTMLButtonElement>(`[data-action="${action}"]`) as HTMLButtonElement;
const addButton = () => row().querySelector<HTMLButtonElement>(".cms-list__add-button") as HTMLButtonElement;
const more = () => row().querySelector<HTMLButtonElement>(".cms-list__more");
const close = () => row().querySelector<HTMLButtonElement>(".cms-list__close") as HTMLButtonElement;
const frameOf = (node: HTMLElement) => node.querySelector<HTMLElement>(":scope > .cms-list__frame") as HTMLElement;
const skipOf = (node: HTMLElement) => node.querySelector<HTMLElement>(":scope > [data-skip]");
const liveText = () => document.querySelector(".cms-live")?.textContent ?? "";
const currentItems = () => items().filter((item) => item.classList.contains("cms-item--current"));
const press = (node: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  node.dispatchEvent(event);
  return event;
};
const clickDone = () =>
  [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
    .find((node) => node.textContent === "Done")
    ?.click();
const clickEdit = async () => {
  document.querySelector<HTMLButtonElement>(".cms-enter")?.click();
  await settle();
};
/** A pointer event happy-dom can carry the fields of. */
const pointer = (type: string, init: Record<string, unknown>) => {
  const event = new Event(type, { bubbles: true }) as Event & Record<string, unknown>;
  Object.assign(event, init);
  return event;
};

/**
 * Moves focus from `from` to `to` as a browser does (review round 7 finding 1): `focusout` fires with focus already off
 * `from` (activeElement is the body) and `relatedTarget` naming `to`, and the microtasks it queued run before `focusin`
 * (a checkpoint after each listener of a user-driven event). happy-dom runs both events in one call, so the gap is
 * staged by hand. Returns whether the row was hidden in the gap.
 */
async function moveFocusLikeABrowser(from: HTMLElement, to: HTMLElement): Promise<boolean> {
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  from.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
  for (let round = 0; round < 5; round += 1) await Promise.resolve();
  const between = row().hasAttribute("hidden");
  active.mockRestore();
  to.focus();
  await settle();
  return between;
}

/**
 * A browser blurs a focused node when it (or an ancestor) is moved in the DOM (focus fixup); happy-dom keeps focus
 * (review round 7 finding 3). Until the returned undo runs, every append or insert of a connected node holding focus
 * blurs it first.
 */
function blurOnMove(): () => void {
  const blurIfMoving = (nodes: readonly unknown[]) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    if (nodes.some((node) => node instanceof Node && node.isConnected && node.contains(active))) active.blur();
  };
  const element = Element.prototype;
  const node = Node.prototype;
  const { append, prepend } = element;
  const { appendChild, insertBefore } = node;
  element.append = function (this: Element, ...nodes: (Node | string)[]) {
    blurIfMoving(nodes);
    append.apply(this, nodes);
  };
  element.prepend = function (this: Element, ...nodes: (Node | string)[]) {
    blurIfMoving(nodes);
    prepend.apply(this, nodes);
  };
  node.appendChild = function <T extends Node>(this: Node, child: T): T {
    blurIfMoving([child]);
    return appendChild.call(this, child) as T;
  };
  node.insertBefore = function <T extends Node>(this: Node, child: T, before: Node | null): T {
    blurIfMoving([child]);
    return insertBefore.call(this, child, before) as T;
  };
  return () => {
    Object.assign(element, { append, prepend });
    Object.assign(node, { appendChild, insertBefore });
  };
}

/** A ResizeObserver that records what it watches and can be fired by hand (happy-dom's never reports). */
interface ResizeRecord {
  observed: Element[];
  disconnected: boolean;
  fire(): void;
}
function captureResizeObservers(): ResizeRecord[] {
  const records: ResizeRecord[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      record: ResizeRecord;
      constructor(callback: ResizeObserverCallback) {
        this.record = {
          observed: [],
          disconnected: false,
          fire: () => callback([], this as unknown as ResizeObserver),
        };
        records.push(this.record);
      }
      observe(node: Element) {
        this.record.observed.push(node);
      }
      unobserve() {}
      disconnect() {
        this.record.disconnected = true;
      }
    },
  );
  return records;
}

beforeEach(() => {
  slides = ["Salt flats", "Harbour", "Kiln room", "Market", "Lisbon"].map((title, index) => ({
    _key: `s${index + 1}`,
    title,
    caption: `Caption ${index + 1}`,
  }));
  extraSlides = ["Quote one", "Quote two"].map((title, index) => ({
    _key: `q${index + 1}`,
    title,
    caption: `Said ${index + 1}`,
  }));
  version = 4;
  listAttrs = {
    label: "Slides",
    noun: "slide",
    plural: "slides",
    itemLabel: "title",
    max: 8,
    duplicate: true,
    layout: "stack",
  };
  arrayCalls = [];
  arrayGate = undefined;
  checkAnswer = { ready: true };
  lockedListed = false;
  outerListed = false;
  pageHtml = () => render();
  sessionStorage.clear();
  document.body.innerHTML = `<main id="page">${render()}</main>`;
  installFetch();
  onScreen = new WeakMap();
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  compact = false;
  mediaListeners.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === "(max-width: 40em)" && compact;
    },
    media: query,
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
      if (query === "(max-width: 40em)") mediaListeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
      mediaListeners.delete(listener),
  }));
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a stacked list while editing (R1, P6, B1, B5)", () => {
  test("B1: the index is a row in the editing bar; the host list gets only the frame and the skip button", async () => {
    await mount();
    expect(list().classList.contains("cms-list--stack")).toBe(true);
    expect(list().querySelector(".cms-list__index, .cms-list__chip")).toBeNull();
    expect([...list().querySelectorAll(":scope > .cms-root")].map((node) => node.className)).toEqual([
      "cms-root cms-list__frame",
      "cms-root",
    ]);
    expect(skipOf(list())).toBe(list().lastElementChild);
    expect(bar().firstElementChild).toBe(row());
    expect(row().hidden).toBe(false);
    expect(items().every((item) => item.classList.contains("cms-item"))).toBe(true);
    expect(currentItems()).toEqual([items()[0]]);
  });

  test("adds no per-item tools, bands or separators", async () => {
    await mount();
    expect(list().querySelector(".cms-item__tools, .cms-item__band, .cms-item__sep, .cms-list__add")).toBeNull();
  });

  test("a chip per item with its number and name, aria-current on the current chip only, never on the host's items", async () => {
    await mount();
    expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room", "4Market", "5Lisbon"]);
    expect(current()).toBe(0);
    expect(items().some((item) => item.hasAttribute("aria-current"))).toBe(false);
  });

  test("the tag sits inside the frame (B5)", async () => {
    await mount();
    expect(frameOf(list()).querySelector(".cms-list__tag")?.textContent).toBe("Slides · 5 of 8");
  });

  test("B13: the row is one toolbar named by the list's label, starting with the label; the tools are named for the current item", async () => {
    await mount();
    expect(toolbar().getAttribute("aria-label")).toBe("Slides");
    expect(toolbar().firstElementChild?.textContent).toBe("Slides");
    expect(toolbar().firstElementChild?.hasAttribute("data-list-label")).toBe(true);
    expect(row().querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Salt flats, 1 of 5: actions");
    expect(tool("up").getAttribute("aria-disabled")).toBe("true");
    expect(tool("down").getAttribute("aria-label")).toBe("Move later");
  });

  test("code review round 5 finding 1: every child the chrome adds to a host `ul` is a plain `li` (axe `list`)", async () => {
    await mount();
    for (const child of list().children) {
      expect(child.tagName).toBe("LI");
      expect(child.getAttribute("role")).toBeNull();
    }
    expect(toolbar().querySelectorAll("button")).toHaveLength(row().querySelectorAll("button").length);
    expect(toolbar().querySelectorAll('button[tabindex="0"]')).toHaveLength(1);
  });

  test("Edit starts on the item holding focus, else the first (Q2)", async () => {
    const focus = items()[3]?.querySelector<HTMLElement>("h2");
    focus?.setAttribute("tabindex", "0");
    focus?.focus();
    await mount();
    expect(current()).toBe(3);
  });

  test("a stacked list with no keys gets the frame and the row, and no tools, Add or drag (P2)", async () => {
    slides = slides.map(({ title, caption }) => ({ title, caption }));
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    expect(chips()).toHaveLength(5);
    expect(row().querySelector("[data-action]:not([hidden]), .cms-list__add-button:not([hidden])")).toBeNull();
  });

  test("order data has no Earlier or Later, and no chip drag (P3)", async () => {
    listAttrs = { ...listAttrs, order: "data" };
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    expect(tool("up").hidden).toBe(true);
    expect(tool("down").hidden).toBe(true);
    expect(tool("remove").hidden).toBe(false);
  });
});

describe("Done and destroy (P24, B9, B17)", () => {
  test("destroy leaves the page as it was, and the row goes with the bar", async () => {
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    handle?.destroy();
    handle = undefined;
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
    expect(document.querySelector(".cms-list__index")).toBeNull();
  });

  test("Done leaves the page as it was, a class attribute the host never had included", async () => {
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    clickDone();
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
    expect(list().hasAttribute("class")).toBe(false);
  });

  test("B17: Done empties the row (chips, Tab stop, ring) and lets the observer go; the bar is hidden, not removed", async () => {
    await mount();
    const node = row();
    expect(frameOf(list()).hasAttribute("data-chosen")).toBe(true);
    clickDone();
    expect(bar().hidden).toBe(true);
    expect(row()).toBe(node);
    expect(node.hidden).toBe(true);
    expect(node.querySelectorAll(".cms-list__chip")).toHaveLength(0);
    expect(node.querySelectorAll('[tabindex="0"]')).toHaveLength(0);
    expect(observers.every((observer) => observer.disconnected || observer.targets.size === 0)).toBe(true);
  });

  test("B9: the next Edit refills the same row, afresh on the first item", async () => {
    await mount();
    const node = row();
    chips()[2]?.click();
    expect(current()).toBe(2);
    clickDone();
    await clickEdit();
    expect(row()).toBe(node);
    expect(node.hidden).toBe(false);
    expect(current()).toBe(0);
  });
});

describe("which list the row shows, and when (B2, B3, B12, B19, B20, B23, D9)", () => {
  test("B3: the row shows a list once a quarter of it is on screen, and leaves under a tenth", async () => {
    onScreen = new WeakMap([[list(), 0.2]]);
    await mount();
    expect(row().hidden).toBe(true);
    await scrollTo(list(), 0.3);
    expect(row().hidden).toBe(false);
    expect(chips()).toHaveLength(5);
    await scrollTo(list(), 0.15);
    expect(row().hidden).toBe(false);
    await scrollTo(list(), 0.05);
    expect(row().hidden).toBe(true);
    expect(frameOf(list()).hasAttribute("data-chosen")).toBe(false);
  });

  test("B3: focus inside the list shows the row however little of it is on screen", async () => {
    onScreen = new WeakMap([[list(), 0]]);
    await mount();
    expect(row().hidden).toBe(true);
    items()[0]?.querySelector<HTMLElement>("h2")?.focus();
    await settle();
    expect(row().hidden).toBe(false);
  });

  test("B2, B20: two stacked lists: the row shows the one engaged, rings its frame, and a press in the other switches", async () => {
    pageHtml = () => `${render()}${renderExtra()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    await mount();
    // Nothing engaged, both whole on screen: the first in page order.
    expect(toolbar().getAttribute("aria-label")).toBe("Slides");
    expect(frameOf(list()).hasAttribute("data-chosen")).toBe(true);
    expect(frameOf(extraList()).hasAttribute("data-chosen")).toBe(false);
    extraList()
      .querySelector("li")
      ?.dispatchEvent(pointer("pointerdown", { pointerType: "mouse", button: 0 }));
    await settle();
    expect(toolbar().getAttribute("aria-label")).toBe("Quotes");
    expect(chipNames()).toEqual(["1Quote one", "2Quote two"]);
    expect(frameOf(list()).hasAttribute("data-chosen")).toBe(false);
    expect(frameOf(extraList()).hasAttribute("data-chosen")).toBe(true);
    // Sticky: the first list scrolled more on screen doesn't take the row back; a focus in it does.
    await scrollTo(extraList(), 0.5);
    expect(toolbar().getAttribute("aria-label")).toBe("Quotes");
    items()[1]?.querySelector<HTMLElement>("h2")?.focus();
    await settle();
    expect(toolbar().getAttribute("aria-label")).toBe("Slides");
  });

  test("D9: a second copy declaring stack is left undressed, with one warning per list per mount", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    pageHtml = () => `${render()}${render()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    const copies = () => [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)];
    const undressed = () => {
      const second = copies()[1] as HTMLElement;
      expect(second.className).toBe("");
      expect(second.querySelector(".cms-root")).toBeNull();
      expect(second.querySelectorAll("[data-edit-item][class]")).toHaveLength(0);
    };
    const warnings = () => warn.mock.calls.filter((call) => String(call[0]).includes("more than once")).length;
    await mount();
    expect(copies()[0]?.classList.contains("cms-list--stack")).toBe(true);
    undressed();
    expect(warnings()).toBe(1);
    // A write swaps both copies: the second comes back undressed, with no second warning.
    tool("down").click();
    await settle();
    expect(arrayCalls).toHaveLength(1);
    undressed();
    clickDone();
    await clickEdit();
    undressed();
    expect(warnings()).toBe(1);
    // The one dressed copy is the one the observer reads.
    const live = observers.filter((observer) => !observer.disconnected);
    expect(live.flatMap((observer) => [...observer.targets])).toEqual([copies()[0]]);
  });

  test("B12: on the phone the row hides while a text field has focus, and comes back when it loses it", async () => {
    compact = true;
    await mount();
    expect(row().hidden).toBe(false);
    const field = document.createElement("input");
    items()[0]?.append(field);
    field.focus();
    await settle();
    expect(row().hidden).toBe(true);
    field.blur();
    await settle();
    expect(row().hidden).toBe(false);
    field.remove();
  });

  test("review round 7 finding 1, B12: moving focus between two text fields on the phone never shows the row in between", async () => {
    compact = true;
    await mount();
    const [first, second] = [document.createElement("input"), document.createElement("input")];
    items()[0]?.append(first, second);
    first.focus();
    await settle();
    expect(row().hidden).toBe(true);
    const between = await moveFocusLikeABrowser(first, second);
    expect(between, "the row while focus sits on the body between focusout and focusin").toBe(true);
    expect(row().hidden).toBe(true);
    first.remove();
    second.remove();
  });

  test("review round 7 finding 1, B3: a list held only by focus keeps its row while focus moves between its fields", async () => {
    onScreen = new WeakMap([[list(), 0]]);
    await mount();
    const [first, second] = [items()[0]?.querySelector<HTMLElement>("h2"), items()[0]?.querySelector<HTMLElement>("p")];
    first?.focus();
    await settle();
    expect(row().hidden).toBe(false);
    const between = await moveFocusLikeABrowser(first as HTMLElement, second as HTMLElement);
    expect(between, "the row while focus sits on the body between focusout and focusin").toBe(false);
    expect(row().hidden).toBe(false);
  });

  test("review round 7 finding 1: focus leaving to nowhere (a focusout with no relatedTarget) still syncs the row", async () => {
    onScreen = new WeakMap([[list(), 0]]);
    await mount();
    items()[0]?.querySelector<HTMLElement>("h2")?.focus();
    await settle();
    expect(row().hidden).toBe(false);
    // Safari: a click on a non-focusable area blurs with no relatedTarget and no focusin after.
    (document.activeElement as HTMLElement).blur();
    await settle();
    expect(row().hidden).toBe(true);
  });

  test("B23: hiding the row closes the phone's tools", async () => {
    compact = true;
    await mount();
    more()?.click();
    expect(row().hasAttribute("data-tools-open")).toBe(true);
    // Focus in the row is focus in its list (B3): it leaves the row before the list scrolls away.
    (document.activeElement as HTMLElement).blur();
    await scrollTo(list(), 0);
    expect(row().hidden).toBe(true);
    await scrollTo(list(), 1);
    expect(row().hidden).toBe(false);
    expect(row().hasAttribute("data-tools-open")).toBe(false);
  });

  test("B23: compact comes from the bar's breakpoint, and a flip closes the phone's tools (D1)", async () => {
    await mount();
    expect(row().hasAttribute("data-compact")).toBe(false);
    await setCompact(true);
    expect(row().hasAttribute("data-compact")).toBe(true);
    more()?.click();
    expect(row().hasAttribute("data-tools-open")).toBe(true);
    await setCompact(false);
    expect(row().hasAttribute("data-tools-open")).toBe(false);
    expect(more()?.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("choosing an item", () => {
  test("a chip shows its item: the class and aria-current move, and the switch is announced (P28)", async () => {
    await mount();
    chips()[2]?.click();
    expect(currentItems()).toEqual([items()[2]]);
    expect(current()).toBe(2);
    await settle();
    expect(liveText()).toBe("Kiln room, 3 of 5");
  });

  test("the tools follow the current item: Earlier is live from the second item on", async () => {
    await mount();
    chips()[1]?.click();
    expect(tool("up").hasAttribute("aria-disabled")).toBe(false);
    expect(row().querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Harbour, 2 of 5: actions");
  });

  test("a field of a hidden item opened by the editor shows its item first (P17)", async () => {
    await mount();
    items()[3]?.querySelector<HTMLElement>("h2")?.click();
    expect(current()).toBe(3);
  });

  test("code review round 3 finding 3, P17: Go to field shows the item of the field readiness focuses", async () => {
    checkAnswer = {
      ready: false,
      issues: [{ path: ["hero", 1, "caption"], field: "hero[_key=s2].caption", message: "Write a caption" }],
    };
    await mount();
    const title = list().querySelector<HTMLElement>("h2") as HTMLElement;
    title.click();
    title.textContent = "Salt flats at dawn";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Publish" && !button.closest("[hidden]"))
      ?.click();
    await settle();
    const goTo = document.querySelector<HTMLButtonElement>(
      '.cms-sheet button[aria-label="Go to field: Write a caption"]',
    );
    expect(goTo).not.toBeNull();
    goTo?.click();
    await settle();
    const caption = list().querySelector<HTMLElement>('[data-edit-field="pages/home:hero[_key=s2].caption"]');
    expect(document.activeElement).toBe(caption);
    expect(currentItems()).toEqual([items()[1]]);
  });

  test("a switch closes the open widget of the old item the way an outside click does (P18)", async () => {
    await mount();
    const title = items()[0]?.querySelector<HTMLElement>("h2") as HTMLElement;
    title.click();
    expect(title.classList.contains("cms-field--editing")).toBe(true);
    chips()[1]?.click();
    expect(title.classList.contains("cms-field--editing")).toBe(false);
  });

  test("Enter on the current chip focuses its first field; Enter on another chip only shows it (Q11)", async () => {
    await mount();
    press(chips()[1] as HTMLButtonElement, "Enter");
    expect(document.activeElement).not.toBe(items()[1]?.querySelector("h2"));
    press(chips()[0] as HTMLButtonElement, "Enter");
    expect(document.activeElement).toBe(items()[0]?.querySelector("h2"));
  });
});

describe("writes: the row is refreshed, never rebuilt (B1, B14, B15, B16, F4)", () => {
  test("B1: Later moves the item, it stays current, and the pressed button is the same node, still focused", async () => {
    await mount();
    const node = row();
    chips()[1]?.click();
    const later = tool("down");
    later.focus();
    later.click();
    await settle();
    expect(arrayCalls.map((call) => call.op)).toEqual([{ kind: "move", from: 1, to: 2 }]);
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Harbour", "4Market", "5Lisbon"]);
    expect(current()).toBe(2);
    expect(currentItems()).toEqual([items()[2]]);
    expect(row()).toBe(node);
    expect(tool("down")).toBe(later);
    expect(document.activeElement).toBe(later);
  });

  test("B1: a chip the swap keeps is the same node: a focused chip keeps its focus", async () => {
    await mount();
    const kiln = chips()[2] as HTMLButtonElement;
    kiln.focus();
    tool("down").click();
    await settle();
    expect(chips()[2]).toBe(kiln);
    expect(document.activeElement).toBe(kiln);
  });

  test("B15: at the end the pressed tool keeps focus, inert: focus moves only off a button the row takes away", async () => {
    await mount();
    chips()[3]?.click();
    tool("down").focus();
    tool("down").click();
    await settle();
    expect(current()).toBe(4);
    expect(tool("down").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(tool("down"));
  });

  test("B14: Add pressed in the row: focus in the row is free for its list, so the new item becomes current", async () => {
    await mount();
    addButton().focus();
    addButton().click();
    await settle();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(5);
  });

  test("Add: the editor chose another chip while it was on its way, so current stays on their choice (F4)", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().click();
    await settle();
    chips()[1]?.focus();
    chips()[1]?.click();
    release();
    await settle();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(1);
    expect(document.activeElement).toBe(chips()[1]);
  });

  test("Add at the list's max is refused with its reason, nothing written", async () => {
    listAttrs = { ...listAttrs, max: 5 };
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    expect(addButton().getAttribute("aria-disabled")).toBe("true");
    addButton().click();
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(liveText()).toContain("5");
  });

  test("code review round 4 finding 1, F4: an Add pressed before Done and landing after the next Edit doesn't take the item", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().click();
    await settle();
    clickDone();
    await clickEdit();
    expect(current()).toBe(0);
    release();
    await settle();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(0);
  });

  test("F4: a write landing after Done, while not editing, dresses nothing and leaves the next Edit on the first item", async () => {
    await mount();
    chips()[2]?.click();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().click();
    await settle();
    clickDone();
    release();
    await settle();
    expect(list().querySelector(".cms-root")).toBeNull();
    expect(list().hasAttribute("class")).toBe(false);
    expect(items().some((item) => item.hasAttribute("class"))).toBe(false);
    expect(row().querySelectorAll(".cms-list__chip")).toHaveLength(0);
    await clickEdit();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(0);
  });

  test("Duplicate: the copy becomes current", async () => {
    await mount();
    chips()[1]?.click();
    tool("duplicate").click();
    await settle();
    expect(current()).toBe(2);
    expect(chipNames()[2]).toBe("3Harbour");
  });

  test("D8: Remove of the current item: the next one is current, the row has no Undo, and the announcement says where Undo is", async () => {
    await mount();
    chips()[1]?.click();
    tool("remove").click();
    await settle();
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Market", "4Lisbon"]);
    expect(current()).toBe(1);
    expect(row().querySelector(".cms-list__undo")).toBeNull();
    expect(liveText()).toContain("Harbour removed. 4 left. Undo: press Ctrl+Z, or use Undo in the notice.");
  });

  test.each([
    ["the page", false],
    ["an options.root host, the chrome outside it", true],
  ])("D8: Ctrl+Z with focus still in the row undoes the list the row shows (%s)", async (_name, scoped) => {
    await mount(scoped ? { root: document.querySelector<HTMLElement>("#page") as HTMLElement } : {});
    chips()[1]?.click();
    tool("remove").focus();
    tool("remove").click();
    await settle();
    expect(chipNames()[1]).toBe("2Kiln room");
    const focused = document.activeElement as HTMLElement;
    expect(row().contains(focused)).toBe(true);
    expect(press(focused, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    await settle();
    expect(chipNames()[1]).toBe("2Harbour");
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["remove", "insert"]);
  });

  test("D8, B15: the last item removed from a list with no Add leaves the row no button: focus goes to the bar's first action", async () => {
    slides = slides.slice(0, 1);
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount({ lists: {} });
    tool("remove").focus();
    tool("remove").click();
    await settle();
    expect(chips()).toHaveLength(0);
    expect(skipOf(list())).toBeNull();
    expect(bar().querySelector(".cms-bar__actions")?.contains(document.activeElement)).toBe(true);
  });

  test("B15: a list undressed with focus in its row: the row hides and focus goes to the bar's first action", async () => {
    await mount();
    chips()[0]?.focus();
    // The list leaves the page (a host's own script, or a swap that brings none back): the row has nothing left.
    list().remove();
    await handle?.api.refresh();
    await settle();
    expect(row().hidden).toBe(true);
    expect(bar().querySelector(".cms-bar__actions")?.contains(document.activeElement)).toBe(true);
  });

  test("B16: a dress of the list a chip drag runs in cancels the drag and says the list is busy", async () => {
    await mount();
    const set = chips()[3]?.parentElement as HTMLElement;
    chips()[3]?.dispatchEvent(
      pointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
    );
    document.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 300, clientY: 0 }));
    expect(set.hasAttribute("data-dragging")).toBe(true);
    // A refresh dresses the list again while the pointer is still down.
    await handle?.api.refresh();
    await settle();
    expect(row().querySelector("[data-dragging]")).toBeNull();
    expect(liveText()).toContain("Updating the list");
    document.dispatchEvent(pointer("pointerup", { pointerId: 1, clientX: 300, clientY: 0 }));
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room", "4Market", "5Lisbon"]);
  });

  test("a refused write puts the order back and current stays on its key (P22)", async () => {
    await mount();
    chips()[1]?.click();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
      new URL(input, location.href).pathname === "/api/content/array"
        ? json({ error: { code: "internal", message: "down" } }, 500)
        : real(input, init),
    );
    tool("down").click();
    await settle();
    expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room", "4Market", "5Lisbon"]);
    expect(current()).toBe(1);
  });

  test("a write that lands after destroy() writes content only and shows no chrome", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    tool("down").click();
    await settle();
    handle?.destroy();
    handle = undefined;
    release();
    await settle();
    expect(document.querySelector(".cms-root")).toBeNull();
    expect(list().hasAttribute("class")).toBe(false);
  });
});

describe("keyboard (Q11, B4, B21, B22)", () => {
  test("the row is one Tab stop, on the current chip", async () => {
    await mount();
    const stops = () => [...row().querySelectorAll<HTMLButtonElement>("button")].filter((node) => node.tabIndex === 0);
    expect(stops()).toEqual([chips()[0]]);
    chips()[2]?.click();
    expect(stops()).toEqual([chips()[0]]);
  });

  test("arrows move between the buttons, Home and End go to the ends, and the Tab stop follows focus", async () => {
    await mount();
    chips()[0]?.focus();
    press(chips()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(chips()[1]);
    expect(chips()[1]?.tabIndex).toBe(0);
    expect(chips()[0]?.tabIndex).toBe(-1);
    press(chips()[1] as HTMLElement, "End");
    expect(document.activeElement).toBe(tool("remove"));
    press(tool("remove"), "Home");
    expect(document.activeElement).toBe(chips()[0]);
    press(chips()[0] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(chips()[0]);
  });

  test("in RTL the arrows are mirrored", async () => {
    await mount();
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          direction: "rtl",
          display: "block",
          position: "static",
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
    chips()[0]?.focus();
    press(chips()[0] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(chips()[1]);
  });

  test("B21: the skip button is a plain li, the list's last child, named for the list's noun and drawn in the frame's box", async () => {
    await mount();
    const skip = skipOf(list()) as HTMLElement;
    expect(skip.tagName).toBe("LI");
    expect(skip.getAttribute("role")).toBeNull();
    expect(skip.classList.contains("cms-root")).toBe(true);
    expect(skip.querySelector("button")?.textContent).toBe("Go to slide index");
    expect(list().lastElementChild).toBe(skip);
  });

  test("B4, B22: Enter on the skip button goes to the current chip; Escape returns to the field it came from", async () => {
    await mount();
    chips()[2]?.click();
    const caption = items()[2]?.querySelector<HTMLElement>("p") as HTMLElement;
    caption.focus();
    await settle();
    const skip = skipOf(list())?.querySelector("button") as HTMLButtonElement;
    skip.focus();
    // The focus Tab makes, from the caption: happy-dom's own focus() carries no relatedTarget.
    skip.dispatchEvent(new FocusEvent("focus", { relatedTarget: caption }));
    skip.click();
    await settle();
    expect(document.activeElement).toBe(chips()[2]);
    press(chips()[2] as HTMLButtonElement, "Escape");
    expect(document.activeElement).toBe(caption);
  });

  test("B22: Escape closes the phone's tools first; with the field's item no longer current, it goes to the current item's first field", async () => {
    compact = true;
    await mount();
    const caption = items()[0]?.querySelector<HTMLElement>("p") as HTMLElement;
    caption.focus();
    await settle();
    const skip = skipOf(list())?.querySelector("button") as HTMLButtonElement;
    skip.focus();
    // The focus Tab makes, from the caption: happy-dom's own focus() carries no relatedTarget.
    skip.dispatchEvent(new FocusEvent("focus", { relatedTarget: caption }));
    skip.click();
    await settle();
    more()?.click();
    expect(row().hasAttribute("data-tools-open")).toBe(true);
    press(tool("down"), "Escape");
    expect(row().hasAttribute("data-tools-open")).toBe(false);
    expect(document.activeElement).toBe(more());
    // Another item is chosen in the row: the caption's item is no longer current.
    chips()[1]?.focus();
    chips()[1]?.click();
    expect(current()).toBe(1);
    press(chips()[1] as HTMLButtonElement, "Escape");
    expect(document.activeElement).toBe(items()[1]?.querySelector("h2"));
  });

  test("B22: focus that entered the row any other way has no return: Escape does nothing", async () => {
    await mount();
    chips()[1]?.focus();
    const escape = press(chips()[1] as HTMLButtonElement, "Escape");
    expect(escape.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(chips()[1]);
  });

  test("B21: no skip button when the row would have no button (an empty list with no Add)", async () => {
    slides = [];
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount({ lists: {} });
    expect(list().classList.contains("cms-list--stack")).toBe(true);
    expect(skipOf(list())).toBeNull();
  });
});

describe("the phone's row: tools replace the chips (Q3, T1)", () => {
  beforeEach(() => {
    compact = true;
  });

  test("the more button opens the tools; Close actions and Escape bring the chips back", async () => {
    await mount();
    expect(row().hasAttribute("data-compact")).toBe(true);
    const button = more() as HTMLButtonElement;
    expect(button.parentElement).toBe(chips()[0]?.parentElement);
    button.click();
    expect(row().hasAttribute("data-tools-open")).toBe(true);
    expect(document.activeElement).toBe(tool("down"));
    expect(close().getAttribute("aria-label")).toBe("Close actions");
    close().click();
    expect(row().hasAttribute("data-tools-open")).toBe(false);
    expect(document.activeElement).toBe(button);
    button.click();
    press(tool("down"), "Escape");
    expect(row().hasAttribute("data-tools-open")).toBe(false);
  });

  test("with the tools open, Close actions is at the start: Home reaches it, End the last tool (T1, Q11)", async () => {
    await mount();
    more()?.click();
    press(tool("down"), "Home");
    expect(document.activeElement).toBe(close());
    press(close(), "ArrowRight");
    expect(document.activeElement).toBe(tool("up"));
    press(tool("up"), "End");
    expect(document.activeElement).toBe(tool("remove"));
  });

  test("review round 7 finding 3: More focused when the item under it changes moves with its chip and keeps focus", async () => {
    await mount();
    more()?.click();
    tool("remove").focus();
    tool("remove").click();
    await settle();
    close().click();
    expect(document.activeElement).toBe(more());
    expect(more()?.closest(".cms-list__chipset")?.getAttribute("data-id")).toBe("s2");
    // Ctrl+Z on More (D8), the write held: the restored item becomes current (B14) and More moves into its chip's set.
    let release = () => undefined as void;
    arrayGate = new Promise<void>((resolve) => (release = resolve));
    press(more() as HTMLButtonElement, "z", { ctrlKey: true });
    const restore = blurOnMove();
    try {
      release();
      await settle();
      expect(more()?.closest(".cms-list__chipset")?.getAttribute("data-id")).toBe("s1");
      expect(document.activeElement).toBe(more());
    } finally {
      restore();
    }
  });

  test("B24, D1: the tools stay open through the re-dress a write causes, Earlier three times, focus on the tool", async () => {
    await mount();
    chips()[3]?.click();
    more()?.click();
    for (const expected of [2, 1, 0]) {
      tool("up").focus();
      tool("up").click();
      await settle();
      expect(current()).toBe(expected);
      expect(row().hasAttribute("data-tools-open")).toBe(true);
      expect(more()?.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(tool("up"));
    }
  });

  test.each(["touch", "pen"])(
    "D5, Q5: a %s press on a chip that moves is no chip drag (only a mouse drags)",
    async (kind) => {
      await mount();
      const set = chips()[1]?.parentElement as HTMLElement;
      chips()[1]?.dispatchEvent(
        pointer("pointerdown", { pointerType: kind, button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
      );
      document.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 300, clientY: 0 }));
      expect(set.hasAttribute("data-dragging")).toBe(false);
      document.dispatchEvent(pointer("pointerup", { pointerId: 1, clientX: 300, clientY: 0 }));
      await settle();
      expect(arrayCalls).toEqual([]);
      expect(chipNames()[1]).toBe("2Harbour");
    },
  );
});

describe("what the shell owns, and gives back (bounds)", () => {
  test("B10: one ResizeObserver on the list, released by Done; no scroll listener: the frame scrolls with the page", async () => {
    const resize = captureResizeObservers();
    const added = vi.spyOn(document, "addEventListener");
    const addedOnWindow = vi.spyOn(window, "addEventListener");
    await mount();
    const scroll = (calls: unknown[][]) => calls.filter((call) => call[0] === "scroll");
    // The document's capture listener was the clamp's; the window's one scroll listener is the badge's (mount), not the stack's.
    expect(scroll(added.mock.calls)).toHaveLength(0);
    expect(scroll(addedOnWindow.mock.calls)).toHaveLength(1);
    const listObservers = resize.filter((entry) => entry.observed.includes(list()));
    expect(listObservers.map((entry) => entry.observed)).toEqual([[list()]]);
    clickDone();
    expect(listObservers.every((entry) => entry.disconnected)).toBe(true);
  });

  test("B10: a stacked list adds no window resize listener: as many as a page with no stacked list", async () => {
    document.body.innerHTML = `<main id="page"><p>No list here</p></main>`;
    const plain = vi.spyOn(window, "addEventListener");
    await mount();
    const without = plain.mock.calls.filter((call) => call[0] === "resize").length;
    handle?.destroy();
    plain.mockClear();
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    expect(plain.mock.calls.filter((call) => call[0] === "resize").length).toBe(without);
  });

  test("B3: one IntersectionObserver for every stacked list, watching each, let go by Done", async () => {
    pageHtml = () => `${render()}${renderExtra()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    await mount();
    const live = observers.filter((observer) => !observer.disconnected);
    expect(live).toHaveLength(1);
    expect([...(live[0]?.targets ?? [])]).toEqual([list(), extraList()]);
    clickDone();
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
    await clickEdit();
    expect(observers.filter((observer) => !observer.disconnected)).toHaveLength(1);
  });

  test("B1: a write's swap observes the swapped-in list and lets the old one go", async () => {
    await mount();
    const before = list();
    tool("down").click();
    await settle();
    const observer = observers.find((entry) => !entry.disconnected) as FakeObserver;
    expect(observer.targets.has(before) && !before.isConnected).toBe(false);
    expect([...observer.targets]).toEqual([list()]);
    expect(row().hidden).toBe(false);
  });

  test("B18: the bar is watched once for the mount, with or without a stacked list: one observer on the bar", async () => {
    document.body.innerHTML = `<main id="page">${render()}${render()}</main>`;
    const resize = captureResizeObservers();
    await mount();
    expect(resize.filter((entry) => entry.observed.includes(bar()))).toHaveLength(1);
    handle?.destroy();
    document.body.innerHTML = `<main id="page"><p>No list here</p></main>`;
    resize.length = 0;
    await mount();
    expect(resize.filter((entry) => entry.observed.includes(bar()) && !entry.disconnected)).toHaveLength(1);
  });

  test("B18: the chrome root carries the bar's height as --cms-bar-h, rewritten when the bar grows with the row", async () => {
    const resize = captureResizeObservers();
    let height = 60;
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("cms-bar"))
        return {
          left: 16,
          top: 0,
          width: 1248,
          height,
          right: 1264,
          bottom: height,
          x: 16,
          y: 0,
          toJSON() {},
        } as DOMRect;
      return real.call(this);
    });
    await mount();
    const root = bar().parentElement as HTMLElement;
    const fire = () => {
      for (const entry of resize) if (entry.observed.includes(bar()) && !entry.disconnected) entry.fire();
    };
    fire();
    expect(root.style.getPropertyValue("--cms-bar-h")).toBe("60px");
    height = 121;
    fire();
    expect(root.style.getPropertyValue("--cms-bar-h")).toBe("121px");
  });
});

describe("console warnings, once per kind per list (P29, F11)", () => {
  test("an unknown layout is ignored with one warning and the list is dressed as a plain list (P1)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    list().setAttribute("data-edit-list-layout", "track");
    await mount();
    expect(list().classList.contains("cms-list--stack")).toBe(false);
    expect(list().querySelector(".cms-item__tools")).not.toBeNull();
    expect(row().hidden).toBe(true);
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("layout"))).toHaveLength(1);
  });

  test("a value list that declares a layout ignores it with the value list's one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const edit = editable(KEY);
    document.body.innerHTML = `<main id="page"><ul${attrs(edit.list("hero", { keyBy: "value", layout: "stack" }))}>${slides
      .map((slide, index) => `<li${attrs(edit.item("hero", slide.title, index))}>${slide.title}</li>`)
      .join("")}</ul></main>`;
    slides = slides.map((slide) => slide.title) as unknown as Slide[];
    await mount({ lists: {} });
    expect(document.querySelector(".cms-list--stack")).toBeNull();
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("ignores layout"))).toHaveLength(1);
  });

  test("a host that hides the current item warns once, however often the editor switches (F11)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const item of items()) item.setAttribute("style", "opacity: 0");
    await mount();
    chips()[1]?.click();
    chips()[2]?.click();
    chips()[1]?.click();
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("hidden by the host"))).toHaveLength(1);
  });

  test("an inert item is a host that hides it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    items()[0]?.setAttribute("inert", "");
    await mount();
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("hidden by the host"))).toHaveLength(1);
  });
});

describe("the frame is the list's own box, inset by CSS (B10, P13)", () => {
  const radiusStyle = (value: string) => {
    const style = document.createElement("style");
    style.textContent = `[data-edit-list] { border-top-left-radius: ${value}; border-top-right-radius: ${value};
      border-bottom-right-radius: ${value}; border-bottom-left-radius: ${value}; }`;
    document.head.append(style);
    return style;
  };
  /** happy-dom lays nothing out: the list gets an 800 × 500 border box, so CSS's radius scale-down leaves 60px alone. */
  const giveBox = () => {
    Object.defineProperty(list(), "offsetWidth", { configurable: true, get: () => 800 });
    Object.defineProperty(list(), "offsetHeight", { configurable: true, get: () => 500 });
  };

  test("B10, P13: the frame and the skip button take 0.3 of the list's own radius; nothing of the window or the bar", async () => {
    const style = radiusStyle("60px");
    giveBox();
    try {
      await mount();
      const frame = frameOf(list());
      const skip = skipOf(list()) as HTMLElement;
      expect(frame.style.getPropertyValue("--cms-stack-round")).toBe("18px");
      expect(skip.style.getPropertyValue("--cms-stack-round")).toBe("18px");
      for (const name of ["left", "top", "width", "height"])
        expect(frame.style.getPropertyValue(`--cms-stack-${name}`)).toBe("");
    } finally {
      style.remove();
    }
  });

  test("B10: a list with no radius: the pad alone insets the frame", async () => {
    await mount();
    expect(frameOf(list()).style.getPropertyValue("--cms-stack-round")).toBe("0px");
  });

  test("B10: no probe: the frame holds only its tag", async () => {
    await mount();
    expect(frameOf(list()).querySelector(".cms-list__probe")).toBeNull();
    expect(frameOf(list()).children).toHaveLength(1);
  });

  test("B10: the list's resize reads its radius again (a percentage radius follows the box)", async () => {
    const resize = captureResizeObservers();
    giveBox();
    await mount();
    const style = radiusStyle("100px");
    try {
      for (const entry of resize) if (entry.observed.includes(list())) entry.fire();
      expect(frameOf(list()).style.getPropertyValue("--cms-stack-round")).toBe("30px");
    } finally {
      style.remove();
    }
  });

  test("no inline style but custom properties (CSP), in the host list and in the row", async () => {
    await mount();
    const styled = [...document.querySelectorAll<HTMLElement>("[style]")].filter(
      (node) => list().contains(node) || row().contains(node),
    );
    expect(styled.length).toBeGreaterThan(0);
    for (const node of styled) expect(node.getAttribute("style")).toMatch(/^(\s*--[\w-]+:[^;]+;?)+\s*$/);
  });

  test("a frame with no area draws nothing, and is read again when the list resizes (F7)", async () => {
    const resize = captureResizeObservers();
    await mount();
    expect(frameOf(list()).hasAttribute("data-undrawn")).toBe(true);
    const frame = frameOf(list());
    for (const name of ["clientWidth", "clientHeight"])
      Object.defineProperty(frame, name, { configurable: true, get: () => 100 });
    for (const entry of resize) if (entry.observed.includes(list())) entry.fire();
    expect(frame.hasAttribute("data-undrawn")).toBe(false);
    expect(skipOf(list())?.hasAttribute("data-undrawn")).toBe(false);
  });
});

describe("the chips' scroll and fade (Q7, D1, D3)", () => {
  const box = (l: number, t: number, w: number, h: number) =>
    ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t, toJSON() {} }) as DOMRect;

  /**
   * The row's rows scroll: each chip 100px wide in a 300px chips' row, the tools' row `tools` px of content in 200.
   * `scrollLeft` is clamped as a browser clamps it. Matched by class.
   */
  function layOutRows(tools = 200): () => void {
    const scrolled = new WeakMap<Element, number>();
    // The phone's open tools take the chips' row out (display: none): it has no box to measure or scroll; a browser
    // keeps its offset for when it comes back.
    const gone = (node: Element) => node.closest(".cms-list__index[data-compact][data-tools-open]") !== null;
    const count = (node: Element) => node.querySelectorAll(".cms-list__chip").length;
    const content = (node: Element): number | undefined =>
      node.classList.contains("cms-list__chips")
        ? count(node) * 100
        : node.classList.contains("cms-list__tools")
          ? tools
          : undefined;
    const width = (node: Element): number | undefined =>
      node.classList.contains("cms-list__chips") ? 300 : node.classList.contains("cms-list__tools") ? 200 : undefined;
    const lookup = (name: string) => {
      for (let proto: object | null = HTMLElement.prototype; proto; proto = Object.getPrototypeOf(proto)) {
        const found = Object.getOwnPropertyDescriptor(proto, name);
        if (found) return found;
      }
      return undefined;
    };
    const own = new Map<string, PropertyDescriptor | undefined>();
    const define = (
      name: string,
      get: (node: HTMLElement) => number | undefined,
      set?: (node: HTMLElement, v: number) => boolean,
    ) => {
      const original = lookup(name);
      own.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get(this: HTMLElement) {
          return get(this) ?? original?.get?.call(this);
        },
        set(this: HTMLElement, value: number) {
          if (!set?.(this, value)) original?.set?.call(this, value);
        },
      });
    };
    const max = (node: HTMLElement) => Math.max((content(node) ?? 0) - (width(node) ?? 0), 0);
    define("clientWidth", width);
    define("scrollWidth", content);
    define(
      "scrollLeft",
      (node) => (content(node) === undefined ? undefined : Math.min(scrolled.get(node) ?? 0, max(node))),
      (node, value) => {
        if (content(node) === undefined) return false;
        if (!(gone(node) && node.classList.contains("cms-list__chips")))
          scrolled.set(node, Math.min(Math.max(value, 0), max(node)));
        return true;
      },
    );
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (gone(this) && this.closest(".cms-list__chips")) return box(0, 0, 0, 0);
      if (this.classList.contains("cms-list__chips")) return box(0, 0, width(this) ?? 0, 40);
      if (this.classList.contains("cms-list__chip")) {
        const chipsRow = this.closest(".cms-list__chips") as HTMLElement;
        const index = [...chipsRow.querySelectorAll(".cms-list__chip")].indexOf(this);
        return box(index * 100 - chipsRow.scrollLeft, 0, 100, 40);
      }
      return real.call(this);
    });
    return () => {
      for (const [name, descriptor] of own) {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
      }
    };
  }
  const chipRow = () => row().querySelector<HTMLElement>(".cms-list__chips") as HTMLElement;

  test("D1, Q7: a switch scrolls the current chip in with the previous one peeking; a write keeps that", async () => {
    const restore = layOutRows();
    try {
      await mount();
      chips()[3]?.click();
      // The fourth chip starts at 300: scrolled so it starts 46px in, the third peeking before it (clamped at 200).
      expect(chipRow().scrollLeft).toBe(200);
      chips()[1]?.click();
      tool("down").click();
      await settle();
      expect(current()).toBe(2);
      expect(chipRow().scrollLeft).toBe(200 - 46);
    } finally {
      restore();
    }
  });

  test("B1, Q7: a refresh that changes nothing leaves the editor's own scroll of the chips", async () => {
    const restore = layOutRows();
    try {
      await mount();
      chipRow().scrollLeft = 120;
      chipRow().dispatchEvent(new Event("scroll"));
      await handle?.api.refresh();
      await settle();
      expect(chipRow().scrollLeft).toBe(120);
    } finally {
      restore();
    }
  });

  test("review round 11: moves made with the phone's tools open, closing them scrolls the current chip in (the chips' row had no box)", async () => {
    compact = true;
    listAttrs = { ...listAttrs, max: 12 };
    slides = Array.from({ length: 10 }, (_, index) => ({
      _key: `s${index + 1}`,
      title: `Slide ${index + 1}`,
      caption: "",
    }));
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    const restore = layOutRows();
    try {
      await mount();
      chips()[4]?.click();
      const inRow = () => {
        const chip = (chips()[current()] as HTMLElement).getBoundingClientRect();
        const box = chipRow().getBoundingClientRect();
        return chip.left >= box.left && chip.right <= box.right;
      };
      expect(inRow()).toBe(true);
      more()?.click();
      for (let step = 0; step < 4; step += 1) {
        tool("down").click();
        await settle();
      }
      close().click();
      expect(current()).toBe(8);
      expect(inRow()).toBe(true);
    } finally {
      restore();
    }
  });

  test("Q7: the chips' row fades at a scrolled edge only", async () => {
    const restore = layOutRows();
    try {
      await mount();
      expect(chipRow().hasAttribute("data-cue-left")).toBe(false);
      expect(chipRow().hasAttribute("data-cue-right")).toBe(true);
      chipRow().scrollLeft = 200;
      chipRow().dispatchEvent(new Event("scroll"));
      expect(chipRow().hasAttribute("data-cue-left")).toBe(true);
      expect(chipRow().hasAttribute("data-cue-right")).toBe(false);
    } finally {
      restore();
    }
  });

  test("D3: the phone's open tools row, when it scrolls, has the chips' fade at its scrolled edges; one that fits has none", async () => {
    compact = true;
    const restore = layOutRows(400);
    try {
      await mount();
      more()?.click();
      const tools = row().querySelector<HTMLElement>(".cms-list__tools") as HTMLElement;
      expect(tools.hasAttribute("data-cue-left")).toBe(false);
      expect(tools.hasAttribute("data-cue-right")).toBe(true);
      tools.scrollLeft = 200;
      tools.dispatchEvent(new Event("scroll"));
      expect(tools.hasAttribute("data-cue-left")).toBe(true);
      expect(tools.hasAttribute("data-cue-right")).toBe(false);
    } finally {
      restore();
    }
  });
});

describe("a chip's name is read again when its label field changes (F9)", () => {
  test("a label field rendered on the page shows in its chip", async () => {
    await mount();
    const title = items()[2]?.querySelector("h2") as HTMLElement;
    title.click();
    title.textContent = "Brick kiln";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(chipNames()[2]).toBe("3Brick kiln");
  });
});

describe("the row's state has one writer (S1 to S7)", () => {
  const buttons = () => [...row().querySelectorAll<HTMLButtonElement>("button")];
  const stops = () => buttons().filter((node) => node.tabIndex === 0);
  const toolsGroup = () => row().querySelector<HTMLElement>('[role="group"]') as HTMLElement;
  /** S2, read from what the row shows: which buttons a Tab stop or an arrow may reach now. */
  const reachable = (node: HTMLButtonElement): boolean => {
    if (!row().contains(node) || node.closest("[hidden]")) return false;
    const isCompact = row().hasAttribute("data-compact");
    const open = row().hasAttribute("data-tools-open");
    const hasCurrent = current() >= 0;
    if (node.classList.contains("cms-list__more")) return isCompact && !open && hasCurrent;
    if (node.classList.contains("cms-list__close")) return isCompact && open;
    if (node.classList.contains("cms-list__tool")) return hasCurrent && (!isCompact || open);
    return !(isCompact && open);
  };
  /** S3 and S1: exactly one Tab stop, reachable, and `aria-expanded` saying what `data-tools-open` says. */
  const expectSound = (label = "") => {
    expect(stops(), `${label}: one Tab stop`).toHaveLength(1);
    expect(reachable(stops()[0] as HTMLButtonElement), `${label}: the Tab stop is reachable`).toBe(true);
    const node = more();
    if (node)
      expect(node.getAttribute("aria-expanded"), `${label}: aria-expanded`).toBe(
        String(row().hasAttribute("data-tools-open")),
      );
  };

  test("finding 1, S3: the Tab stop on a tool moves to the current chip when the row turns compact", async () => {
    await mount();
    tool("down").focus();
    expect(stops()).toEqual([tool("down")]);
    await setCompact(true);
    expect(row().hasAttribute("data-compact")).toBe(true);
    expectSound("compact");
    expect(stops()).toEqual([chips()[0]]);
  });

  test("B15: the focused tool the phone layout hides gives focus to the row's Tab stop", async () => {
    await mount();
    tool("down").focus();
    await setCompact(true);
    expect(document.activeElement).toBe(chips()[0]);
  });

  test("finding 1, S3: a re-dress with the phone's tools open keeps the Tab stop where the open row is", async () => {
    compact = true;
    await mount();
    more()?.click();
    tool("down").click();
    await settle();
    expect(row().hasAttribute("data-tools-open")).toBe(true);
    expectSound("after the re-dress");
  });

  test("finding 2, S6: a drag that ends with no click doesn't swallow the next keyboard activation of a chip", async () => {
    await mount();
    const set = chips()[3]?.parentElement as HTMLElement;
    chips()[3]?.dispatchEvent(
      pointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
    );
    document.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 300, clientY: 0 }));
    expect(set.hasAttribute("data-dragging")).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    chips()[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(current()).toBe(1);
  });

  test("S6: the pointer click a drag's release makes on its chip is still swallowed", async () => {
    await mount();
    const chip = chips()[3] as HTMLButtonElement;
    chip.dispatchEvent(
      pointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
    );
    document.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX: 300, clientY: 0 }));
    document.dispatchEvent(pointer("pointerup", { pointerId: 1, clientX: 300, clientY: 0 }));
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(current()).toBe(0);
  });

  /**
   * A mouse press on `chip` (which a browser focuses), then a drag to `clientX`s. Moving the chip's node blurs it in a
   * browser (focus falls to the body); happy-dom doesn't, so the blur is made here. e2e proves it in Chromium.
   */
  const dragChip = (chip: HTMLButtonElement, ...xs: number[]) => {
    chip.focus();
    chip.dispatchEvent(
      pointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
    );
    for (const clientX of xs) document.dispatchEvent(pointer("pointermove", { pointerId: 1, clientX, clientY: 0 }));
    expect(chip.parentElement?.hasAttribute("data-dragging")).toBe(true);
    chip.blur();
    expect(document.activeElement).toBe(document.body);
  };
  const release = (type: string, clientX: number) =>
    document.dispatchEvent(pointer(type, { pointerId: 1, clientX, clientY: 0 }));

  test("code review round 3 finding 2, S7: after a written chip drag, focus lost to the body goes to the moved item's chip", async () => {
    await mount();
    dragChip(chips()[1] as HTMLButtonElement, 300);
    release("pointerup", 300);
    await settle();
    expect(arrayCalls).toHaveLength(1);
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Market", "4Lisbon", "5Harbour"]);
    expect(current()).toBe(0);
    expect(document.activeElement).toBe(chips()[4]);
  });

  test("code review round 6 finding 1, S7: a chip drag cancelled by Escape gives focus back to the dragged chip", async () => {
    await mount();
    const chip = chips()[3] as HTMLButtonElement;
    dragChip(chip, 300);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room", "4Market", "5Lisbon"]);
    expect(document.activeElement).toBe(chip);
  });

  test("code review round 6 finding 1, S7: a chip drag ended by pointercancel gives focus back to the dragged chip", async () => {
    await mount();
    const chip = chips()[3] as HTMLButtonElement;
    dragChip(chip, 300);
    release("pointercancel", 300);
    expect(document.activeElement).toBe(chip);
  });

  test("code review round 6 finding 1, S7: a chip dropped where it started writes nothing and keeps focus on it", async () => {
    await mount();
    const chip = chips()[0] as HTMLButtonElement;
    dragChip(chip, 300, -10);
    release("pointerup", -10);
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(document.activeElement).toBe(chip);
  });

  test("code review round 6 finding 1, S7: a refused chip drop puts the order back and focus on the dragged chip", async () => {
    await mount();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
      new URL(input, location.href).pathname === "/api/content/array"
        ? json({ error: { code: "internal", message: "down" } }, 500)
        : real(input, init),
    );
    dragChip(chips()[1] as HTMLButtonElement, 300);
    release("pointerup", 300);
    await settle();
    expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room", "4Market", "5Lisbon"]);
    expect(document.activeElement).toBe(chips()[1]);
  });

  test("S7: a cancelled chip drag leaves focus the editor put elsewhere where it is", async () => {
    await mount();
    const outside = document.createElement("button");
    document.body.append(outside);
    dragChip(chips()[3] as HTMLButtonElement, 300);
    outside.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test("code review round 2 finding 3, Q5: a press on the current chip's more button that drifts is no chip drag", async () => {
    await mount();
    const set = chips()[0]?.parentElement as HTMLElement;
    const button = more() as HTMLButtonElement;
    expect(button.parentElement).toBe(set);
    button.dispatchEvent(
      pointer("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 }),
    );
    release("pointermove", 300);
    expect(set.hasAttribute("data-dragging")).toBe(false);
    release("pointerup", 300);
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(chipNames()[0]).toBe("1Salt flats");
  });

  test("finding 4, S4: a list without canAct has no more button, so the phone's tools can't open", async () => {
    slides = slides.map(({ title, caption }) => ({ title, caption }));
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    compact = true;
    await mount();
    expect(row().hasAttribute("data-compact")).toBe(true);
    const node = more();
    expect(node === null || node.closest("[hidden]") !== null).toBe(true);
    node?.click();
    expect(row().hasAttribute("data-tools-open")).toBe(false);
    expectSound("no canAct");
  });

  test("S7: focus the editor put outside the list stays there when an Add lands on another item", async () => {
    await mount();
    let open: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    addButton().click();
    await settle();
    chips()[1]?.click();
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    open();
    await settle();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test("finding 6, S5: with no item left the tools are hidden and unreachable, and the row says it is empty", async () => {
    slides = slides.slice(0, 1);
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    tool("remove").focus();
    tool("remove").click();
    await settle();
    expect(chips()).toHaveLength(0);
    expect(toolsGroup().closest("[hidden]")).not.toBeNull();
    expect(row().hasAttribute("data-empty")).toBe(true);
    expect(row().hasAttribute("data-tools-open")).toBe(false);
    expectSound("empty");
  });

  /** A small seeded generator, so a failing sequence can be replayed. */
  const random = (seed: number) => {
    let t = seed >>> 0;
    return () => {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), t | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  };

  test.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "seed %i: over random switches, tools, compact flips, removals to empty and re-dresses, one reachable Tab stop, aria-expanded in sync, and the tools closed by a flip (S1 to S5, D1)",
    async (seed) => {
      const next = random(seed);
      const pick = <T>(all: readonly T[]): T | undefined => all[Math.floor(next() * all.length)];
      await mount();
      expectSound("mount");
      const steps: string[] = [];
      for (let step = 0; step < 24; step += 1) {
        const kind = pick(["switch", "open", "close", "compact", "focus", "empty", "redress"] as const);
        steps.push(kind ?? "");
        switch (kind) {
          case "switch": {
            const chip = pick(chips().filter(reachable));
            chip?.focus();
            chip?.click();
            break;
          }
          case "open":
            if (more() && reachable(more() as HTMLButtonElement)) {
              more()?.focus();
              more()?.click();
            }
            break;
          case "close":
            if (reachable(close())) close().click();
            break;
          case "compact":
            await setCompact(!compact);
            expect(row().hasAttribute("data-tools-open"), `seed ${seed}: closed after a flip`).toBe(false);
            break;
          case "focus":
            pick(buttons().filter(reachable))?.focus();
            break;
          case "empty":
            for (let guard = 0; guard < 10 && chips().length > 0; guard += 1) {
              if (more() && reachable(more() as HTMLButtonElement)) more()?.click();
              const remove = tool("remove");
              if (!remove || !reachable(remove)) break;
              remove.focus();
              remove.click();
              await settle();
            }
            break;
          case "redress":
            if (reachable(addButton())) {
              addButton().focus();
              addButton().click();
              await settle();
              // Add opens the new item's first field for typing, which hides the phone's row (B12): leave it.
              if (row().contains(document.activeElement) === false) (document.activeElement as HTMLElement).blur();
              await settle();
            }
            break;
          default:
            break;
        }
        await settle();
        expectSound(`seed ${seed}: ${steps.join(", ")}`);
        // B15: focus in the row is on a button it shows, never lost to the body by the row's own render.
        if (row().contains(document.activeElement))
          expect(reachable(document.activeElement as HTMLButtonElement), `seed ${seed}: focus reachable`).toBe(true);
      }
    },
    20_000,
  );
});

describe("review round 8: the stack's hooks, its skip button and the overlays over its hidden items", () => {
  const sheet = () => {
    const style = document.createElement("style");
    style.dataset.test = "";
    style.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "chrome.css"), "utf8");
    document.head.append(style);
  };
  afterEach(() => {
    for (const style of document.head.querySelectorAll("style[data-test]")) style.remove();
  });
  const quotes: EditableListAttrs = { label: "Quotes", noun: "quote", plural: "quotes", itemLabel: "title" };
  /** `inner` inside the one item of a list of the locked document: a list in it is top-level, so it is dressed. */
  const lockedWrapper = (inner: string) => {
    const edit = editable(LOCKED);
    return `<div${attrs(edit.list("rows", { label: "Rows", noun: "row" }))}><div${attrs(edit.item("rows", { _key: "r1" }, 0))}>${inner}</div></div>`;
  };
  const ownItems = (node: HTMLElement) => [...node.querySelectorAll<HTMLElement>(":scope > [data-edit-item]")];
  const tagOf = (node: HTMLElement) =>
    node.querySelector<HTMLElement>(":scope > .cms-list__frame .cms-list__tag") as HTMLElement;

  test("finding 1: a keyed list nested in a slide keeps its items visible and its tag where its own frame puts it", async () => {
    lockedListed = true;
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    ownItems(list())[0]?.insertAdjacentHTML("beforeend", lockedWrapper(renderList("extra", extraSlides, quotes)));
    sheet();
    await mount();
    const inner = extraList();
    expect(inner.classList.contains("cms-list")).toBe(true);
    expect(inner.classList.contains("cms-list--stack")).toBe(false);
    for (const item of ownItems(inner)) expect(getComputedStyle(item).visibility).not.toBe("hidden");
    expect(ownItems(list()).map((item) => getComputedStyle(item).visibility === "hidden")).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
    // Each list's tag is in its own frame. Where CSS puts it (the stack's inside its frame, B5, the nested list's on its
    // outline) is a computed position happy-dom doesn't give: e2e/lists-stack.spec.ts proves it.
    expect(tagOf(list())).not.toBeNull();
    expect(tagOf(inner)).not.toBeNull();
    // The stack marks only the items it dresses; the nested list's items are a plain list's.
    expect(ownItems(list()).every((item) => item.classList.contains("cms-item--stacked"))).toBe(true);
    expect(ownItems(inner).some((item) => item.classList.contains("cms-item--stacked"))).toBe(false);
  });

  test("finding 1, F2: a stack nested in a plain list's item: only the stack's own items carry its hook", async () => {
    lockedListed = true;
    document.body.innerHTML = `<main id="page">${renderList("extra", extraSlides, quotes)}</main>`;
    ownItems(extraList())[0]?.insertAdjacentHTML("beforeend", lockedWrapper(render()));
    sheet();
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    expect(list().classList.contains("cms-list--stack")).toBe(true);
    expect(ownItems(list()).every((item) => item.classList.contains("cms-item--stacked"))).toBe(true);
    expect(ownItems(extraList()).some((item) => item.classList.contains("cms-item--stacked"))).toBe(false);
    for (const item of ownItems(extraList())) expect(getComputedStyle(item).visibility).not.toBe("hidden");
    // Here the stack is dressed: the list between them is one the editor can't edit, so it isn't nested (F6 counts only
    // dressed lists). Its fields then take the plain item's field look: the per-item field rules are plain selectors
    // (review round 9 finding 1), which can't tell the nearest item. A known limit, reported for a ruling.
    clickDone();
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
  });

  test("finding 2, B21: the skip button is only on the list the row is about, and follows it", async () => {
    pageHtml = () => `${render()}${renderExtra()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    await mount();
    expect(skipOf(list())).not.toBeNull();
    expect(skipOf(extraList())).toBeNull();
    // D8: an undoable removal holds nothing; focus in the quotes takes the row and the skip button with it.
    tool("remove").click();
    await settle();
    extraList().querySelector<HTMLElement>("h2")?.focus();
    await settle();
    expect(toolbar().getAttribute("aria-label")).toBe("Quotes");
    expect(skipOf(extraList())).not.toBeNull();
    expect(skipOf(list())).toBeNull();
  });

  test("finding 2, B12, B4: on the phone a text field hides the row but keeps the skip button where Tab reaches it", async () => {
    compact = true;
    await mount();
    const field = document.createElement("input");
    ownItems(list())[0]?.append(field);
    field.focus();
    await settle();
    expect(row().hidden).toBe(true);
    expect(skipOf(list())).not.toBeNull();
    field.remove();
  });

  describe("finding 3: chrome-root overlays of a field in an item that isn't current", () => {
    class SilentXhr {
      status = 0;
      responseText = "";
      upload = { addEventListener() {} };
      addEventListener() {}
      open() {}
      setRequestHeader() {}
      getResponseHeader() {
        return null;
      }
      send() {}
      abort() {}
    }
    const dropFile = (target: Element) => {
      const file = new File([new Uint8Array([1, 2, 3])], "buns.png", { type: "image/png" });
      const data = {
        types: ["Files"],
        files: [file],
        items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false, isFile: true }) }],
        dropEffect: "none",
        getData: () => "",
        setData() {},
      };
      for (const type of ["dragenter", "drop"]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: data });
        target.dispatchEvent(event);
      }
    };
    const media = () => ownItems(list()).map((item) => item.querySelector<HTMLElement>("[data-edit-type='media']"));
    beforeEach(() => {
      vi.stubGlobal("XMLHttpRequest", SilentXhr);
      captureResizeObservers();
      const edit = editable(KEY);
      ownItems(list()).forEach((item, index) =>
        item.insertAdjacentHTML(
          "beforeend",
          `<div${attrs(edit(`${itemPath("hero", slides[index] as Slide, index)}.image`, "media", { label: "Image" }))}><img src="/a.jpg" alt="A"></div>`,
        ),
      );
    });

    test("the veil of an upload in a slide goes when the slide is hidden, and comes back with it", async () => {
      const outside = document.createElement("input");
      document.body.append(outside);
      await mount();
      dropFile(media()[0] as HTMLElement);
      await settle();
      // Leave the popover: the upload goes on in the background, under its veil.
      outside.focus();
      await settle();
      expect(document.querySelectorAll(".cms-root .cms-media-veil")).toHaveLength(1);
      chips()[1]?.click();
      await settle();
      expect(document.querySelectorAll(".cms-media-veil")).toHaveLength(0);
      chips()[0]?.click();
      await settle();
      expect(document.querySelectorAll(".cms-root .cms-media-veil")).toHaveLength(1);
    });

    test("the badge of a hovered field in a slide goes when the slide is hidden", async () => {
      await mount();
      const badge = () => document.querySelector<HTMLElement>(".cms-badge:not(.cms-badge--warning)") as HTMLElement;
      media()[0]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(badge().hidden).toBe(false);
      // A switch from the keyboard: the pointer never left the field, so no mouseout hides the badge.
      chips()[1]?.focus();
      press(chips()[1] as HTMLButtonElement, "Enter");
      chips()[1]?.click();
      await settle();
      expect(current()).toBe(1);
      expect(badge().hidden).toBe(true);
    });
  });
});

describe("review round 10", () => {
  test("finding 2, B18: Done clears --cms-bar-h; the next Edit writes it again from the bar's observer", async () => {
    const resize = captureResizeObservers();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const height = this.classList.contains("cms-bar") ? 121 : 0;
      return { left: 0, top: 0, width: 0, height, right: 0, bottom: height, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
    await mount();
    const root = bar().parentElement as HTMLElement;
    const fire = () => {
      for (const entry of resize) if (entry.observed.includes(bar()) && !entry.disconnected) entry.fire();
    };
    fire();
    expect(root.style.getPropertyValue("--cms-bar-h")).toBe("121px");
    clickDone();
    expect(root.style.getPropertyValue("--cms-bar-h")).toBe("");
    await clickEdit();
    fire();
    expect(root.style.getPropertyValue("--cms-bar-h")).toBe("121px");
  });

  describe("finding 3, F5: duplicate _keys, the first match wins", () => {
    beforeEach(() => {
      slides = [
        { _key: "s1", title: "Salt flats", caption: "One" },
        { _key: "s1", title: "Harbour", caption: "Two" },
        { _key: "s2", title: "Kiln room", caption: "Three" },
      ];
      document.body.innerHTML = `<main id="page">${render()}</main>`;
    });

    test("only the first item with the current key is current; the row draws a chip per item, numbered as the items", async () => {
      await mount();
      expect(currentItems()).toEqual([items()[0]]);
      expect(chipNames()).toEqual(["1Salt flats", "2Harbour", "3Kiln room"]);
      expect(chips().filter((chip) => chip.getAttribute("aria-current") === "true")).toEqual([chips()[0]]);
    });

    test("choosing the duplicate's chip shows the first item with its key", async () => {
      await mount();
      chips()[2]?.click();
      expect(currentItems()).toEqual([items()[2]]);
      chips()[1]?.click();
      expect(currentItems()).toEqual([items()[0]]);
      expect(current()).toBe(0);
    });

    test("a field of the duplicate is hidden with its item: a switch takes its badge away", async () => {
      await mount();
      const badge = () => document.querySelector<HTMLElement>(".cms-badge:not(.cms-badge--warning)") as HTMLElement;
      chips()[2]?.click();
      items()[1]
        ?.querySelector("h2")
        ?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(badge().hidden).toBe(false);
      chips()[0]?.click();
      await settle();
      expect(badge().hidden).toBe(true);
    });
  });
});

describe("#106 follow-ups (E1 to E6)", () => {
  const sheet = () => {
    const style = document.createElement("style");
    style.dataset.test = "";
    style.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "chrome.css"), "utf8");
    document.head.append(style);
  };
  afterEach(() => {
    for (const style of document.head.querySelectorAll("style[data-test]")) style.remove();
  });
  const noticeUndo = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".cms-toast button")].find(
      (node) => node.textContent === "Undo",
    ) as HTMLButtonElement;
  /** A copy of the slides with no layout: a plain list, before the stacked copy in markup. */
  const plainCopy = () => renderList("hero", slides, { ...listAttrs, layout: undefined });
  const lockedTitle = (text: string) => {
    const edit = editable(LOCKED);
    return `<span${attrs(edit("title", "text"))}>${text}</span>`;
  };

  test("E1: an undo from the notice lands on the stack even when a plain copy comes first in markup", async () => {
    pageHtml = () => `${plainCopy()}${render()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    chips()[1]?.click();
    tool("remove").click();
    await settle();
    expect(chipNames()[1]).toBe("2Kiln room");
    expect(current()).toBe(1);
    noticeUndo().click();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["remove", "insert"]);
    expect(chipNames()[1]).toBe("2Harbour");
    // The landing makes the restored item current, on the dressed copy.
    expect(current()).toBe(1);
  });

  test("round 2 finding 6: an undo the stack lands announces its item and never moves focus into the plain copy", async () => {
    // The plain copy shows the first four slides only: its count differs from the stack's.
    pageHtml = () => `${renderList("hero", slides.slice(0, 4), { ...listAttrs, layout: undefined })}${render()}`;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    const plain = () => document.querySelector<HTMLElement>(`[data-edit-list="${LIST}"]:not(.cms-list--stack)`)!;
    chips()[1]?.click();
    tool("remove").click();
    await settle();
    noticeUndo().click();
    await settle();
    expect(current()).toBe(1);
    expect(liveText()).toBe("Harbour restored at position 2 of 5.");
    expect(plain().contains(document.activeElement)).toBe(false);
  });

  describe("round 3 finding 1: an undo pressed in a plain copy announces and focuses there; the stack still lands it", () => {
    const plain = () => document.querySelector<HTMLElement>(`[data-edit-list="${LIST}"]:not(.cms-list--stack)`)!;
    const removeInStack = async () => {
      // The plain copy shows the first four slides only: its count differs from the stack's.
      pageHtml = () => `${renderList("hero", slides.slice(0, 4), { ...listAttrs, layout: undefined })}${render()}`;
      document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await mount();
      chips()[1]?.click();
      tool("remove").click();
      await settle();
      expect(chipNames()[1]).toBe("2Kiln room");
    };
    const landedInPlain = () => {
      expect(arrayCalls.map((call) => call.op.kind)).toEqual(["remove", "insert"]);
      // E1: the stack takes the landing.
      expect(chipNames()[1]).toBe("2Harbour");
      expect(current()).toBe(1);
      // The announcement and focus stay in the copy the editor pressed in.
      expect(liveText()).toBe("Harbour restored at position 2 of 4.");
      expect(plain().contains(document.activeElement)).toBe(true);
    };

    test("its own Undo button", async () => {
      await removeInStack();
      plain().querySelector<HTMLButtonElement>(".cms-list__undo")?.click();
      await settle();
      landedInPlain();
    });

    test("Ctrl+Z with focus in it", async () => {
      await removeInStack();
      const focused = plain().querySelector<HTMLButtonElement>(".cms-list__undo") as HTMLButtonElement;
      focused.focus();
      press(focused, "z", { ctrlKey: true });
      await settle();
      landedInPlain();
    });
  });

  test("E2: a hidden item's descendant the host makes visible warns once per list per mount (host-shows)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    sheet();
    const style = document.createElement("style");
    style.dataset.test = "";
    style.textContent = ".visible { visibility: visible; }";
    document.head.append(style);
    items()[2]?.querySelector("p")?.classList.add("visible");
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    const shows = () => warn.mock.calls.filter((call) => String(call[0]).includes("visibility: visible")).length;
    // E6: the first show reads nothing; the next switch reads the items hidden at it and still hidden.
    expect(shows()).toBe(0);
    chips()[1]?.click();
    expect(shows()).toBe(1);
    expect(String(warn.mock.calls.find((call) => String(call[0]).includes("visibility: visible"))?.[0])).toContain(
      "docs/chrome.md → Lists",
    );
    chips()[0]?.click();
    chips()[2]?.click();
    expect(shows()).toBe(1);
    // The check writes nothing to host markup: Done gives it back as found.
    clickDone();
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
  });

  test("E2: nothing to warn when no hidden item's descendant is made visible", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    sheet();
    await mount();
    chips()[1]?.click();
    expect(warn).not.toHaveBeenCalled();
  });

  test("E3: Enter on the current chip and Escape back reach the first dressed field, never a locked one", async () => {
    lockedListed = true;
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    items()[0]?.insertAdjacentHTML("afterbegin", lockedTitle("Locked"));
    await mount();
    const locked = items()[0]?.querySelector("span") as HTMLElement;
    expect(locked.classList.contains("cms-field--locked")).toBe(true);
    press(chips()[0] as HTMLButtonElement, "Enter");
    expect(document.activeElement).toBe(items()[0]?.querySelector("h2"));
    // The way back with no held field: the item's first dressed field.
    const skip = skipOf(list())?.querySelector("button") as HTMLButtonElement;
    skip.focus();
    skip.click();
    await settle();
    expect(document.activeElement).toBe(chips()[0]);
    const escape = press(chips()[0] as HTMLButtonElement, "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items()[0]?.querySelector("h2"));
  });

  test("E3: with no dressed field in the current item, Enter leaves focus on the chip and Escape falls through", async () => {
    lockedListed = true;
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    const first = items()[0] as HTMLElement;
    first.innerHTML = lockedTitle("Only locked");
    await mount();
    chips()[0]?.focus();
    press(chips()[0] as HTMLButtonElement, "Enter");
    expect(document.activeElement).toBe(chips()[0]);
    const skip = skipOf(list())?.querySelector("button") as HTMLButtonElement;
    skip.focus();
    skip.click();
    await settle();
    expect(document.activeElement).toBe(chips()[0]);
    const escape = press(chips()[0] as HTMLButtonElement, "Escape");
    expect(escape.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(chips()[0]);
  });

  test("E4: a nested copy earlier in markup, not yet settled, never refuses the top-level stack", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const quotes: EditableListAttrs = { label: "Quotes", noun: "quote", plural: "quotes", itemLabel: "title" };
    const nestedPage = () => {
      const holder = document.createElement("div");
      holder.innerHTML = renderList("extra", extraSlides, quotes);
      holder.querySelector("[data-edit-item]")?.insertAdjacentHTML("beforeend", render());
      return `${holder.innerHTML}${render()}`;
    };
    pageHtml = nestedPage;
    document.body.innerHTML = `<main id="page">${pageHtml()}</main>`;
    const topLevel = () =>
      [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)].find(
        (node) => !node.parentElement?.closest("[data-edit-item]"),
      ) as HTMLElement;
    await mount();
    expect(topLevel().classList.contains("cms-list--stack")).toBe(true);
    // A write to the outer list lands after Done: it is scanned again while not editing, its records last in the
    // mount's list, the nested copy's status not yet worked out.
    let release = () => undefined as void;
    arrayGate = new Promise<void>((resolve) => (release = resolve));
    extraList()
      .querySelector<HTMLButtonElement>(':scope > [data-edit-item] > .cms-item__tools [data-action="down"]')
      ?.click();
    await settle();
    clickDone();
    release();
    await settle();
    expect(arrayCalls).toHaveLength(1);
    await clickEdit();
    expect(topLevel().classList.contains("cms-list--stack")).toBe(true);
  });

  const transitionSheet = () => {
    sheet();
    const style = document.createElement("style");
    style.dataset.test = "";
    style.textContent = ".visible { visibility: visible; } .fading { visibility: visible; }";
    document.head.append(style);
  };
  const showsOf = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.filter((call) => String(call[0]).includes("visibility: visible")).length;
  /** Switches to chip `to` while item `from` fades out: it computes `visible` through the switch, hidden after. */
  const switchWhileFading = (from: number, to: number) => {
    items()[from]?.classList.add("fading");
    chips()[to]?.click();
    items()[from]?.classList.remove("fading");
  };

  test("E6: an item fading out at a switch is read at the next switch", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transitionSheet();
    items()[0]?.querySelector("p")?.classList.add("visible");
    await mount();
    switchWhileFading(0, 1);
    expect(showsOf(warn)).toBe(0);
    chips()[2]?.click();
    expect(showsOf(warn)).toBe(1);
  });

  test("E6: an item fading out at the last switch is read at Done, before the classes come off", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transitionSheet();
    items()[0]?.querySelector("p")?.classList.add("visible");
    await mount();
    switchWhileFading(0, 1);
    expect(showsOf(warn)).toBe(0);
    clickDone();
    expect(showsOf(warn)).toBe(1);
  });

  test("E6: a paused animation on a hidden item never holds the read back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transitionSheet();
    const first = items()[0] as HTMLElement;
    first.querySelector("p")?.classList.add("visible");
    // Paused: finite, but its `finished` never settles.
    const paused = { finished: new Promise(() => undefined), effect: { getComputedTiming: () => ({ endTime: 400 }) } };
    first.getAnimations = () => [paused as unknown as Animation];
    await mount();
    chips()[1]?.click();
    chips()[2]?.click();
    await settle();
    expect(showsOf(warn)).toBe(1);
  });

  test("E6: after the first warning nothing is read again in the mount, across Done and Edit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transitionSheet();
    items()[2]?.querySelector("p")?.classList.add("visible");
    await mount();
    chips()[1]?.click();
    const read = vi.spyOn(globalThis, "getComputedStyle");
    /** Reads of an item's descendants: only the host-shows check makes them. */
    const descendantReads = () =>
      read.mock.calls.filter(([node]) => items().some((item) => item !== node && item.contains(node))).length;
    clickDone();
    await clickEdit();
    chips()[3]?.click();
    chips()[4]?.click();
    clickDone();
    expect(descendantReads()).toBe(0);
  });

  test("D9, E5: never two stacks when the in-item copy's outer document arrives, and the top-level copy stays the stack", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const outer = editable(OUTER);
    const card = { _key: "c1", title: "Card" };
    // X: a stacked copy inside a card of a list whose document the session doesn't know yet, so X is top-level and
    // dressed; Y: the same list after it, refused as a second copy.
    const cards = (inner: string) =>
      `<ul${attrs(outer.list("cards", { label: "Cards", noun: "card", plural: "cards" }))}><li${attrs(outer.item("cards", card, 0))}>${inner}</li></ul>`;
    document.body.innerHTML = `<main id="page">${cards(render())}${render()}</main>`;
    // The page the swap fetches: the cards are gone and a field of the outer document sits in the slides, so the swap
    // brings that document in (editable) and replaces only Y.
    pageHtml = () => {
      const holder = document.createElement("div");
      holder.innerHTML = render();
      holder
        .querySelector("[data-edit-item]")
        ?.insertAdjacentHTML("beforeend", `<span${attrs(outer("note", "text"))}>Note</span>`);
      return holder.innerHTML;
    };
    const nestedCopy = () =>
      document.querySelector<HTMLElement>(`[data-edit-item] > [data-edit-list="${LIST}"]`) as HTMLElement;
    const topCopy = () =>
      [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)].find(
        (node) => !node.parentElement?.closest("[data-edit-item]"),
      ) as HTMLElement;
    const before = nestedCopy().outerHTML;
    await mount();
    // E5: the top-level copy is the stack from the start; the in-item copy is never dressed while it has one.
    expect(topCopy().classList.contains("cms-list--stack")).toBe(true);
    expect(nestedCopy().hasAttribute("class")).toBe(false);
    outerListed = true;
    addButton().click();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["insert"]);
    // The outer document is editable now: X is nested, so Y is the one stack, and X carries nothing of the chrome.
    expect(topCopy().classList.contains("cms-list--stack")).toBe(true);
    expect(nestedCopy().hasAttribute("class")).toBe(false);
    expect(nestedCopy().querySelector(":scope > .cms-root")).toBeNull();
    expect(nestedCopy().querySelector(".cms-item")).toBeNull();
    expect(document.querySelectorAll(".cms-list__frame")).toHaveLength(1);
    expect(chipNames()).toHaveLength(6);
    clickDone();
    expect(nestedCopy().outerHTML).toBe(before);
    expect(topCopy().classList.contains("cms-list--stack")).toBe(false);
  });

  // ---------- E5: which copy is the stack, from the markup alone ----------

  /** `inner` inside the one card of a list of `key` (OUTER: unknown until a swap brings it in; LOCKED: read-only). */
  const cardsOf = (key: string, inner: string) => {
    const outer = editable(key);
    const card = { _key: "c1", title: "Card" };
    return `<ul${attrs(outer.list("cards", { label: "Cards", noun: "card", plural: "cards" }))}><li${attrs(outer.item("cards", card, 0))}>${inner}</li></ul>`;
  };
  /** The slides with a field of the outer document in their first item: a swap of this page brings OUTER in. */
  const withOuterNote = (html: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    holder
      .querySelector("[data-edit-item]")
      ?.insertAdjacentHTML("beforeend", `<span${attrs(editable(OUTER)("note", "text"))}>Note</span>`);
    return holder.innerHTML;
  };
  const inItemCopy = () => document.querySelector<HTMLElement>(`[data-edit-item] > [data-edit-list="${LIST}"]`)!;
  const topLevelCopies = () =>
    [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)].filter(
      (node) => !node.parentElement?.closest("[data-edit-item]"),
    );
  const stackCopies = () => [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"].cms-list--stack`)];

  test("E5 (round 2, scenario 1): an in-item copy first in markup never takes the stack from Y, through a swap", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // X in a card of the outer document (not known yet, so X isn't nested), then Y and Z at the top level.
    document.body.innerHTML = `<main id="page">${cardsOf(OUTER, render())}${render()}${render()}</main>`;
    pageHtml = () => `${cardsOf(OUTER, render())}${withOuterNote(render())}${render()}`;
    await mount();
    expect(stackCopies()).toEqual([topLevelCopies()[0]]);
    expect(inItemCopy().hasAttribute("class")).toBe(false);
    // The swap brings the outer document in (X becomes a cell) and replaces every copy.
    outerListed = true;
    addButton().click();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["insert"]);
    expect(stackCopies()).toEqual([topLevelCopies()[0]]);
    expect(document.querySelectorAll(`[data-edit-list="${LIST}"] > .cms-list__frame`)).toHaveLength(1);
    expect(inItemCopy().hasAttribute("class")).toBe(false);
    expect(chipNames()).toHaveLength(6);
  });

  test("E5 (round 2, scenario 2): an in-item copy that isn't nested (its outer list is read-only) never beats Y", async () => {
    lockedListed = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    document.body.innerHTML = `<main id="page">${cardsOf(LOCKED, render())}${render()}</main>`;
    /** No list chrome on the copy (its fields are dressed as any field). */
    const undressed = () =>
      !inItemCopy().hasAttribute("class") &&
      inItemCopy().querySelector(":scope > .cms-root") === null &&
      inItemCopy().querySelector(".cms-item") === null;
    await mount();
    expect(stackCopies()).toEqual([topLevelCopies()[0]]);
    expect(undressed()).toBe(true);
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("more than once"))).toHaveLength(1);
    clickDone();
    await clickEdit();
    expect(stackCopies()).toEqual([topLevelCopies()[0]]);
    expect(undressed()).toBe(true);
  });

  test("E5 (round 2, scenario 3): dressing the stack never changes a plain copy's nested status under its chrome", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // P: a plain copy in a card of the outer document (dressed as a top-level list while that document is unknown).
    document.body.innerHTML = `<main id="page">${cardsOf(OUTER, plainCopy())}${render()}</main>`;
    // The page the swap fetches has no cards: only the stack is replaced, and P keeps its records and chrome.
    pageHtml = () => withOuterNote(render());
    const plain = () => inItemCopy();
    await mount();
    expect(plain().classList.contains("cms-list")).toBe(true);
    outerListed = true;
    addButton().click();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["insert"]);
    expect(plain().classList.contains("cms-list")).toBe(true);
    // P's own Move down is a move of a copy with chrome: it is announced as one.
    plain()
      .querySelector<HTMLButtonElement>(':scope > [data-edit-item] > .cms-item__tools [data-action="down"]')
      ?.click();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["insert", "move"]);
    // (P's markup predates the Add: the page has no cards to swap it from.)
    expect(liveText()).toMatch(/^Salt flats moved to position \d of \d\.$/);
  });

  test("round 3 finding 2: an in-item copy not attached yet, earlier in markup in an editable list, never takes the stack", async () => {
    lockedListed = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const quotes: EditableListAttrs = { label: "Quotes", noun: "quote", plural: "quotes", itemLabel: "title" };
    // A: a copy in a quote of the editable extra list (a cell, nested); B: a copy in a card of a read-only list, the
    // stack (no copy is top-level).
    const page = () => {
      const holder = document.createElement("div");
      holder.innerHTML = renderList("extra", extraSlides, quotes);
      holder.querySelector("[data-edit-item]")?.insertAdjacentHTML("beforeend", render());
      return `${holder.innerHTML}${cardsOf(LOCKED, render())}`;
    };
    pageHtml = page;
    document.body.innerHTML = `<main id="page">${page()}</main>`;
    const copyB = () =>
      [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)].find((node) =>
        node.parentElement?.closest(`[data-edit-list="${LOCKED}:cards"]`),
      ) as HTMLElement;
    await mount();
    expect(stackCopies()).toEqual([copyB()]);
    // A write to the extra list lands after Done: it is scanned again while not editing, so A's new record comes last
    // in the mount's list and no attach of its own has worked out that it is nested.
    let release = () => undefined as void;
    arrayGate = new Promise<void>((resolve) => (release = resolve));
    extraList()
      .querySelector<HTMLButtonElement>(':scope > [data-edit-item] > .cms-item__tools [data-action="down"]')
      ?.click();
    await settle();
    clickDone();
    release();
    await settle();
    expect(arrayCalls.map((call) => call.op.kind)).toEqual(["move"]);
    await clickEdit();
    expect(stackCopies()).toEqual([copyB()]);
    expect(document.querySelectorAll(`[data-edit-list="${LIST}"] > .cms-list__frame`)).toHaveLength(1);
  });
});
