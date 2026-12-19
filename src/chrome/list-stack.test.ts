// @vitest-environment happy-dom
// The stacked list's shell (#83), one test per kind of effect: the classes and nodes it adds and gives back, the chip's
// aria-current, focus after a re-dress (F3), the warnings (once per kind), the observers and listeners (one each), the
// placement it writes as custom properties. The rules themselves are list-stack-core.test.ts's; geometry, focus order
// and touch in a real browser are e2e/lists-stack.spec.ts's (happy-dom proves none of them).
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
let slides: Slide[];
let version: number;
let listAttrs: EditableListAttrs;
let arrayCalls: { op: ArrayOp }[];
let arrayGate: Promise<void> | undefined;
let handle: EditorHandle | undefined;
let checkAnswer: unknown = { ready: true };

const attrs = (record: Record<string, string>) =>
  Object.entries(record)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");

function render(): string {
  const edit = editable(KEY);
  const items = slides
    .map(
      (slide, index) =>
        `<li${attrs(edit.item("hero", slide, index))}><h2${attrs(edit(`${itemPath("hero", slide, index)}.title`, "text"))}>${slide.title}</h2><p${attrs(edit(`${itemPath("hero", slide, index)}.caption`, "text"))}>${slide.caption}</p></li>`,
    )
    .join("");
  return `<ul${attrs(edit.list("hero", listAttrs))}>${items}</ul>`;
}

const wireDocument = () => ({
  id: 1,
  key: KEY,
  type: "page",
  slug: "home",
  payload: { hero: slides },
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
          },
        });
      }
      if (route === "GET /api/content/document")
        return json({ document: wireDocument(), published: { state: "none" } });
      if (route === "POST /api/content/array") {
        await arrayGate;
        const body = JSON.parse(String(init.body)) as { op: ArrayOp; path: string };
        arrayCalls.push({ op: body.op });
        slides = applyArrayOp({ hero: slides }, parsePath(body.path), body.op).hero as Slide[];
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route === "POST /api/content/publish-check") return json(checkAnswer);
      if (route === "POST /api/content/field") {
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route.startsWith("GET ") && !url.pathname.startsWith("/api/")) {
        return new Response(`<!doctype html><html><body><main id="page">${render()}</main></body></html>`);
      }
      return json({ error: { code: "not_found", message: "none" } }, 404);
    }),
  );
}

async function settle(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(extra: EditorOptions = {}): Promise<void> {
  handle = mountEditor({ lists: { [LIST]: { newItem: () => ({ title: "New slide", caption: "" }) } }, ...extra });
  await handle.ready;
}

const list = () => document.querySelector<HTMLElement>(`[data-edit-list="${LIST}"]`) as HTMLElement;
const items = () => [...list().querySelectorAll<HTMLElement>("[data-edit-item]")];
const strip = () => list().querySelector<HTMLElement>(":scope > .cms-list__index") as HTMLElement;
const toolbar = () => strip().querySelector<HTMLElement>(':scope > [role="toolbar"]') as HTMLElement;
const chips = () => [...strip().querySelectorAll<HTMLButtonElement>(".cms-list__chip")];
const chipNames = () => chips().map((chip) => chip.textContent);
const current = () => chips().findIndex((chip) => chip.getAttribute("aria-current") === "true");
const tool = (action: string) =>
  strip().querySelector<HTMLButtonElement>(`[data-action="${action}"]`) as HTMLButtonElement;
const addButton = () => strip().querySelector<HTMLButtonElement>(".cms-list__add-button") as HTMLButtonElement;
const liveText = () => document.querySelector(".cms-live")?.textContent ?? "";
const currentItems = () => items().filter((item) => item.classList.contains("cms-item--current"));
const press = (node: Element, key: string) =>
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

beforeEach(() => {
  slides = ["Salt flats", "Harbour", "Kiln room", "Market", "Lisbon"].map((title, index) => ({
    _key: `s${index + 1}`,
    title,
    caption: `Caption ${index + 1}`,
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
  sessionStorage.clear();
  document.body.innerHTML = `<main id="page">${render()}</main>`;
  installFetch();
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a stacked list while editing (R1, R2, P6)", () => {
  test("gets one frame and one strip, the strip last, and the current item's class", async () => {
    await mount();
    expect(list().classList.contains("cms-list--stack")).toBe(true);
    expect(list().querySelectorAll(":scope > .cms-list__frame")).toHaveLength(1);
    expect(list().querySelectorAll(":scope > .cms-list__index")).toHaveLength(1);
    expect(list().lastElementChild).toBe(strip());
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

  test("the tag sits inside the frame", async () => {
    await mount();
    const frame = list().querySelector(".cms-list__frame");
    expect(frame?.querySelector(".cms-list__tag")?.textContent).toBe("Slides · 5 of 8");
  });

  test("the strip is one toolbar named by the list's label, with the tools named for the current item", async () => {
    await mount();
    expect(toolbar().getAttribute("aria-label")).toBe("Slides");
    expect(strip().querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Salt flats, 1 of 5: actions");
    expect(tool("up").getAttribute("aria-disabled")).toBe("true");
    expect(tool("down").getAttribute("aria-label")).toBe("Move later");
  });

  test("code review round 5 finding 1: every child the chrome adds to a host `ul` is a plain `li`, the toolbar inside the strip (axe `list`)", async () => {
    await mount();
    for (const child of list().children) {
      expect(child.tagName).toBe("LI");
      expect(child.getAttribute("role")).toBeNull();
    }
    expect(strip().hasAttribute("aria-label")).toBe(false);
    // The toolbar holds every button the strip shows, so it is the one Tab stop and the arrows' range.
    expect(toolbar().querySelectorAll("button")).toHaveLength(strip().querySelectorAll("button").length);
    expect(toolbar().querySelectorAll('button[tabindex="0"]')).toHaveLength(1);
  });

  test("Edit starts on the item holding focus, else the first (Q2)", async () => {
    const focus = items()[3]?.querySelector<HTMLElement>("h2");
    focus?.setAttribute("tabindex", "0");
    focus?.focus();
    await mount();
    expect(current()).toBe(3);
  });

  test("a stacked list with no keys gets the frame and the strip, and no tools, Add or drag (P2)", async () => {
    slides = slides.map(({ title, caption }) => ({ title, caption }));
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    expect(chips()).toHaveLength(5);
    expect(strip().querySelector("[data-action], .cms-list__add-button")).toBeNull();
  });

  test("order data has no Earlier or Later, and no chip drag (P3)", async () => {
    listAttrs = { ...listAttrs, order: "data" };
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    expect(tool("up")).toBeNull();
    expect(tool("down")).toBeNull();
    expect(tool("remove")).not.toBeNull();
  });
});

describe("Done and destroy give the host its markup back (P24)", () => {
  test("destroy leaves the page as it was", async () => {
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    handle?.destroy();
    handle = undefined;
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
  });

  test("Done leaves the page as it was, a class attribute the host never had included", async () => {
    const before = document.body.querySelector("main")?.innerHTML;
    await mount();
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === "Done")
      ?.click();
    expect(document.body.querySelector("main")?.innerHTML).toBe(before);
    expect(list().hasAttribute("class")).toBe(false);
  });

  test("the next Edit starts afresh on the first item", async () => {
    await mount();
    chips()[2]?.click();
    expect(current()).toBe(2);
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === "Done")
      ?.click();
    document.querySelector<HTMLButtonElement>(".cms-enter")?.click();
    expect(current()).toBe(0);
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
    expect(strip().querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Harbour, 2 of 5: actions");
  });

  test("a field of a hidden item opened by the editor shows its item first (P17)", async () => {
    await mount();
    items()[3]?.querySelector<HTMLElement>("h2")?.click();
    expect(current()).toBe(3);
  });

  test("code review round 3 finding 3, P17: Go to field shows the item of the field readiness focuses, in its own copy", async () => {
    // Two copies of the list. The first renders a field under each caption (`caption.note`), the second the caption
    // itself. The issue is on the second item's caption: readiness focuses the second copy's caption, exactly, so that
    // copy's item must be the one shown, not the first copy's whose path only starts with it.
    const edit = editable(KEY);
    const copy = (field: string) =>
      `<ul${attrs(edit.list("hero", listAttrs))}>${slides
        .map((slide, index) => {
          const path = itemPath("hero", slide, index);
          return `<li${attrs(edit.item("hero", slide, index))}><h2${attrs(edit(`${path}.title`, "text"))}>${slide.title}</h2><p${attrs(edit(`${path}.${field}`, "text"))}>${slide.caption}</p></li>`;
        })
        .join("")}</ul>`;
    document.body.innerHTML = `<main id="page">${copy("caption.note")}${copy("caption")}</main>`;
    checkAnswer = {
      ready: false,
      issues: [{ path: ["hero", 1, "caption"], field: "hero[_key=s2].caption", message: "Write a caption" }],
    };
    await mount();
    const [first, second] = [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)];
    const currentIn = (copyOf: HTMLElement | undefined) =>
      [...(copyOf?.querySelectorAll<HTMLElement>("[data-edit-item]") ?? [])].findIndex((item) =>
        item.classList.contains("cms-item--current"),
      );
    // A change this session, so the document is listed in the Publish sheet.
    const title = first?.querySelector<HTMLElement>("h2") as HTMLElement;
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
    const caption = second?.querySelector<HTMLElement>('[data-edit-field="pages/home:hero[_key=s2].caption"]');
    expect(document.activeElement).toBe(caption);
    expect(currentIn(second)).toBe(1);
    // D2: copies share one current item, so the first copy shows it too.
    expect(currentIn(first)).toBe(1);
  });

  test("D2: choosing an item in one copy shows it in every copy, and the switch is announced", async () => {
    document.body.innerHTML = `<main id="page">${render()}${render()}</main>`;
    await mount();
    const copies = [...document.querySelectorAll<HTMLElement>(`[data-edit-list="${LIST}"]`)];
    const chipsOf = (copy: HTMLElement | undefined) => [
      ...(copy?.querySelectorAll<HTMLButtonElement>(":scope > .cms-list__index .cms-list__chip") ?? []),
    ];
    const currentOf = (copy: HTMLElement | undefined) =>
      [...(copy?.querySelectorAll<HTMLElement>("[data-edit-item]") ?? [])].findIndex((item) =>
        item.classList.contains("cms-item--current"),
      );
    chipsOf(copies[0])[3]?.click();
    expect(currentOf(copies[0])).toBe(3);
    expect(currentOf(copies[1])).toBe(3);
    expect(chipsOf(copies[1])[3]?.getAttribute("aria-current")).toBe("true");
    expect(liveText()).toBe("Market, 4 of 5");
    // And back from the second copy.
    chipsOf(copies[1])[0]?.click();
    expect(currentOf(copies[0])).toBe(0);
    expect(currentOf(copies[1])).toBe(0);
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
    const second = chips()[1] as HTMLButtonElement;
    press(second, "Enter");
    expect(document.activeElement).not.toBe(items()[1]?.querySelector("h2"));
    press(chips()[0] as HTMLButtonElement, "Enter");
    expect(document.activeElement).toBe(items()[0]?.querySelector("h2"));
  });
});

describe("writes: the item follows its key, and a write never takes the item from the editor (F4)", () => {
  test("Later moves the item and it stays current; focus returns to Later (F3)", async () => {
    await mount();
    chips()[1]?.click();
    tool("down").focus();
    tool("down").click();
    await settle();
    expect(arrayCalls.map((call) => call.op)).toEqual([{ kind: "move", from: 1, to: 2 }]);
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Harbour", "4Market", "5Lisbon"]);
    expect(current()).toBe(2);
    expect(currentItems()).toEqual([items()[2]]);
    expect(document.activeElement).toBe(tool("down"));
  });

  test("at the end, focus goes to the opposite tool (F3)", async () => {
    await mount();
    chips()[3]?.click();
    tool("down").focus();
    tool("down").click();
    await settle();
    expect(current()).toBe(4);
    expect(document.activeElement).toBe(tool("up"));
  });

  test("Add: the new item becomes current when the editor hasn't acted since", async () => {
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
    chips()[1]?.click();
    release();
    await settle();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(1);
  });

  test("code review round 4 finding 1, F4: an Add pressed before Done and landing after the next Edit doesn't take the item", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().click();
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === "Done")
      ?.click();
    document.querySelector<HTMLButtonElement>(".cms-enter")?.click();
    expect(current()).toBe(0);
    release();
    await settle();
    expect(chips()).toHaveLength(6);
    // The new session's Edit is an editor choice after the press: current stays where Edit put it.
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
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === "Done")
      ?.click();
    release();
    await settle();
    expect(list().querySelector(".cms-root")).toBeNull();
    expect(list().hasAttribute("class")).toBe(false);
    expect(items().some((item) => item.hasAttribute("class"))).toBe(false);
    document.querySelector<HTMLButtonElement>(".cms-enter")?.click();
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

  test("Remove of the current item: the next one is current, the strip offers Undo and says where (Q10)", async () => {
    await mount();
    chips()[1]?.click();
    tool("remove").click();
    await settle();
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Market", "4Lisbon"]);
    expect(current()).toBe(1);
    expect(strip().querySelector<HTMLElement>(".cms-list__undo")?.hidden).toBe(false);
    expect(liveText()).toContain("Harbour removed. 4 left. Undo: press");
    expect(liveText()).toContain("find the Undo button in the strip.");
  });

  test("Undo of a remove makes the restored item current", async () => {
    await mount();
    chips()[1]?.click();
    tool("remove").click();
    await settle();
    strip().querySelector<HTMLButtonElement>(".cms-list__undo")?.click();
    await settle();
    expect(chipNames()[1]).toBe("2Harbour");
    expect(current()).toBe(1);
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

describe("keyboard (Q11)", () => {
  test("the strip is one Tab stop, on the current chip", async () => {
    await mount();
    const stops = [...strip().querySelectorAll<HTMLButtonElement>("button")].filter((node) => node.tabIndex === 0);
    expect(stops).toEqual([chips()[0]]);
    chips()[2]?.click();
    expect([...strip().querySelectorAll<HTMLButtonElement>("button")].filter((node) => node.tabIndex === 0)).toEqual([
      chips()[0],
    ]);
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
    list().setAttribute("dir", "rtl");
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
});

describe("the phone's strip: tools replace the chips (Q3, T1)", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(hover: none)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  test("the more button opens the tools; Close actions and Escape bring the chips back", async () => {
    await mount();
    expect(strip().hasAttribute("data-compact")).toBe(true);
    const more = strip().querySelector<HTMLButtonElement>(".cms-list__more") as HTMLButtonElement;
    expect(more.parentElement).toBe(chips()[0]?.parentElement);
    more.click();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    expect(document.activeElement).toBe(tool("down"));
    const close = strip().querySelector<HTMLButtonElement>(".cms-list__close") as HTMLButtonElement;
    expect(close.getAttribute("aria-label")).toBe("Close actions");
    close.click();
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
    expect(document.activeElement).toBe(more);
    more.click();
    press(tool("down"), "Escape");
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
  });

  test("with the tools open, Close actions is at the start: Home reaches it, End the last tool (T1, Q11)", async () => {
    await mount();
    strip().querySelector<HTMLButtonElement>(".cms-list__more")?.click();
    const close = strip().querySelector<HTMLButtonElement>(".cms-list__close") as HTMLButtonElement;
    press(tool("down"), "Home");
    expect(document.activeElement).toBe(close);
    press(close, "ArrowRight");
    expect(document.activeElement).toBe(tool("up"));
    press(tool("up"), "End");
    expect(document.activeElement).toBe(tool("remove"));
  });

  test("the tools stay open through the re-dress a write causes, and focus returns to the tool (F3)", async () => {
    await mount();
    strip().querySelector<HTMLButtonElement>(".cms-list__more")?.click();
    tool("down").click();
    await settle();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    expect(document.activeElement).toBe(tool("down"));
  });

  test.each(["touch", "pen"])(
    "D5, Q5: a %s press on a chip that moves is no chip drag (only a mouse drags)",
    async (kind) => {
      await mount();
      const set = chips()[1]?.parentElement as HTMLElement;
      const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
      Object.assign(down, { pointerType: kind, button: 0, pointerId: 1, clientX: 0, clientY: 0 });
      chips()[1]?.dispatchEvent(down);
      const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
      Object.assign(move, { pointerId: 1, clientX: 300, clientY: 0 });
      document.dispatchEvent(move);
      expect(set.hasAttribute("data-dragging")).toBe(false);
      const up = new Event("pointerup", { bubbles: true }) as Event & Record<string, unknown>;
      Object.assign(up, { pointerId: 1, clientX: 300, clientY: 0 });
      document.dispatchEvent(up);
      await settle();
      expect(arrayCalls).toEqual([]);
      expect(chipNames()[1]).toBe("2Harbour");
    },
  );
});

describe("what the shell owns, and gives back (bounds)", () => {
  test("one ResizeObserver per list, one capture scroll listener, all released by Done", async () => {
    const observers: { observed: Element[]; disconnected: boolean }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        record = { observed: [] as Element[], disconnected: false };
        constructor() {
          observers.push(this.record);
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
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    await mount();
    const scroll = (calls: unknown[][]) => calls.filter((call) => call[0] === "scroll");
    expect(scroll(added.mock.calls)).toHaveLength(1);
    expect(scroll(added.mock.calls)[0]?.[2]).toMatchObject({ capture: true, passive: true });
    const listObservers = observers.filter((entry) => entry.observed.includes(list()));
    expect(listObservers).toHaveLength(1);
    [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
      .find((node) => node.textContent === "Done")
      ?.click();
    expect(scroll(removed.mock.calls)).toHaveLength(1);
    const bar = document.querySelector(".cms-bar");
    expect(
      observers
        .filter((entry) => entry.observed.includes(list()) || (bar && entry.observed.includes(bar)))
        .every((entry) => entry.disconnected),
    ).toBe(true);
  });

  test("the list's one observer watches the list and the strip, no ancestor (D4): a strip that changes width is centred again (R2)", async () => {
    const observers: Element[][] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        seen: Element[] = [];
        constructor() {
          observers.push(this.seen);
        }
        observe(node: Element) {
          this.seen.push(node);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    await mount();
    const mine = observers.filter((seen) => seen.includes(list()));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual([list(), strip()]);
  });

  test("the bar is watched once for every stack list: one observer on the bar, not one per list", async () => {
    document.body.innerHTML = `<main id="page">${render()}${render()}</main>`;
    const observers: Element[][] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        seen: Element[] = [];
        constructor() {
          observers.push(this.seen);
        }
        observe(node: Element) {
          this.seen.push(node);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    await mount();
    const bar = document.querySelector(".cms-bar") as Element;
    expect(observers.filter((seen) => seen.includes(bar))).toHaveLength(1);
  });
});

describe("console warnings, once per kind per list (P29, F11)", () => {
  test("an unknown layout is ignored with one warning and the list is dressed as a plain list (P1)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    list().setAttribute("data-edit-list-layout", "track");
    await mount();
    expect(list().classList.contains("cms-list--stack")).toBe(false);
    expect(list().querySelector(".cms-item__tools")).not.toBeNull();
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

describe("placement is written as custom properties from the boxes read (D4, P13, P14, D3)", () => {
  const box = (l: number, t: number, w: number, h: number) =>
    ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t, toJSON() {} }) as DOMRect;

  /** The list fills a 1280 x 800 window: its box, its client box and the strip's own size are what the shell reads. */
  function layOut(fields: Record<string, DOMRect> = {}) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const el = list();
    for (const [name, value] of [
      ["clientWidth", 1280],
      ["clientHeight", 800],
      ["offsetWidth", 1280],
    ] as const)
      Object.defineProperty(el, name, { configurable: true, get: () => value });
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === el) return box(0, 0, 1280, 800);
      if (this.classList.contains("cms-list__index")) return box(0, 0, 600, 56);
      if (this.classList.contains("cms-list__tag")) return box(0, 0, 100, 27);
      const address = this.getAttribute("data-edit-field") ?? "";
      const found = fields[address.slice(address.indexOf(":") + 1)];
      return found ?? real.call(this);
    });
  }

  /**
   * A laid-out strip whose rows scroll: each chip 100px wide, the chips' row 300px wide once paint has capped the strip
   * (`--cms-strip-max`), and as wide as all its chips before (a strip not yet sized is max-content). `scrollLeft` is
   * clamped to the row as a browser clamps it. The tools' row is `tools` px of content in 200. Matched by class, so a
   * re-dress's new nodes are laid out too.
   */
  function layOutRows(tools = 200): () => void {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const scrolled = new WeakMap<Element, number>();
    const sized = (node: Element) =>
      (node.closest(".cms-list__index") as HTMLElement | null)?.style.getPropertyValue("--cms-strip-max") !== "";
    const count = (node: Element) => node.querySelectorAll(".cms-list__chip").length;
    const content = (node: Element): number | undefined =>
      node.classList.contains("cms-list__chips")
        ? count(node) * 100
        : node.classList.contains("cms-list__tools")
          ? tools
          : undefined;
    const width = (node: Element): number | undefined => {
      if (node.matches("[data-edit-list]")) return 1280;
      if (node.classList.contains("cms-list__chips")) return sized(node) ? 300 : count(node) * 100;
      if (node.classList.contains("cms-list__tools")) return 200;
      return undefined;
    };
    const lookup = (name: string) => {
      for (let proto: object | null = HTMLElement.prototype; proto; proto = Object.getPrototypeOf(proto)) {
        const found = Object.getOwnPropertyDescriptor(proto, name);
        if (found) return found;
      }
      return undefined;
    };
    const originals = new Map<string, PropertyDescriptor | undefined>();
    const own = new Map<string, PropertyDescriptor | undefined>();
    const define = (
      name: string,
      get: (node: HTMLElement) => number | undefined,
      set?: (node: HTMLElement, v: number) => boolean,
    ) => {
      const original = lookup(name);
      originals.set(name, original);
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
    define("offsetWidth", (node) => (node.matches("[data-edit-list]") ? 1280 : undefined));
    define("clientHeight", (node) => (node.matches("[data-edit-list]") ? 800 : undefined));
    define("scrollWidth", content);
    define(
      "scrollLeft",
      (node) => (content(node) === undefined ? undefined : Math.min(scrolled.get(node) ?? 0, max(node))),
      (node, value) => {
        if (content(node) === undefined) return false;
        scrolled.set(node, Math.min(Math.max(value, 0), max(node)));
        return true;
      },
    );
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.matches("[data-edit-list]")) return box(0, 0, 1280, 800);
      if (this.classList.contains("cms-list__index")) return box(0, 0, 600, 56);
      if (this.classList.contains("cms-list__tag")) return box(0, 0, 100, 27);
      if (this.classList.contains("cms-list__chips")) return box(0, 0, width(this) ?? 0, 40);
      if (this.classList.contains("cms-list__chip")) {
        const row = this.closest(".cms-list__chips") as HTMLElement;
        const index = [...row.querySelectorAll(".cms-list__chip")].indexOf(this);
        return box(index * 100 - row.scrollLeft, 0, 100, 40);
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
  const chipRow = () => strip().querySelector<HTMLElement>(".cms-list__chips") as HTMLElement;

  test("D1, Q7: after a rebuild the current chip is scrolled in with the previous one peeking, once paint has sized the strip", async () => {
    await mount();
    const restore = layOutRows();
    try {
      window.dispatchEvent(new Event("resize"));
      await settle();
      chips()[1]?.click();
      tool("down").click();
      await settle();
      expect(current()).toBe(2);
      // The third chip starts at 200: scrolled so it starts 46px in, the second chip peeking before it.
      expect(chipRow().scrollLeft).toBe(200 - 46);
    } finally {
      restore();
    }
  });

  test("D1, Q7: a paint that changes the chips' size scrolls the current chip in again; one that doesn't leaves the editor's scroll", async () => {
    await mount();
    const restore = layOutRows();
    try {
      window.dispatchEvent(new Event("resize"));
      await settle();
      chips()[3]?.click();
      await settle();
      const shown = chipRow().scrollLeft;
      expect(shown).toBe(200);
      // The editor scrolls the chips back: a paint with the same sizes keeps their scroll.
      chipRow().scrollLeft = 0;
      chipRow().dispatchEvent(new Event("scroll"));
      await settle();
      expect(chipRow().scrollLeft).toBe(0);
    } finally {
      restore();
    }
  });

  test("D3: the phone's open tools row, when it scrolls, has the chips' fade at its scrolled edges (Q7)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(hover: none)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    await mount();
    const restore = layOutRows(400);
    try {
      strip().querySelector<HTMLButtonElement>(".cms-list__more")?.click();
      window.dispatchEvent(new Event("resize"));
      await settle();
      const row = strip().querySelector<HTMLElement>(".cms-list__tools") as HTMLElement;
      expect(row.hasAttribute("data-cue-left")).toBe(false);
      expect(row.hasAttribute("data-cue-right")).toBe(true);
      row.scrollLeft = 200;
      row.dispatchEvent(new Event("scroll"));
      await settle();
      expect(row.hasAttribute("data-cue-left")).toBe(true);
      expect(row.hasAttribute("data-cue-right")).toBe(false);
    } finally {
      restore();
    }
  });

  test("D3: tools that fit their row have no fade", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(hover: none)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    await mount();
    const restore = layOutRows(200);
    try {
      strip().querySelector<HTMLButtonElement>(".cms-list__more")?.click();
      window.dispatchEvent(new Event("resize"));
      await settle();
      const row = strip().querySelector<HTMLElement>(".cms-list__tools") as HTMLElement;
      expect(row.hasAttribute("data-cue-left")).toBe(false);
      expect(row.hasAttribute("data-cue-right")).toBe(false);
    } finally {
      restore();
    }
  });

  test("the frame is the list's box inside the pad, and the strip sits at the bottom centre", async () => {
    await mount();
    layOut();
    list().ownerDocument.defaultView?.dispatchEvent(new Event("resize"));
    await settle();
    const frame = list().querySelector<HTMLElement>(".cms-list__frame") as HTMLElement;
    expect(frame.hasAttribute("data-undrawn")).toBe(false);
    expect(frame.style.getPropertyValue("--cms-stack-left")).toBe("12px");
    expect(frame.style.getPropertyValue("--cms-stack-width")).toBe("1256px");
    expect(strip().style.getPropertyValue("--cms-strip-left")).toBe("340px");
    expect(strip().style.getPropertyValue("--cms-strip-top")).toBe("720px");
    expect(strip().getAttribute("data-dock")).toBe("bottom");
  });

  test("code review round 6 finding 2, D4: the window is its client box, so a classic scrollbar doesn't cover the frame or the strip", async () => {
    await mount();
    layOut();
    // A 15px scrollbar on each axis: innerWidth/innerHeight count it, the root's client box doesn't.
    const root = document.documentElement;
    Object.defineProperty(root, "clientWidth", { configurable: true, get: () => 1265 });
    Object.defineProperty(root, "clientHeight", { configurable: true, get: () => 785 });
    try {
      window.dispatchEvent(new Event("resize"));
      await settle();
      const frame = list().querySelector<HTMLElement>(".cms-list__frame") as HTMLElement;
      // 12px in from the client box's right edge (1265 - 12), and its bottom (785 - 12).
      expect(frame.style.getPropertyValue("--cms-stack-left")).toBe("12px");
      expect(frame.style.getPropertyValue("--cms-stack-width")).toBe("1241px");
      expect(frame.style.getPropertyValue("--cms-stack-height")).toBe("761px");
    } finally {
      delete (root as unknown as Record<string, unknown>).clientWidth;
      delete (root as unknown as Record<string, unknown>).clientHeight;
    }
  });

  /**
   * The list at 100,100, 800 x 500, inside a 1280 x 800 window, so the window's margin never reaches the frame. `clip`:
   * its parent clips (`overflow: hidden`) to a smaller box, which D4 no longer reads.
   */
  function layOutInset(clip?: DOMRect) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const el = list();
    const parent = el.parentElement as HTMLElement;
    const sizes = [
      [el, 800, 500],
      [parent, clip?.width ?? 1280, clip?.height ?? 800],
    ] as const;
    for (const [node, width, height] of sizes)
      for (const [name, value] of [
        ["clientWidth", width],
        ["clientHeight", height],
        ["offsetWidth", width],
      ] as const)
        Object.defineProperty(node, name, { configurable: true, get: () => value });
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === el) return box(100, 100, 800, 500);
      if (this === parent) return clip ?? box(0, 0, 1280, 800);
      if (this.classList.contains("cms-list__index")) return box(0, 0, 600, 56);
      if (this.classList.contains("cms-list__tag")) return box(0, 0, 100, 27);
      return real.call(this);
    });
  }
  const frameBox = () => {
    const frame = list().querySelector<HTMLElement>(".cms-list__frame") as HTMLElement;
    return ["left", "top", "width", "height"].map((name) => frame.style.getPropertyValue(`--cms-stack-${name}`));
  };

  test("D4: the frame is the list's own padding box inset by the pad, wherever the list sits in the window", async () => {
    await mount();
    layOutInset();
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(frameBox()).toEqual(["12px", "12px", "776px", "476px"]);
  });

  test("D4: an ancestor that clips smaller than the list doesn't clamp the frame: the list's box is the slideshow", async () => {
    const style = document.createElement("style");
    style.textContent = "#page { overflow: hidden; }";
    document.head.append(style);
    try {
      await mount();
      layOutInset(box(300, 200, 200, 200));
      window.dispatchEvent(new Event("resize"));
      await settle();
      expect(frameBox()).toEqual(["12px", "12px", "776px", "476px"]);
      expect(strip().hasAttribute("data-undrawn")).toBe(false);
    } finally {
      style.remove();
    }
  });

  test("D4, P13: the list's own radius insets the frame by 0.3 of it, whether or not the list clips", async () => {
    const style = document.createElement("style");
    style.textContent = `[data-edit-list] { border-top-left-radius: 60px; border-top-right-radius: 60px;
      border-bottom-right-radius: 60px; border-bottom-left-radius: 60px; }`;
    document.head.append(style);
    try {
      await mount();
      layOutInset();
      window.dispatchEvent(new Event("resize"));
      await settle();
      expect(frameBox()).toEqual(["18px", "18px", "764px", "464px"]);
    } finally {
      style.remove();
    }
  });

  test("D3: a field under the bottom strip, in any item, docks the strip at the top for the whole list", async () => {
    await mount();
    layOut({ "hero[_key=s4].caption": box(40, 740, 400, 40) });
    list().ownerDocument.defaultView?.dispatchEvent(new Event("resize"));
    await settle();
    expect(strip().getAttribute("data-dock")).toBe("top");
    chips()[1]?.click();
    await settle();
    expect(strip().getAttribute("data-dock")).toBe("top");
  });

  test("no inline style but custom properties (CSP)", async () => {
    await mount();
    layOut();
    window.dispatchEvent(new Event("resize"));
    await settle();
    const styled = [...document.querySelectorAll<HTMLElement>("[style]")].filter((node) => list().contains(node));
    expect(styled.length).toBeGreaterThan(0);
    for (const node of styled) expect(node.getAttribute("style")).toMatch(/^(\s*--[\w-]+:[^;]+;?)+\s*$/);
  });

  test("a list with no box draws nothing and is measured again on the next paint (F7)", async () => {
    await mount();
    expect(strip().hasAttribute("data-undrawn")).toBe(true);
    layOut();
    list().ownerDocument.defaultView?.dispatchEvent(new Event("resize"));
    await settle();
    expect(strip().hasAttribute("data-undrawn")).toBe(false);
  });
});

describe("a chip's name is read again when its label field changes (F9)", () => {
  test("a label field edited on the page shows in its chip at the next paint", async () => {
    await mount();
    const title = items()[2]?.querySelector("h2") as HTMLElement;
    title.textContent = "Brick kiln";
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(chipNames()[2]).toBe("3Brick kiln");
  });
});

describe("the strip's state has one writer (S1 to S7, code review round 1)", () => {
  let touch: boolean;
  /** The list's box: laid out, so every paint is drawn and its layout (not a guess) decides compact. */
  let listBox: DOMRect;
  const box = (l: number, t: number, w: number, h: number) =>
    ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t, toJSON() {} }) as DOMRect;
  beforeEach(() => {
    touch = false;
    listBox = box(0, 0, 1280, 800);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.matches("[data-edit-list]")) return listBox;
      if (this.classList.contains("cms-list__index")) return box(0, 0, 600, 56);
      if (this.classList.contains("cms-list__tag")) return box(0, 0, 100, 27);
      return real.call(this);
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(hover: none)" && touch,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  const buttons = () => [...strip().querySelectorAll<HTMLButtonElement>("button")];
  const stops = () => buttons().filter((node) => node.tabIndex === 0);
  const more = () => strip().querySelector<HTMLButtonElement>(".cms-list__more");
  const close = () => strip().querySelector<HTMLButtonElement>(".cms-list__close") as HTMLButtonElement;
  const toolsGroup = () => strip().querySelector<HTMLElement>('[role="group"]') as HTMLElement;
  /** S2, read from what the strip shows: which buttons a Tab stop or an arrow may reach now. */
  const reachable = (node: HTMLButtonElement): boolean => {
    if (!strip().contains(node) || node.closest("[hidden]")) return false;
    const compact = strip().hasAttribute("data-compact");
    const open = strip().hasAttribute("data-tools-open");
    const hasCurrent = current() >= 0;
    if (node.classList.contains("cms-list__more")) return compact && !open && hasCurrent;
    if (node.classList.contains("cms-list__close")) return compact && open;
    if (node.classList.contains("cms-list__tool")) return hasCurrent && (!compact || open);
    return !(compact && open);
  };
  /** S3 and S1: exactly one Tab stop, reachable, and `aria-expanded` saying what `data-tools-open` says. */
  const expectSound = (label = "") => {
    expect(stops(), `${label}: one Tab stop`).toHaveLength(1);
    expect(reachable(stops()[0] as HTMLButtonElement), `${label}: the Tab stop is reachable`).toBe(true);
    const node = more();
    if (node)
      expect(node.getAttribute("aria-expanded"), `${label}: aria-expanded`).toBe(
        String(strip().hasAttribute("data-tools-open")),
      );
  };
  const flipCompact = async (on: boolean) => {
    touch = on;
    window.dispatchEvent(new Event("resize"));
    await settle();
  };

  test("finding 1, S3: the Tab stop on a tool moves to the current chip when the strip turns compact", async () => {
    await mount();
    tool("down").focus();
    expect(stops()).toEqual([tool("down")]);
    await flipCompact(true);
    expect(strip().hasAttribute("data-compact")).toBe(true);
    expectSound("compact");
    expect(stops()).toEqual([chips()[0]]);
  });

  test("finding 1, S3: a re-dress with the phone's tools open puts the Tab stop where the open row is, not on a hidden chip", async () => {
    touch = true;
    await mount();
    more()?.click();
    tool("duplicate").click();
    await settle();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    expectSound("after the re-dress");
  });

  test("D1: a layout flip closes the phone's tools, so after widening Escape is no longer swallowed", async () => {
    touch = true;
    await mount();
    more()?.click();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    await flipCompact(false);
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
    expect(more()?.getAttribute("aria-expanded")).toBe("false");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    tool("down").dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    // And back to compact: the tools stay closed, the chips show.
    await flipCompact(true);
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
    expectSound("compact again");
  });

  test("code review round 4 finding 2, D1: a paint that draws nothing keeps the layout, so a narrow window's open tools stay open", async () => {
    // No touch: a frame narrower than the strip's full row is what makes the strip compact.
    listBox = box(0, 0, 400, 800);
    await mount();
    expect(strip().hasAttribute("data-compact")).toBe(true);
    more()?.click();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    // The list loses its box (a carousel hides it, a tab panel closes): the paint draws nothing, and is no flip.
    listBox = box(0, 0, 0, 0);
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(strip().hasAttribute("data-undrawn")).toBe(true);
    expect(strip().hasAttribute("data-compact")).toBe(true);
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    // Drawn again at the same width: still the same layout, the tools still open.
    listBox = box(0, 0, 400, 800);
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(strip().hasAttribute("data-undrawn")).toBe(false);
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    expectSound("drawn again");
  });

  test("D1: a write pressed in the phone's tools keeps them open, Earlier three times in a row", async () => {
    touch = true;
    await mount();
    chips()[3]?.click();
    more()?.click();
    for (const expected of [2, 1, 0]) {
      tool("up").focus();
      tool("up").click();
      await settle();
      expect(current()).toBe(expected);
      expect(strip().hasAttribute("data-tools-open")).toBe(true);
      expectSound(`at ${expected}`);
    }
  });

  test("finding 2, S6: a drag that ends with no click doesn't swallow the next keyboard activation of a chip", async () => {
    await mount();
    const set = chips()[3]?.parentElement as HTMLElement;
    const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(down, { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    chips()[3]?.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(move, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(move);
    expect(set.hasAttribute("data-dragging")).toBe(true);
    // Escape ends the drag; no pointer click follows on the chip.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    // A keyboard activation: the button's click with detail 0.
    chips()[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(current()).toBe(1);
  });

  test("S6: the pointer click a drag's release makes on its chip is still swallowed", async () => {
    await mount();
    const chip = chips()[3] as HTMLButtonElement;
    const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(down, { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    chip.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(move, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(move);
    const up = new Event("pointerup", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(up, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(up);
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(current()).toBe(0);
  });

  test("code review round 3 finding 2, S7: after a chip drag, focus lost to the re-dress goes to the moved item's chip, not a tool", async () => {
    await mount();
    const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(down, { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    chips()[1]?.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(move, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(move);
    const up = new Event("pointerup", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(up, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(up);
    await settle();
    expect(arrayCalls).toHaveLength(1);
    // The drag moved "Harbour" to the end; the first item stays current (a drop never switches).
    expect(chipNames()).toEqual(["1Salt flats", "2Kiln room", "3Market", "4Lisbon", "5Harbour"]);
    expect(current()).toBe(0);
    expect(document.activeElement).toBe(chips()[4]);
  });

  /**
   * A mouse press on `chip` (which a browser focuses), then a drag to `clientX`s. Moving the chip's node blurs it in a
   * browser (focus falls to the body); happy-dom doesn't, so the blur is made here. e2e proves it in Chromium.
   */
  const dragChip = (chip: HTMLButtonElement, ...xs: number[]) => {
    const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(down, { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    chip.focus();
    chip.dispatchEvent(down);
    for (const clientX of xs) {
      const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
      Object.assign(move, { pointerId: 1, clientX, clientY: 0 });
      document.dispatchEvent(move);
    }
    expect(chip.parentElement?.hasAttribute("data-dragging")).toBe(true);
    chip.blur();
    expect(document.activeElement).toBe(document.body);
  };
  const pointer = (type: string, clientX: number) => {
    const event = new Event(type, { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(event, { pointerId: 1, clientX, clientY: 0 });
    document.dispatchEvent(event);
  };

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
    pointer("pointercancel", 300);
    expect(document.activeElement).toBe(chip);
  });

  test("code review round 6 finding 1, S7: a chip dropped where it started writes nothing and keeps focus on it", async () => {
    await mount();
    const chip = chips()[0] as HTMLButtonElement;
    // To the end, then back to the start: the order is the one it began with.
    dragChip(chip, 300, -10);
    pointer("pointerup", -10);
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
    pointer("pointerup", 300);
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
    const down = new Event("pointerdown", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(down, { pointerType: "mouse", button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    button.dispatchEvent(down);
    const move = new Event("pointermove", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(move, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(move);
    expect(set.hasAttribute("data-dragging")).toBe(false);
    const up = new Event("pointerup", { bubbles: true }) as Event & Record<string, unknown>;
    Object.assign(up, { pointerId: 1, clientX: 300, clientY: 0 });
    document.dispatchEvent(up);
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(chipNames()[0]).toBe("1Salt flats");
  });

  test("finding 3, S1: aria-expanded on the more button follows data-tools-open through the re-dress a write causes", async () => {
    touch = true;
    await mount();
    more()?.click();
    tool("down").click();
    await settle();
    expect(strip().hasAttribute("data-tools-open")).toBe(true);
    expect(more()?.getAttribute("aria-expanded")).toBe("true");
  });

  test("finding 4, S4: a list without canAct has no more button, so the phone's tools can't open", async () => {
    slides = slides.map(({ title, caption }) => ({ title, caption }));
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    touch = true;
    await mount();
    expect(strip().hasAttribute("data-compact")).toBe(true);
    const node = more();
    expect(node === null || node.closest("[hidden]") !== null).toBe(true);
    node?.click();
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
    expectSound("no canAct");
  });

  test("finding 5, S7: an Add that lands while the editor is on another chip gives focus back to that chip, not to a tool", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().focus();
    addButton().click();
    await settle();
    // The editor chooses the second item while the Add is on its way; the swap replaces the chip they are on.
    chips()[1]?.focus();
    chips()[1]?.click();
    release();
    await settle();
    expect(chips()).toHaveLength(6);
    expect(current()).toBe(1);
    expect(document.activeElement).toBe(chips()[1]);
  });

  test("S7: focus the editor put outside the list stays there when an Add lands on another item", async () => {
    await mount();
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    addButton().click();
    await settle();
    chips()[1]?.click();
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    release();
    await settle();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test("finding 6, S5: with no item left the tools are hidden and unreachable, and the strip says it is empty", async () => {
    slides = slides.slice(0, 1);
    document.body.innerHTML = `<main id="page">${render()}</main>`;
    await mount();
    tool("remove").focus();
    tool("remove").click();
    await settle();
    expect(chips()).toHaveLength(0);
    expect(toolsGroup().closest("[hidden]")).not.toBeNull();
    expect(strip().hasAttribute("data-empty")).toBe(true);
    expect(strip().hasAttribute("data-tools-open")).toBe(false);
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
            await flipCompact(!touch);
            // D1: a layout flip closes the phone's tools.
            expect(strip().hasAttribute("data-tools-open"), `seed ${seed}: closed after a flip`).toBe(false);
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
            // Every write detaches and dresses the list again (F3): Add is the one that works on an empty list too.
            if (reachable(addButton())) {
              addButton().focus();
              addButton().click();
              await settle();
            }
            break;
          default:
            break;
        }
        await settle();
        expectSound(`seed ${seed}: ${steps.join(", ")}`);
      }
    },
    20_000,
  );
});
