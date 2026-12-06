// @vitest-environment happy-dom
// Value lists (#68, docs/specs/artefacts/2026-12-value-lists-contract.md): the shell, one test per kind of effect. The
// move rule itself (which index pair a press resolves to) is proved in value-move.test.ts, not here. happy-dom proves
// no layout, focus or drag behaviour of a real browser.
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import { editable, type EditableListAttrs } from "../editable.ts";
import { applyArrayOp, parsePath } from "../path.ts";
import type { ArrayOp } from "../types.ts";
import { mountEditor } from "./index.ts";
import type { EditorHandle, EditorOptions } from "./types.ts";
import { Toast } from "./ui.ts";

const KEY = "settings/site";
const LIST = `${KEY}:project_order`;
const NAMES: Record<string, string> = {
  "projects/atlas": "Atlas",
  "projects/scout": "Scout",
  "projects/harbor": "Harbor",
  "projects/old-pilot": "Old pilot",
  "projects/lumen": "Lumen",
  "projects/orchard": "Orchard",
  "projects/ember": "Ember",
  "projects/fable": "Fable",
};

/** The server's state. */
let stored: unknown[];
let published: unknown[];
let version: number;
/** The projects the page shows: the lead first, then the stored order, then unlisted ones. */
let members: string[];
let lead: string | undefined;
let inert: Set<string>;
/** Each card in a wrapper of the host's: the items share no parent. */
let wrapped: boolean;
let listAttrs: EditableListAttrs;
/** Replaces the whole list markup, for the warning cases. */
let markup: (() => string) | undefined;
let arrayCalls: { op: ArrayOp; expectedVersion: unknown }[];
let arrayGate: Promise<void> | undefined;
/** The array write is answered with a conflict (another editor wrote first), after `arrayGate`. */
let arrayConflict: boolean;
/** Holds every page request until it resolves. */
let pageGate: Promise<void> | undefined;
/** Holds every summaries read (`GET /documents`) until it resolves. */
let summariesGate: Promise<void> | undefined;
let pageRequests: number;
let handle: EditorHandle | undefined;

const attrs = (record: Record<string, string>) =>
  Object.entries(record)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");

function card(slug: string, index: number | undefined): string {
  const item = index === undefined ? {} : editable(KEY).item("project_order", slug, index, { label: NAMES[slug] });
  const title = editable(slug)("title", "text");
  const node = `<article class="card"${attrs(item)}${inert.has(slug) ? " inert" : ""}><h3${attrs(title)}>${NAMES[slug]}</h3></article>`;
  return wrapped ? `<div class="cell">${node}</div>` : node;
}

function renderList(): string {
  if (markup) return markup();
  const strings = stored.filter((value): value is string => typeof value === "string");
  const listed = strings.filter((value) => value !== lead && members.includes(value));
  const unlisted = members.filter((value) => value !== lead && !strings.includes(value));
  const cards = [
    ...(lead && members.includes(lead) ? [card(lead, undefined)] : []),
    ...listed.map((value) => card(value, strings.indexOf(value))),
    ...unlisted.map((value, at) => card(value, strings.length + at)),
  ];
  return `<div${attrs(editable(KEY).list("project_order", listAttrs))}>${cards.join("")}</div>`;
}

function wireDocument() {
  return {
    id: 1,
    key: KEY,
    type: "settings",
    slug: "site",
    payload: { project_order: stored },
    isDraft: true,
    publishedAt: null,
    draftUpdatedAt: null,
    previousSlugs: [],
    retiredAt: null,
    version,
    scheduledAt: null,
  };
}

function projectDocument(key: string) {
  return { ...wireDocument(), id: 2, key, type: "project", payload: { title: NAMES[key] }, version: 1 };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, location.href);
      const route = `${init.method ?? "GET"} ${url.pathname}`;
      if (route === "GET /api/content/documents") {
        if (summariesGate) await summariesGate;
        const keys = (url.searchParams.get("keys") ?? "").split(",");
        const summary = (key: string) => ({
          key,
          type: key === KEY ? "settings" : "project",
          version: key === KEY ? version : 1,
          isDraft: true,
          draftUpdatedAt: null,
          publishedAt: null,
          access: { edit: true, publish: true },
        });
        return json({
          documents: Object.fromEntries(
            keys.filter((key) => key === KEY || key in NAMES).map((key) => [key, summary(key)]),
          ),
        });
      }
      if (route === "GET /api/content/document") {
        const key = url.searchParams.get("key") ?? "";
        return json({ document: key === KEY ? wireDocument() : projectDocument(key), publishedPayload: null });
      }
      if (route === "POST /api/content/array") {
        const body = JSON.parse(String(init.body)) as { op: ArrayOp; expectedVersion: unknown; path: string };
        arrayCalls.push({ op: body.op, expectedVersion: body.expectedVersion });
        if (arrayGate) await arrayGate;
        if (arrayConflict) {
          version += 1;
          return json({ error: { code: "conflict", message: "Version mismatch", current: wireDocument() } }, 409);
        }
        stored = applyArrayOp({ project_order: stored }, parsePath(body.path), body.op).project_order;
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route === "POST /api/content/discard") {
        stored = [...published];
        version += 1;
        return json({ document: wireDocument() });
      }
      if (route.startsWith("GET ") && !url.pathname.startsWith("/api/")) {
        pageRequests += 1;
        if (pageGate) await pageGate;
        return new Response(`<!doctype html><html><body><main id="page">${renderList()}</main></body></html>`);
      }
      return json({ error: { code: "not_found", message: "none" } }, 404);
    }),
  );
}

async function settle(): Promise<void> {
  for (let round = 0; round < 15; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(extra: EditorOptions = {}): Promise<void> {
  handle = mountEditor(extra);
  await handle.ready;
  await settle();
}

function rerender(): void {
  document.body.innerHTML = `<main id="page">${renderList()}</main>`;
}

const list = () => document.querySelector<HTMLElement>(`[data-edit-list="${LIST}"]`) as HTMLElement;
const cards = () => [...list().querySelectorAll<HTMLElement>("article")];
const names = () => cards().map((node) => node.querySelector("h3")?.textContent);
const cardOf = (name: string) => cards().find((node) => node.querySelector("h3")?.textContent === name) as HTMLElement;
const tool = (name: string, action: string) =>
  cardOf(name).querySelector<HTMLButtonElement>(`.cms-item__tools [data-action="${action}"]`) as HTMLButtonElement;
const band = (name: string) => cardOf(name).querySelector(".cms-item__band") as HTMLElement;
const toolsOf = (name: string) => cardOf(name).querySelector(".cms-item__tools") as HTMLElement;
const actionsOf = (name: string) =>
  [...cardOf(name).querySelectorAll<HTMLElement>(".cms-item__tools [data-action]")].map((node) => node.dataset.action);

const pressDone = () =>
  [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")]
    .find((node) => node.textContent === "Done")
    ?.click();

let warn: MockInstance<typeof console.warn>;
const warnings = () => warn.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  stored = [
    "projects/atlas",
    "projects/scout",
    "projects/harbor",
    "projects/old-pilot",
    "projects/lumen",
    "projects/orchard",
  ];
  published = [...stored];
  version = 4;
  members = ["projects/atlas", "projects/scout", "projects/harbor", "projects/lumen", "projects/orchard"];
  lead = "projects/atlas";
  inert = new Set();
  wrapped = false;
  listAttrs = { label: "Projects", noun: "project", plural: "projects", keyBy: "value" };
  markup = undefined;
  arrayCalls = [];
  arrayGate = undefined;
  arrayConflict = false;
  pageGate = undefined;
  summariesGate = undefined;
  pageRequests = 0;
  sessionStorage.clear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  rerender();
  installFetch();
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("scan: what a value list dresses (D2, checklist items 1 and 2)", () => {
  test("each orderable item gets the handle, Move up and Move down, and nothing else; the list has no Add or Undo", async () => {
    members = [...members, "projects/ember"];
    rerender();
    await mount();
    expect(list().classList.contains("cms-list")).toBe(true);
    for (const name of ["Scout", "Harbor", "Lumen", "Orchard"]) expect(actionsOf(name)).toEqual(["grip", "up", "down"]);
    expect(list().querySelector(".cms-list__add, .cms-list__undo")).toBeNull();
    expect(list().querySelector(".cms-list__tag")?.textContent).toBe("Projects · 4");
  });

  test("the pinned lead, an unstored value and an inert item get no toolbar and are not counted", async () => {
    members = [...members, "projects/ember"];
    inert = new Set(["projects/lumen"]);
    rerender();
    await mount();
    expect(cardOf("Atlas").querySelector(".cms-root")).toBeNull();
    expect(cardOf("Ember").querySelector(".cms-item__tools")).toBeNull();
    expect(cardOf("Lumen").querySelector(".cms-item__tools")).toBeNull();
    expect(list().querySelector(".cms-list__tag")?.textContent).toBe("Projects · 3");
    expect(cardOf("Orchard").querySelector('[role="toolbar"]')?.getAttribute("aria-label")).toBe(
      "Orchard, 3 of 3: actions",
    );
    expect(tool("Orchard", "down").getAttribute("aria-disabled")).toBe("true");
    expect(tool("Scout", "up").getAttribute("aria-disabled")).toBe("true");
  });

  test("an item is named by its label, else by noun and position among orderable items", async () => {
    markup = () =>
      `<div${attrs(editable(KEY).list("project_order", listAttrs))}>${card("projects/atlas", undefined)}<article data-edit-item="${KEY}:project_order.1" data-edit-item-value="projects/scout"><h3>Scout</h3></article>${card("projects/harbor", 2)}</div>`;
    rerender();
    await mount();
    expect(tool("Scout", "down").getAttribute("aria-label")).toBe("Move project 1 down");
    expect(tool("Harbor", "up").getAttribute("aria-label")).toBe("Move Harbor up");
  });

  test("one item shows its toolbar with both moves inert; an empty list shows the outline and the tag only", async () => {
    members = ["projects/atlas", "projects/scout"];
    rerender();
    await mount();
    expect(tool("Scout", "up").getAttribute("aria-disabled")).toBe("true");
    expect(tool("Scout", "down").getAttribute("aria-disabled")).toBe("true");
    handle?.destroy();
    members = ["projects/atlas"];
    rerender();
    await mount();
    expect(list().querySelector(".cms-list__tag")?.textContent).toBe("Projects · 0");
    expect(list().querySelector(".cms-item__tools, .cms-list__add, .cms-list__empty")).toBeNull();
  });
});

describe("the outline is the list element's own box (ruled in review round 1, A; revised in round 2)", () => {
  const frame = () => list().querySelector<HTMLElement>(".cms-list__frame") as HTMLElement;
  /** The list's padding box, at 0,0 in the viewport. */
  const sized = (width: number, height: number) => {
    Object.defineProperty(list(), "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(list(), "clientHeight", { configurable: true, get: () => height });
  };
  /** Each named card's border box, [left, top, width, height]; a card not named gets no box (`display: none`). */
  const place = (boxes: Record<string, readonly [number, number, number, number]>) => {
    for (const node of cards()) {
      const box = boxes[node.querySelector("h3")?.textContent ?? ""];
      node.getBoundingClientRect = () => (box ? new DOMRect(...box) : new DOMRect());
    }
  };
  /** One card per line, 300 wide, 100 tall and 20 apart from `top`, skipping `hidden`. */
  const stack = (top: number, hidden: readonly string[] = []) =>
    place(
      Object.fromEntries(
        cards()
          .map((node, index) => [node.querySelector("h3")?.textContent ?? "", index] as const)
          .filter(([name]) => !hidden.includes(name))
          .map(([name, index]) => [name, [0, top + index * 120, 300, 100] as const]),
      ),
    );
  const repaint = async () => {
    window.dispatchEvent(new Event("resize"));
    await settle();
  };

  test("the pinned lead, an inert item and an unstored one are inside it, with no band or toolbar", async () => {
    members = [...members, "projects/ember"];
    inert = new Set(["projects/lumen"]);
    rerender();
    await mount();
    // Atlas (lead), Scout, Harbor, Lumen (inert, display: none), Orchard, Ember (unstored).
    sized(300, 800);
    stack(50, ["Lumen"]);
    await repaint();
    // The list's padding box, 800 tall, with the pad (12) above and below.
    expect(frame().style.getPropertyValue("--cms-frame-top")).toBe("-12px");
    expect(frame().style.getPropertyValue("--cms-frame-height")).toBe("824px");
    for (const name of ["Atlas", "Lumen", "Ember"]) expect(cardOf(name).querySelector(".cms-root")).toBeNull();
  });

  test("an all-unstored list is outlined around its own box", async () => {
    stored = ["projects/old-pilot"];
    members = ["projects/scout", "projects/harbor"];
    lead = undefined;
    rerender();
    await mount();
    expect(list().querySelector(".cms-list__tag")?.textContent).toBe("Projects · 0");
    sized(300, 300);
    stack(50);
    await repaint();
    expect(frame().style.getPropertyValue("--cms-frame-top")).toBe("-12px");
    expect(frame().style.getPropertyValue("--cms-frame-height")).toBe("324px");
  });

  test("a lead without edit.item in a wrapper inside the list is inside it", async () => {
    // section[data-edit-list] > div.grid > article.lead, items…
    markup = () =>
      `<section${attrs(editable(KEY).list("project_order", listAttrs))}><div class="grid">${card("projects/atlas", undefined)}${card("projects/scout", 1)}${card("projects/harbor", 2)}</div></section>`;
    rerender();
    await mount();
    sized(300, 340);
    stack(0);
    await repaint();
    // From the list's top, above the lead (0), to its bottom (340), each with the pad: not from Scout's top (120).
    expect(frame().style.getPropertyValue("--cms-frame-top")).toBe("-12px");
    expect(frame().style.getPropertyValue("--cms-frame-height")).toBe("364px");
    expect(cardOf("Atlas").querySelector(".cms-root")).toBeNull();
  });

  test("a lead spanning two grid rows beside four cards: the cards make two lines of a grid, each with its own bands and toolbars", async () => {
    await mount();
    // Atlas (lead) holds the first column over both rows; Scout and Harbor are the first row, Lumen and Orchard the second.
    sized(940, 220);
    place({
      Atlas: [0, 0, 300, 220],
      Scout: [320, 0, 300, 100],
      Harbor: [640, 0, 300, 100],
      Lumen: [320, 120, 300, 100],
      Orchard: [640, 120, 300, 100],
    });
    await repaint();
    expect(list().classList.contains("cms-list--grid")).toBe(true);
    expect(list().classList.contains("cms-list--row")).toBe(false);
    expect(band("Scout").classList.contains("cms-item__band--top")).toBe(false);
    expect(band("Lumen").classList.contains("cms-item__band--top")).toBe(true);
    expect(band("Orchard").classList.contains("cms-item__band--left")).toBe(true);
    // Lumen's line starts halfway up the 20px gap above it, 10px above its top: the toolbar sits on that line.
    expect(toolsOf("Lumen").style.getPropertyValue("--cms-tools-above")).toBe("10px");
    expect(frame().style.getPropertyValue("--cms-frame-top")).toBe("-12px");
    expect(frame().style.getPropertyValue("--cms-frame-height")).toBe("244px");
    expect(cardOf("Atlas").querySelector(".cms-root")).toBeNull();
  });
});

describe("bands and toolbars stop at cards the chrome doesn't order (value lists contract, rule A2)", () => {
  const sized = (width: number, height: number) => {
    Object.defineProperty(list(), "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(list(), "clientHeight", { configurable: true, get: () => height });
  };
  const place = (boxes: Record<string, readonly [number, number, number, number]>) => {
    for (const node of cards()) {
      const box = boxes[node.querySelector("h3")?.textContent ?? ""];
      node.getBoundingClientRect = () => (box ? new DOMRect(...box) : new DOMRect());
    }
  };
  const repaint = async () => {
    window.dispatchEvent(new Event("resize"));
    await settle();
  };
  /** The band's left and right edges in the list's padding box, from the card's own left (`at`). */
  const edges = (name: string, at: number) => {
    const node = band(name);
    const left = at + Number.parseFloat(node.style.getPropertyValue("--cms-band-left"));
    return { left, right: left + Number.parseFloat(node.style.getPropertyValue("--cms-band-width")) };
  };

  test("a lead first in row 1: the next card's band starts halfway across the gap, with a line on that edge", async () => {
    await mount();
    // Three columns, 300 wide, 20 apart: [Atlas (lead), Scout, Harbor], then [Lumen, Orchard].
    sized(940, 220);
    place({
      Atlas: [0, 0, 300, 100],
      Scout: [320, 0, 300, 100],
      Harbor: [640, 0, 300, 100],
      Lumen: [0, 120, 300, 100],
      Orchard: [320, 120, 300, 100],
    });
    await repaint();
    expect(list().classList.contains("cms-list--grid")).toBe(true);
    expect(edges("Scout", 320).left).toBe(310);
    expect(band("Scout").classList.contains("cms-item__band--left")).toBe(true);
    // Scout's toolbar sits on its band's left edge, past the lead: the pad (12) less the 10 back to the band's edge.
    expect(toolsOf("Scout").style.getPropertyValue("--cms-tools-left")).toBe("2px");
    // Row 2 has nothing beside Lumen: its band reaches the outline, with no line on its left.
    expect(band("Lumen").classList.contains("cms-item__band--left")).toBe(false);
    expect(edges("Lumen", 0).left).toBeLessThan(0);
  });

  test("a lead spanning two rows: both rows' first cards stop halfway across the gap to it", async () => {
    await mount();
    sized(940, 220);
    place({
      Atlas: [0, 0, 300, 220],
      Scout: [320, 0, 300, 100],
      Harbor: [640, 0, 300, 100],
      Lumen: [320, 120, 300, 100],
      Orchard: [640, 120, 300, 100],
    });
    await repaint();
    for (const name of ["Scout", "Lumen"]) {
      expect(edges(name, 320).left).toBe(310);
      expect(band(name).classList.contains("cms-item__band--left")).toBe(true);
    }
  });

  test("an unstored card between two orderable ones: each band stops halfway across the gap to it", async () => {
    members = ["projects/scout", "projects/ember", "projects/harbor"];
    markup = () =>
      `<div${attrs(editable(KEY).list("project_order", listAttrs))}>${card("projects/scout", 1)}${card("projects/ember", 9)}${card("projects/harbor", 2)}</div>`;
    rerender();
    await mount();
    sized(940, 100);
    place({ Scout: [0, 0, 300, 100], Ember: [320, 0, 300, 100], Harbor: [640, 0, 300, 100] });
    await repaint();
    expect(list().classList.contains("cms-list--row")).toBe(true);
    expect(edges("Scout", 0).right).toBe(310);
    expect(edges("Harbor", 640).left).toBe(630);
    expect(band("Harbor").classList.contains("cms-item__band--left")).toBe(true);
    expect(cardOf("Ember").querySelector(".cms-root")).toBeNull();
  });
});

describe("a move that lands after destroy() (ruled in review round 1, C)", () => {
  const hold = () => {
    let release: () => void = () => undefined;
    arrayGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => release();
  };

  test("a move answered with a conflict after destroy() requests no page (review round 2)", async () => {
    await mount();
    const release = hold();
    arrayConflict = true;
    tool("Harbor", "down").click();
    await settle();
    handle?.destroy();
    handle = undefined;
    const before = document.querySelector("main")?.innerHTML;
    release();
    await settle();
    expect(arrayCalls).toHaveLength(1);
    expect(pageRequests).toBe(0);
    expect(document.querySelector("main")?.innerHTML).toBe(before);
  });

  test("a swap queued behind a running one requests no page after destroy() (review round 2)", async () => {
    wrapped = true;
    rerender();
    await mount();
    let answer: () => void = () => undefined;
    pageGate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // Wrapped items: the move swaps the list in from the page, which is held.
    tool("Scout", "down").click();
    await settle();
    expect(pageRequests).toBe(1);
    // A Discard's repaint queues a second swap behind the running one.
    void handle?.api.discard(KEY).catch(() => undefined);
    await settle();
    handle?.destroy();
    handle = undefined;
    const before = document.querySelector("main")?.innerHTML;
    answer();
    await settle();
    expect(pageRequests).toBe(1);
    expect(document.querySelector("main")?.innerHTML).toBe(before);
  });

  test("Move down: the page shows the stored order, with no chrome", async () => {
    await mount();
    const release = hold();
    tool("Harbor", "down").click();
    await settle();
    handle?.destroy();
    handle = undefined;
    release();
    await settle();
    expect(arrayCalls).toHaveLength(1);
    expect(names()).toEqual(["Atlas", "Scout", "Lumen", "Harbor", "Orchard"]);
    expect(list().querySelector(".cms-root")).toBeNull();
    expect(list().classList.contains("cms-list")).toBe(false);
  });

  test("a drop: the page shows the stored order, never the order before the drop", async () => {
    await mount();
    cards().forEach((node, index) => {
      node.getBoundingClientRect = () => new DOMRect(0, index * 100, 300, 100);
    });
    const release = hold();
    const pointer = (type: string, target: Element, clientY = 0) =>
      target.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientY,
        }),
      );
    pointer("pointerdown", tool("Orchard", "grip"));
    pointer("pointermove", list(), 120);
    pointer("pointerup", list());
    await settle();
    handle?.destroy();
    handle = undefined;
    release();
    await settle();
    expect(arrayCalls.map((call) => call.op)).toEqual([{ kind: "move", from: 5, to: 1 }]);
    expect(names()).toEqual(["Atlas", "Orchard", "Scout", "Harbor", "Lumen"]);
    expect(list().querySelector(".cms-root")).toBeNull();
  });
});

describe("a move (D3, checklist item 4)", () => {
  test("Move down writes one move resolved by value, arranges the page's own markup with no page request, and announces", async () => {
    await mount();
    tool("Harbor", "down").click();
    await settle();
    expect(arrayCalls).toEqual([{ op: { kind: "move", from: 2, to: 4 }, expectedVersion: 4 }]);
    expect(stored).toEqual([
      "projects/atlas",
      "projects/scout",
      "projects/old-pilot",
      "projects/lumen",
      "projects/harbor",
      "projects/orchard",
    ]);
    expect(names()).toEqual(["Atlas", "Scout", "Lumen", "Harbor", "Orchard"]);
    expect(pageRequests).toBe(0);
    expect(document.querySelector(".cms-live")?.textContent).toBe("Harbor moved to position 3 of 4.");
    expect(document.activeElement).toBe(tool("Harbor", "down"));
  });

  test("an unstored item stays where it is when the others are arranged", async () => {
    members = ["projects/atlas", "projects/scout", "projects/ember", "projects/harbor"];
    markup = () =>
      `<div${attrs(editable(KEY).list("project_order", listAttrs))}>${card("projects/scout", 1)}${card("projects/ember", 9)}${card("projects/harbor", 2)}</div>`;
    rerender();
    await mount();
    tool("Harbor", "up").click();
    await settle();
    expect(arrayCalls.map((call) => call.op)).toEqual([{ kind: "move", from: 2, to: 1 }]);
    expect(names()).toEqual(["Harbor", "Ember", "Scout"]);
    expect(pageRequests).toBe(0);
  });

  test("items that share no parent are shown by the page instead", async () => {
    wrapped = true;
    rerender();
    await mount();
    tool("Scout", "down").click();
    await settle();
    expect(pageRequests).toBe(1);
    expect(names()).toEqual(["Atlas", "Harbor", "Scout", "Lumen", "Orchard"]);
    expect(list().querySelectorAll(".cms-item__tools")).toHaveLength(4);
  });

  test("a drop names its new neighbour by value", async () => {
    await mount();
    cards().forEach((node, index) => {
      node.getBoundingClientRect = () => new DOMRect(0, index * 100, 300, 100);
    });
    const pointer = (type: string, target: Element, clientY = 0) =>
      target.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientY,
        }),
      );
    pointer("pointerdown", tool("Orchard", "grip"));
    pointer("pointermove", list(), 120);
    pointer("pointerup", list());
    await settle();
    // Before Scout, the first shown item: the pinned lead and the hidden value keep their places.
    expect(arrayCalls.map((call) => call.op)).toEqual([{ kind: "move", from: 5, to: 1 }]);
    expect(names()).toEqual(["Atlas", "Orchard", "Scout", "Harbor", "Lumen"]);
  });

  test("a drag cancelled by a swap writes nothing and announces listBusy (D6)", async () => {
    await mount();
    const announce = vi.spyOn(Toast.prototype, "announce");
    const grip = tool("Orchard", "grip");
    grip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
    expect(cardOf("Orchard").classList.contains("cms-item--dragging")).toBe(true);
    void handle?.api.discard(KEY);
    await settle();
    expect(announce.mock.calls.map((call) => call[0])).toContain("Updating the list…");
    expect(arrayCalls).toEqual([]);
    expect(cardOf("Orchard").classList.contains("cms-item--dragging")).toBe(false);
  });
});

describe("a move that resolves to nothing (D6)", () => {
  test("writes nothing, announces itemMoveGone and catches the page up", async () => {
    published = stored.filter((value) => value !== "projects/lumen");
    await mount();
    const announce = vi.spyOn(Toast.prototype, "announce");
    void handle?.api.discard(KEY);
    // Queued behind the Discard on the document's chain: its neighbour, Lumen, is gone when it goes out.
    tool("Harbor", "down").click();
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(announce.mock.calls.map((call) => call[0])).toContain(
      "Harbor couldn't move: the saved order has changed. The page now shows the latest version.",
    );
    expect(pageRequests).toBeGreaterThan(0);
    // The page's latest version: Lumen is no longer stored, so the host lists it last and the chrome doesn't order it.
    expect(names()).toEqual(["Atlas", "Scout", "Harbor", "Orchard", "Lumen"]);
    expect(cardOf("Lumen").querySelector(".cms-item__tools")).toBeNull();
    expect(list().querySelector(".cms-list__tag")?.textContent).toBe("Projects · 3");
  });
});

describe("warnings, once per list per mount (checklist item 8)", () => {
  const listOpen = (extra: EditableListAttrs = {}) =>
    `<div${attrs(editable(KEY).list("project_order", { ...listAttrs, ...extra }))}>`;
  const plain = (slug: string, index: number, tag = "article", extra = "") =>
    `<${tag} data-edit-item="${KEY}:project_order.${index}" data-edit-item-value="${slug}"${extra}><h3>${NAMES[slug]}</h3></${tag}>`;

  test.each([
    {
      name: "two items with the same value: no actions",
      html: () => `${listOpen()}${plain("projects/scout", 1)}${plain("projects/scout", 1)}</div>`,
      says: "same value",
      actions: false,
    },
    {
      name: "an empty value: no actions",
      html: () => `${listOpen()}${plain("projects/scout", 1)}${plain("", 2)}</div>`,
      says: "empty value",
      actions: false,
    },
    {
      name: "an item without data-edit-item-value: no actions",
      html: () =>
        `${listOpen()}${plain("projects/scout", 1)}<article data-edit-item="${KEY}:project_order.2"><h3>Harbor</h3></article></div>`,
      says: "data-edit-item-value",
      actions: false,
    },
    {
      name: "an item element that is itself interactive: no actions",
      html: () =>
        `${listOpen()}${plain("projects/scout", 1, "a", ' href="/scout"')}${plain("projects/harbor", 2)}</div>`,
      says: "interactive",
      actions: false,
    },
    {
      name: "a field on the list's path: no actions",
      html: () =>
        `${listOpen()}${plain("projects/scout", 1)}${plain("projects/harbor", 2)}</div><p data-edit-field="${LIST}" data-edit-type="tags">x</p>`,
      says: "second writer",
      actions: false,
    },
    {
      name: "order data: no toolbar",
      html: () => `${listOpen({ order: "data" })}${plain("projects/scout", 1)}${plain("projects/harbor", 2)}</div>`,
      says: 'order: "data"',
      actions: false,
    },
    {
      name: "min, max and duplicate are ignored",
      html: () =>
        `${listOpen({ min: 1, max: 3, duplicate: true })}${plain("projects/scout", 1)}${plain("projects/harbor", 2)}</div>`,
      says: "ignores",
      actions: true,
    },
  ])("$name", async ({ html, says, actions }) => {
    markup = html;
    rerender();
    await mount();
    expect(warnings().filter((text: string) => text.includes(LIST) && text.includes(says))).toHaveLength(1);
    expect(list().querySelector(".cms-item__tools") !== null).toBe(actions);
    // Done, then Edit again: the same list is not warned about twice.
    pressDone();
    document.querySelector<HTMLButtonElement>(".cms-enter")?.click();
    await settle();
    expect(warnings().filter((text: string) => text.includes(LIST) && text.includes(says))).toHaveLength(1);
  });

  test("newItem on a value list is ignored, with the same warning", async () => {
    await mount({ lists: { [LIST]: { newItem: () => ({ value: "projects/new" }) } } });
    expect(warnings().filter((text: string) => text.includes(LIST) && text.includes("ignores"))).toHaveLength(1);
    expect(list().querySelector(".cms-list__add")).toBeNull();
  });

  test("an inert item: no toolbar on it, one warning", async () => {
    inert = new Set(["projects/harbor"]);
    rerender();
    await mount();
    expect(warnings().filter((text: string) => text.includes(LIST) && text.includes("inert"))).toHaveLength(1);
    expect(actionsOf("Scout")).toEqual(["grip", "up", "down"]);
  });

  test("data-edit-item-value in a list without keyBy: only the unkeyed warning, with a keyBy hint (ruled in review round 1, E)", async () => {
    listAttrs = { label: "Projects" };
    rerender();
    await mount();
    const about = warnings().filter((text: string) => text.includes(LIST));
    expect(about).toHaveLength(1);
    expect(about[0]).toContain("no _key");
    expect(about[0]).toContain('keyBy: "value"');
  });

  test("at write time, a stored entry that isn't a string writes nothing and warns once", async () => {
    stored = ["projects/atlas", "projects/scout", 7, "projects/harbor"];
    members = ["projects/scout", "projects/harbor"];
    lead = undefined;
    rerender();
    await mount();
    tool("Harbor", "up").click();
    await settle();
    tool("Harbor", "up").click();
    await settle();
    expect(arrayCalls).toEqual([]);
    expect(warnings().filter((text: string) => text.includes(LIST) && text.includes("isn't a string"))).toHaveLength(1);
  });
});

describe("host markup comes back exactly as found", () => {
  test("Done gives the list back as it was", async () => {
    members = [...members, "projects/ember"];
    inert = new Set(["projects/lumen"]);
    rerender();
    const before = document.querySelector("main")?.innerHTML;
    await mount();
    pressDone();
    expect(document.querySelector("main")?.innerHTML).toBe(before);
  });

  test("destroy gives the list back as it was", async () => {
    const before = document.querySelector("main")?.innerHTML;
    await mount();
    handle?.destroy();
    handle = undefined;
    expect(document.querySelector("main")?.innerHTML).toBe(before);
  });
});

describe("a swap that brings a document the session hasn't loaded (checklist item 5)", () => {
  test("loads it before dressing its fields, so they are not locked", async () => {
    wrapped = true;
    rerender();
    await mount();
    // Published meanwhile: the page now shows a card for a document this session never loaded.
    members = [...members, "projects/fable"];
    tool("Scout", "down").click();
    await settle();
    const title = cardOf("Fable").querySelector("h3") as HTMLElement;
    expect(title.classList.contains("cms-field")).toBe(true);
    expect(title.classList.contains("cms-field--locked")).toBe(false);
  });

  test("the load is bounded by the swap's own timeout: then the fields dress as before and the lock goes (ruled in review round 1, B)", async () => {
    wrapped = true;
    rerender();
    await mount();
    members = [...members, "projects/fable"];
    let answer: () => void = () => undefined;
    summariesGate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // Each swap timeout the chrome starts, under the test's control (`SWAP_TIMEOUT_MS` is 15 s).
    const timeouts: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      if (ms === 15000) timeouts.push(controller);
      return controller.signal;
    });
    tool("Scout", "down").click();
    await settle();
    expect(pageRequests).toBe(1);
    const timeOut = () => {
      for (const controller of timeouts) controller.abort(new DOMException("signal timed out", "TimeoutError"));
    };
    timeOut();
    await settle();
    const title = cardOf("Fable")?.querySelector("h3");
    expect(title?.classList.contains("cms-field--locked")).toBe(true);
    // The lock is released: the next press writes.
    tool("Harbor", "down").click();
    await settle();
    expect(arrayCalls).toHaveLength(2);
    timeOut();
    await settle();
    // An answer after the timeout is dropped: the session doesn't take the document.
    answer();
    await settle();
    expect(handle?.api.documents().has("projects/fable")).toBe(false);
  });
});
