// @vitest-environment happy-dom
// The field markers' shell (#102, docs/specs/2026-12-102-field-markers-policy.md), one test per kind of effect: the
// state on the field, the description, the badge, the signs, the markup given back, and which routes tell the core. Which event
// clears which marks is readiness-core.test.ts's. happy-dom has no layout: where the badge sits, wraps and is clipped,
// and what a real pointer sends after a scroll, are for the e2e spec.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { editable } from "../editable.ts";
import { mountEditor } from "./index.ts";
import type { EditorHandle, EditorOptions, WireDocument } from "./types.ts";

type Answer = { status?: number; json: unknown };
type Handler = (body: Record<string, unknown> | undefined) => Answer | Promise<Answer>;
const KEY = "pages/atlas";
let handlers: Record<string, Handler> = {};
let handle: EditorHandle | undefined;
let version = 3;
let canEdit = true;
let payload: Record<string, unknown> = {};

const attrs = (record: Record<string, string>) =>
  Object.entries(record)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");
const edits = editable(KEY);
const TEAM = [
  { _key: "a", name: "Ana" },
  { _key: "b", name: "Bo" },
];
const TEAM_LIST = `<ul${attrs(edits.list("team"))}>${TEAM.map(
  (member, index) =>
    `<li${attrs(edits.item("team", member, index))}><p data-edit-field="${KEY}:team[_key=${member._key}].name" data-edit-type="text">${member.name}</p></li>`,
).join("")}</ul>`;
const PAGE = `
  <main>
    <h1 data-edit-field="${KEY}:title" data-edit-type="text">Atlas</h1>
    <div data-edit-field="${KEY}:cover.desktop" data-edit-type="text" id="desk" class="host" aria-describedby="hint">Desk</div>
    <div data-edit-field="${KEY}:cover.phone" data-edit-type="text">Phone</div>
    <p data-edit-field="${KEY}:body" data-edit-type="text">Body</p>
    <div data-edit-field="${KEY}:hero" data-edit-type="media" data-edit-label="Hero image"></div>
    ${TEAM_LIST}
  </main>`;

const doc = (): WireDocument => ({
  id: 1,
  key: KEY,
  type: "page",
  slug: "atlas",
  payload: structuredClone(payload),
  isDraft: true,
  publishedAt: null,
  draftUpdatedAt: null,
  previousSlugs: [],
  retiredAt: null,
  version,
  scheduledAt: null,
});
const summary = () => ({
  key: KEY,
  type: "page",
  version,
  isDraft: true,
  draftUpdatedAt: null,
  publishedAt: null,
  access: { edit: canEdit, publish: true },
});
const issue = (message: string, ...path: (string | number)[]) => ({ path, message });
const ISSUES = [
  issue("Add a desktop image", "cover", "desktop"),
  issue("Keep it wide", "cover", "desktop"),
  issue("Add a phone image", "cover", "phone"),
];
let issues = ISSUES;

const settle = async () => {
  for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const field = (path: string) =>
  document.querySelector<HTMLElement>(`[data-edit-field="${KEY}:${path}"]`) as HTMLElement;
const state = (path: string) => field(path).dataset.cmsState;
const badge = () => document.querySelector<HTMLElement>(".cms-badge") as HTMLElement;
const badgeSays = () => (badge().hidden ? null : badge().textContent);
const described = (path: string) =>
  (field(path).getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .filter((text) => text !== undefined);
const barButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".cms-bar button")].find((b) => b.textContent === label);
const goToButton = (message: string) =>
  document.querySelector<HTMLButtonElement>(`.cms-sheet button[aria-label="Go to field: ${message}"]`);
const mouse = (type: string, target: EventTarget, x = 0, y = 0) =>
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
/** The pointer goes to `target` as a browser tells it: out of where it was, over, then the move. */
const pointTo = (target: Element, x: number, y: number, from?: Element) => {
  if (from) mouse("mouseout", from, x, y);
  mouse("mouseover", target, x, y);
  mouse("mousemove", target, x, y);
};

async function mount(options: EditorOptions = {}): Promise<EditorHandle> {
  handle = mountEditor(options);
  await handle.ready;
  return handle;
}

async function save(path: string, text: string): Promise<void> {
  field(path).click();
  field(path).textContent = text;
  field(path).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
}

async function openSheet(): Promise<void> {
  await save("title", "Atlas, an app");
  field("title").blur();
  barButton("Publish")?.click();
  await settle();
}

/** Mounts, then Go to field on `message`: the document is marked with `issues`. */
async function marked(message = "Add a desktop image", options: EditorOptions = {}): Promise<EditorHandle> {
  const mounted = await mount(options);
  await openSheet();
  const button = goToButton(message);
  if (!button) throw new Error(`no Go to field for ${message}`);
  button.click();
  return mounted;
}

beforeEach(() => {
  version = 3;
  canEdit = true;
  issues = ISSUES;
  payload = { title: "Atlas", team: TEAM };
  sessionStorage.clear();
  document.body.innerHTML = PAGE;
  const written = (): Answer => {
    version += 1;
    return { json: { document: doc() } };
  };
  handlers = {
    "GET /api/content/documents": () => ({ json: { documents: { [KEY]: summary() } } }),
    "GET /api/content/document": () => ({ json: { document: doc(), published: { state: "none" } } }),
    "GET /api/content/media": () => ({ json: { media: [] } }),
    "POST /api/content/field": written,
    "POST /api/content/array": written,
    "POST /api/content/publish": written,
    "POST /api/content/discard": written,
    "POST /api/content/restore-revision": written,
    "POST /api/content/publish-check": () => ({ json: { ready: false, issues } }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const route = `${init.method ?? "GET"} ${new URL(input, "http://localhost").pathname}`;
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      const handler = handlers[route];
      if (!handler)
        return new Response(JSON.stringify({ error: { code: "not_found", message: route } }), { status: 404 });
      const result = await handler(body);
      return new Response(JSON.stringify(result.json), { status: result.status ?? 200 });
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

describe("Go to field marks the document", () => {
  test("every missing field shows unready, drawn before the focus moves; the others keep their state", async () => {
    await mount();
    await openSheet();
    let atFocus: string | undefined;
    field("cover.desktop").addEventListener("focus", () => (atFocus = state("cover.phone")));
    goToButton("Add a desktop image")?.click();
    expect(document.activeElement).toBe(field("cover.desktop"));
    expect(atFocus).toBe("unready");
    expect([state("cover.desktop"), state("cover.phone")]).toEqual(["unready", "unready"]);
    expect(state("body")).toBe("idle");
  });

  test("the description says the messages first, then what it said; no id and no node is added", async () => {
    issues = [...ISSUES, issue("Add a hero", "hero")];
    await mount();
    await openSheet();
    const before = ["cover.desktop", "hero"].map((path) => ({
      ids: field(path).getAttribute("aria-describedby"),
      text: described(path).at(-1),
    }));
    const nodes = document.querySelectorAll(".cms-root *").length;
    goToButton("Add a desktop image")?.click();
    const after = ["cover.desktop", "hero"].map((path) => ({
      ids: field(path).getAttribute("aria-describedby"),
      text: described(path).at(-1),
    }));
    expect(after[0]).toEqual({
      ids: before[0]?.ids,
      text: `Add a desktop image · Keep it wide · ${before[0]?.text}`,
    });
    // A media field's words come from the same writer.
    expect(after[1]).toEqual({ ids: before[1]?.ids, text: `Add a hero · ${before[1]?.text}` });
    // The sheet's own content went; nothing came.
    expect(document.querySelectorAll(".cms-root *").length).toBeLessThan(nodes);
  });

  test("blank messages: the outline stays, the badge shows the label", async () => {
    issues = [issue("Add a desktop image", "cover", "desktop"), issue(" ", "cover", "phone")];
    await marked();
    field("cover.phone").focus();
    expect(state("cover.phone")).toBe("unready");
    expect(badgeSays()).toBe("cover.phone · text");
    expect(badge().classList.contains("cms-badge--unready")).toBe(false);
  });

  test("between a refresh's scan and its dressing the button does nothing and the sheet stays open", async () => {
    const mounted = await mount();
    await openSheet();
    let release: (answer: Answer) => void = () => {};
    handlers["GET /api/content/documents"] = () => new Promise<Answer>((resolve) => (release = resolve));
    const refreshed = mounted.api.refresh();
    await settle();
    goToButton("Add a desktop image")?.click();
    expect(document.querySelector(".cms-sheet")?.hasAttribute("hidden")).toBe(false);
    release({ json: { documents: { [KEY]: summary() } } });
    await refreshed;
    expect(state("cover.desktop")).toBe("idle");
    goToButton("Add a desktop image")?.click();
    expect(state("cover.desktop")).toBe("unready");
  });
});

describe("the state a marked field shows", () => {
  test("saving and failed win while they last; a landed save clears its own field only", async () => {
    await marked();
    let answer: (answer: Answer) => void = () => {};
    handlers["POST /api/content/field"] = () => new Promise<Answer>((resolve) => (answer = resolve));
    await save("cover.phone", "p.png");
    expect(state("cover.phone")).toBe("saving");
    answer({ status: 500, json: { error: { code: "internal", message: "down" } } });
    await settle();
    expect(state("cover.phone")).toBe("failed");
    // The message is still what the badge says of it.
    field("cover.phone").focus();
    expect(badgeSays()).toBe("Add a phone image");
    [...document.querySelectorAll<HTMLButtonElement>(".cms-toast button")]
      .find((node) => node.textContent === "Retry")
      ?.click();
    await settle();
    version += 1;
    answer({ json: { document: doc() } });
    await settle();
    expect(state("cover.phone")).toBe("saved");
    expect(state("cover.desktop")).toBe("unready");
    expect(described("cover.phone").at(-1)).not.toContain("Add a phone image");
  });
});

describe("the badge", () => {
  test("shows the message on the focused field, moves with focus, and goes when the field is no longer marked", async () => {
    await marked();
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
    expect(badge().classList.contains("cms-badge--unready")).toBe(true);
    field("cover.phone").focus();
    expect(badgeSays()).toBe("Add a phone image");
    field("body").focus();
    expect(badgeSays()).toBe("body · text");
    expect(badge().classList.contains("cms-badge--unready")).toBe(false);
    field("cover.phone").focus();
    await handle?.api.writeField(KEY, "cover.phone", "p.png");
    expect(badgeSays()).not.toBe("Add a phone image");
  });

  test("a hovered field wins, but after Go to field only once the pointer has moved", async () => {
    await mount();
    await openSheet();
    pointTo(document.body, 40, 40);
    goToButton("Add a desktop image")?.click();
    // The scroll brought another field under the resting pointer.
    pointTo(field("cover.phone"), 40, 40);
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
    // It moved, inside that same field.
    mouse("mousemove", field("cover.phone"), 41, 40);
    expect(badgeSays()).toBe("Add a phone image");
    pointTo(field("body"), 60, 60, field("cover.phone"));
    expect(badgeSays()).toBe("body · text");
    mouse("mouseout", field("body"), 90, 90);
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
  });

  test("a file dragged over a marked field says drop here, and its message is back when the file leaves", async () => {
    issues = [issue("Add a hero", "hero")];
    await marked("Add a hero");
    const drag = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const dataTransfer = { types: ["Files"], files: [new File(["x"], "a.png", { type: "image/png" })], items: [] };
      Object.defineProperty(event, "dataTransfer", { value: { ...dataTransfer, dropEffect: "none" } });
      field("hero").dispatchEvent(event);
    };
    drag("dragenter");
    expect(badgeSays()).toBe("Drop to upload to Hero image");
    expect(badge().classList.contains("cms-badge--unready")).toBe(false);
    drag("dragleave");
    expect(badgeSays()).toBe("Add a hero");
  });

  test("a field a file is dragged over that leaves the editor lets the badge go (review round 1)", async () => {
    issues = [issue("Add a hero", "hero")];
    const mounted = await marked("Add a hero");
    const event = new Event("dragenter", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [], items: [] } });
    field("hero").dispatchEvent(event);
    expect(badgeSays()).toBe("Drop to upload to Hero image");
    field("hero").blur();
    handlers["POST /api/content/discard"] = () => ({ json: { document: null } });
    await mounted.api.discard(KEY);
    await settle();
    expect(badgeSays()).toBeNull();
  });

  test("an inline media wrapper: scrolled to, in view and labelled from its image's box (review round 1)", async () => {
    const wrapper = document.createElement("span");
    for (const { name, value } of [...field("hero").attributes]) wrapper.setAttribute(name, value);
    // Said out loud: happy-dom computes no default display for a span.
    wrapper.style.display = "inline";
    const img = document.createElement("img");
    wrapper.append(img);
    field("hero").replaceWith(wrapper);
    wrapper.getBoundingClientRect = () => new DOMRect(0, -500, 0, 0);
    wrapper.getClientRects = () => [] as unknown as DOMRectList;
    img.getBoundingClientRect = () => new DOMRect(30, 120, 200, 100);
    img.scrollIntoView = vi.fn();
    const focus = vi.spyOn(wrapper, "focus");
    issues = [issue("Add a hero", "hero")];
    await marked("Add a hero");
    expect(img.scrollIntoView).toHaveBeenCalledOnce();
    // The browser's own scroll to the wrapper's line box would undo that one.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(badgeSays()).toBe("Add a hero");
    expect(badge().style.getPropertyValue("--cms-badge-top")).toBe("120px");
  });

  test("a scroll, in any container, takes an unmarked field's label and leaves a marked one's message", async () => {
    await marked();
    const main = document.querySelector("main") as HTMLElement;
    pointTo(field("body"), 60, 60);
    pointTo(field("body"), 61, 60);
    expect(badgeSays()).toBe("body · text");
    main.dispatchEvent(new Event("scroll"));
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
  });

  test("follows its field on a scroll and a resize, and hides while the field is outside the window", async () => {
    await marked();
    const box = vi.spyOn(field("cover.desktop"), "getBoundingClientRect");
    box.mockReturnValue(new DOMRect(30, 120, 200, 40));
    window.dispatchEvent(new Event("scroll"));
    expect(badge().style.getPropertyValue("--cms-badge-top")).toBe("120px");
    box.mockReturnValue(new DOMRect(50, 120, 200, 40));
    window.dispatchEvent(new Event("resize"));
    expect(badge().style.getPropertyValue("--cms-badge-left")).toBe("50px");
    box.mockReturnValue(new DOMRect(50, -90, 200, 40));
    window.dispatchEvent(new Event("scroll"));
    expect(badgeSays()).toBeNull();
    box.mockReturnValue(new DOMRect(50, -20, 200, 40));
    window.dispatchEvent(new Event("scroll"));
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
  });
});

describe("the signs", () => {
  const signs = () => document.querySelectorAll(".cms-root > .cms-sign").length;

  test("every marked field but the one showing its message wears one, and focus swaps them", async () => {
    await marked();
    await settle();
    expect(badgeSays()).toBe("Add a desktop image · Keep it wide");
    expect(signs()).toBe(1);
    field("cover.phone").focus();
    await settle();
    expect(badgeSays()).toBe("Add a phone image");
    expect(signs()).toBe(1);
    // The label of a field with nothing missing takes the badge: both marked ones wear a sign.
    field("body").focus();
    await settle();
    expect(signs()).toBe(2);
  });

  test("a field whose badge shows only its label, its messages being blank, keeps its sign", async () => {
    issues = [issue("Add a desktop image", "cover", "desktop"), issue(" ", "cover", "phone")];
    await marked();
    field("cover.phone").focus();
    await settle();
    expect(badgeSays()).toBe("cover.phone · text");
    expect(signs()).toBe(2);
  });

  test("none while a field saves or has failed, nor once it is saved; the others keep theirs", async () => {
    await marked();
    let answer: (answer: Answer) => void = () => {};
    handlers["POST /api/content/field"] = () => new Promise<Answer>((resolve) => (answer = resolve));
    field("cover.phone").focus();
    await save("cover.phone", "p.png");
    field("body").focus();
    await settle();
    expect([state("cover.phone"), signs()]).toEqual(["saving", 1]);
    answer({ status: 500, json: { error: { code: "internal", message: "down" } } });
    await settle();
    expect([state("cover.phone"), signs()]).toEqual(["failed", 1]);
  });

  test("a field that leaves the editor takes its sign along: a Discard that deletes the document", async () => {
    const mounted = await marked();
    field("body").focus();
    await settle();
    expect(signs()).toBe(2);
    handlers["POST /api/content/discard"] = () => ({ json: { document: null } });
    await mounted.api.discard(KEY);
    await settle();
    expect(signs()).toBe(0);
  });

  test("a field in a slide the stacked list doesn't show has none until its slide is chosen", async () => {
    document.querySelector("[data-edit-list]")?.setAttribute("data-edit-list-layout", "stack");
    issues = [issue("Name Bo properly", "team", 1, "name")];
    await marked("Name Bo properly");
    await settle();
    const chips = document.querySelectorAll<HTMLButtonElement>(".cms-list__chip");
    const choose = async (index: number) => {
      chips[index]?.click();
      await settle();
    };
    expect([chips.length, signs()]).toEqual([2, 0]);
    // Focus in the bar's row keeps the row, and takes the message off the field.
    chips[1]?.focus();
    await settle();
    expect(signs()).toBe(1);
    await choose(0);
    expect([state("team[_key=b].name"), signs()]).toEqual(["unready", 0]);
    await choose(1);
    expect(signs()).toBe(1);
  });

  test("gone with the outlines while a refresh loads, and drawn again when it lands", async () => {
    const mounted = await marked();
    field("body").focus();
    await settle();
    let load: (answer: Answer) => void = () => {};
    handlers["GET /api/content/documents"] = () => new Promise<Answer>((resolve) => (load = resolve));
    const refreshed = mounted.api.refresh();
    await settle();
    expect(signs()).toBe(0);
    load({ json: { documents: { [KEY]: summary() } } });
    await refreshed;
    await settle();
    expect(signs()).toBe(2);
  });

  test.each<[string, () => void]>([
    ["Done", () => barButton("Done")?.click()],
    ["destroy()", () => handle?.destroy()],
  ])("%s removes them at once", async (_name, end) => {
    await marked();
    await settle();
    expect(signs()).toBe(1);
    end();
    expect(signs()).toBe(0);
    await settle();
    expect(signs()).toBe(0);
  });

  test("a render that moves the layout re-places the message badge, with no scroll or resize", async () => {
    await marked();
    await settle();
    vi.spyOn(field("cover.desktop"), "getBoundingClientRect").mockReturnValue(new DOMRect(30, 120, 200, 40));
    field("body").dispatchEvent(new CustomEvent("cms:change", { bubbles: true }));
    await vi.waitFor(() => expect(badge().style.getPropertyValue("--cms-badge-top")).toBe("120px"));
  });
});

describe("the markup and the page's own events", () => {
  test("Done gives the markup back with the marks up, and editing again starts with none", async () => {
    await mount();
    const page = () => document.querySelector("main")?.outerHTML;
    barButton("Done")?.click();
    const before = page();
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.classList.contains("cms-enter"))?.click();
    await openSheet();
    goToButton("Add a desktop image")?.click();
    expect(state("cover.desktop")).toBe("unready");
    barButton("Done")?.click();
    expect(page()).toBe(before?.replace("Atlas</h1>", "Atlas, an app</h1>"));
    expect(badgeSays()).toBeNull();
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.classList.contains("cms-enter"))?.click();
    expect(state("cover.desktop")).toBe("idle");
  });

  test("a refresh dresses without waiting for a held write, and draws the marks again; another editor's version clears them", async () => {
    const mounted = await marked();
    let answer: (answer: Answer) => void = () => {};
    let load: (answer: Answer) => void = () => {};
    handlers["GET /api/content/documents"] = () => new Promise<Answer>((resolve) => (load = resolve));
    handlers["POST /api/content/field"] = () => new Promise<Answer>((resolve) => (answer = resolve));
    const refreshed = mounted.api.refresh();
    await settle();
    const held = mounted.api.writeField(KEY, "body", "New");
    await settle();
    expect(field("cover.desktop").hasAttribute("data-cms-state")).toBe(false);
    load({ json: { documents: { [KEY]: summary() } } });
    await refreshed;
    expect(state("cover.desktop")).toBe("unready");
    version += 1;
    answer({ json: { document: doc() } });
    await held;
    expect(state("cover.desktop")).toBe("unready");
    version += 1;
    handlers["GET /api/content/documents"] = () => ({ json: { documents: { [KEY]: summary() } } });
    await mounted.api.refresh();
    expect(state("cover.desktop")).toBe("idle");
  });

  test("a failed refresh draws the marks again", async () => {
    const mounted = await marked();
    handlers["GET /api/content/documents"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    await mounted.api.refresh();
    expect(state("cover.desktop")).toBe("unready");
  });

  test("a list move takes the list's own issue and leaves a keyed item's mark on its item", async () => {
    issues = [issue("Add at least 3 people", "team"), issue("Name Bo properly", "team", 1, "name")];
    await marked("Name Bo properly");
    expect(described("team[_key=b].name").at(-1)).toContain("Add at least 3 people · Name Bo properly");
    handlers["POST /api/content/array"] = () => {
      version += 1;
      payload = { ...payload, team: [TEAM[1], TEAM[0]] };
      return { json: { document: doc() } };
    };
    document.querySelector<HTMLButtonElement>('.cms-item__tools [data-action="down"]')?.click();
    await settle();
    expect(document.querySelector("li [data-edit-field]")).toBe(field("team[_key=b].name"));
    expect(state("team[_key=b].name")).toBe("unready");
    expect(described("team[_key=b].name").at(-1)).toMatch(/^Name Bo properly · /);
    expect(state("team[_key=a].name")).toBe("idle");
  });

  // Which marks go is the core's; each row here only shows that the route tells it.
  const conflict = (): Answer => {
    version += 5;
    return { status: 409, json: { error: { code: "conflict", message: "moved", current: doc() } } };
  };
  test.each<[string, (mounted: EditorHandle) => Promise<unknown>, string[]]>([
    ["Publish", ({ api }) => api.publish(KEY), []],
    ["Publish at", ({ api }) => api.publish(KEY, { at: "2099-01-01T10:00:00Z" }), []],
    ["Discard", ({ api }) => api.discard(KEY), []],
    ["Restore", ({ api }) => api.restoreRevision(KEY, 1), []],
    [
      "a panel write by index",
      ({ api }) => api.writeField(KEY, "team.1.name", "Bo B"),
      ["cover.desktop", "cover.phone"],
    ],
    [
      "a conflict's catch-up",
      ({ api }) => {
        handlers["POST /api/content/discard"] = conflict;
        return api.discard(KEY).catch(() => undefined);
      },
      [],
    ],
    [
      "a conflict without current, from a caller who may no longer edit",
      ({ api }) => {
        canEdit = false;
        handlers["POST /api/content/publish"] = () => ({
          status: 409,
          json: { error: { code: "conflict", message: "moved" } },
        });
        return api.publish(KEY).catch(() => undefined);
      },
      [],
    ],
    [
      "a refresh that takes edit access away",
      ({ api }) => {
        canEdit = false;
        return api.refresh();
      },
      [],
    ],
    [
      "a check that answers ready",
      async () => {
        handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
        barButton("Publish")?.click();
        await settle();
      },
      [],
    ],
    [
      "a 403 from the check",
      async () => {
        handlers["POST /api/content/publish-check"] = () => ({
          status: 403,
          json: { error: { code: "forbidden", message: "no" } },
        });
        barButton("Publish")?.click();
        await settle();
      },
      [],
    ],
    ["Unpublish, which clears nothing", ({ api }) => api.unpublish(KEY), ["cover.desktop", "cover.phone", "name"]],
  ])("%s tells the core", async (_name, act, left) => {
    issues = [...ISSUES, issue("Name Bo properly", "team", 1, "name")];
    handlers["POST /api/content/unpublish"] = handlers["POST /api/content/publish"] as Handler;
    // The page a swap asks for after a Discard or a catch-up: the same one.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mounted = await marked();
    expect(document.querySelectorAll('[data-cms-state="unready"]')).toHaveLength(3);
    await act(mounted);
    await settle();
    const names = [...document.querySelectorAll<HTMLElement>('[data-cms-state="unready"]')].map((node) =>
      (node.dataset.editField ?? "").replace(`${KEY}:`, "").replace("team[_key=b].name", "name"),
    );
    expect(names).toEqual(left);
  });
});
