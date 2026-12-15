// @vitest-environment happy-dom
// The Publish sheet's readiness (#84), one test per kind of effect the shell carries out: ask, render, hold back,
// fail open, refusal, Go to field, abort, timeout. The rules themselves (every lifecycle cell) are in
// readiness-core.test.ts; happy-dom proves wiring, not browser behaviour (focus rings and scrolling are for the e2e
// spec). The field markers moved to #102 (Chrome: field markers for publish readiness).
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { editable, itemPath } from "../editable.ts";
import { mountEditor } from "./index.ts";
import type { EditorHandle, WireDocument } from "./types.ts";

type Answer = { status?: number; json: unknown };
type Handler = (body: Record<string, unknown> | undefined) => Answer | Promise<Answer>;
let calls: { route: string; body: Record<string, unknown> | undefined }[] = [];
let handlers: Record<string, Handler> = {};
let handle: EditorHandle | undefined;

const PAGE = `
  <main>
    <h1 data-edit-field="pages/atlas:title" data-edit-type="text">Atlas</h1>
    <div data-edit-field="pages/atlas:cover.desktop" data-edit-type="text" id="desk" class="host-cover">Desk</div>
    <div data-edit-field="pages/atlas:cover.phone" data-edit-type="text" id="phone">Phone</div>
    <p data-edit-field="pages/harbor:summary" data-edit-type="text">Ferries</p>
  </main>`;

const doc = (key: string, version: number): WireDocument => ({
  id: 1,
  key,
  type: "page",
  slug: key.split("/")[1] ?? key,
  payload: {},
  isDraft: true,
  publishedAt: null,
  draftUpdatedAt: null,
  previousSlugs: [],
  retiredAt: null,
  version,
  scheduledAt: null,
});
const summary = (key: string, edit = true, publish = true) => ({
  key,
  type: "page",
  version: 3,
  isDraft: true,
  draftUpdatedAt: null,
  publishedAt: null,
  access: { edit, publish },
});
const MISSING = [
  { path: ["cover", "desktop"], message: "Add a desktop image" },
  { path: ["category"], message: "Pick a category" },
];
const notReady = (): Answer => ({ json: { ready: false, issues: MISSING } });

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, "http://localhost");
      const route = `${init.method ?? "GET"} ${url.pathname}`;
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ route, body });
      const handler = handlers[route];
      if (!handler)
        return new Response(JSON.stringify({ error: { code: "not_found", message: "none" } }), { status: 404 });
      const result = await handler(body);
      return new Response(JSON.stringify(result.json), { status: result.status ?? 200 });
    }),
  );
}

const settle = async () => {
  for (let round = 0; round < 8; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const field = (address: string) => document.querySelector<HTMLElement>(`[data-edit-field="${address}"]`) as HTMLElement;
const buttonNamed = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label && !b.closest("[hidden]"),
  );
const sheetButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".cms-sheet button")].find((b) => b.textContent === label);
const goTo = (message: string) =>
  document.querySelector<HTMLButtonElement>(`.cms-sheet button[aria-label="Go to field: ${message}"]`);
const checks = () => calls.filter((call) => call.route === "POST /api/content/publish-check");

async function edit(address: string, text: string): Promise<void> {
  const target = field(address);
  target.click();
  target.textContent = text;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
}

async function openSheet(): Promise<void> {
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  await edit("pages/harbor:summary", "Ferries, live");
  buttonNamed("Publish")?.click();
  await settle();
}

beforeEach(() => {
  calls = [];
  sessionStorage.clear();
  document.body.innerHTML = PAGE;
  handlers = {
    "GET /api/content/documents": () => ({
      json: { documents: { "pages/atlas": summary("pages/atlas"), "pages/harbor": summary("pages/harbor") } },
    }),
    "POST /api/content/field": (body) => ({
      json: { document: doc(String(body?.key), Number(body?.expectedVersion ?? 0) + 1) },
    }),
    "GET /api/content/document": () => ({ json: { document: doc("pages/atlas", 4), published: { state: "none" } } }),
    "POST /api/content/publish-check": (body) => (body?.key === "pages/atlas" ? notReady() : { json: { ready: true } }),
    "POST /api/content/publish": (body) => ({ json: { document: { ...doc(String(body?.key), 9), isDraft: false } } }),
  };
  installFetch();
});

afterEach(async () => {
  handle?.destroy();
  handle = undefined;
  vi.useRealTimers();
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("ask: opening the sheet asks publish-check once per listed document, after its writes settled", async () => {
  await openSheet();
  expect(checks().map((call) => call.body)).toEqual([{ key: "pages/atlas" }, { key: "pages/harbor" }]);
  const routes = calls.map((call) => call.route);
  expect(routes.lastIndexOf("POST /api/content/field")).toBeLessThan(routes.indexOf("POST /api/content/publish-check"));
});

test("nothing asks in the background: no check on Edit, on a save with the sheet closed, or later", async () => {
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  await settle();
  expect(checks()).toHaveLength(0);
});

test("render: a not ready row lists the host's messages, Go to field for each on the page and Not on this page for the rest", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await openSheet();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  expect(row.querySelector(".cms-readiness__title")?.textContent).toBe("2 things to fix before this can go live");
  expect(goTo("Add a desktop image")?.textContent).toBe("Go to field");
  expect(row.textContent).toContain("Not on this page");
  expect(row.querySelectorAll("button.cms-btn--ghost")).toHaveLength(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]?.[0])).toContain('publish check names "category" for pages/atlas');
});

test("hold back: Publish all skips the not ready row, says so, and a toast reopens the sheet on it", async () => {
  await openSheet();
  expect(sheetButton("Publish 1 of 2")).toBeDefined();
  expect(document.querySelector(".cms-sheet")?.textContent).toContain("1 of 2 won’t be published until fixed.");
  (sheetButton("Publish 1 of 2") as HTMLButtonElement).click();
  await settle();
  expect(calls.filter((call) => call.route === "POST /api/content/publish").map((call) => call.body?.key)).toEqual([
    "pages/harbor",
  ]);
  const toast = document.querySelector(".cms-toast") as HTMLElement;
  expect(toast.textContent).toContain("Published 1 of 2. pages/atlas stayed a draft: not ready.");
  (buttonNamed("Show what’s missing") as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"] .cms-readiness')).not.toBeNull();
  expect(document.querySelector(".cms-sheet")?.textContent).not.toContain("changed while");
});

test("hold back: when every row is held Confirm is disabled and the sheet says why", async () => {
  handlers["POST /api/content/publish-check"] = () => notReady();
  await openSheet();
  expect((sheetButton("Publish") as HTMLButtonElement).disabled).toBe(true);
  expect(document.querySelector(".cms-sheet")?.textContent).toContain("Nothing here is ready to publish yet.");
});

test("fail open: a check that fails says so with Retry, and Publish still sends", async () => {
  handlers["POST /api/content/publish-check"] = () => ({
    status: 500,
    json: { error: { code: "internal", message: "x" } },
  });
  await openSheet();
  expect(document.querySelector(".cms-sheet")?.textContent).toContain("Couldn’t check whether pages/atlas is ready.");
  expect((sheetButton("Publish") as HTMLButtonElement).disabled).toBe(false);
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
  for (const retry of [...document.querySelectorAll<HTMLButtonElement>(".cms-sheet button")].filter(
    (b) => b.textContent === "Retry",
  ))
    retry.click();
  await settle();
  expect(document.querySelector(".cms-sheet")?.textContent).not.toContain("Couldn’t check");
  expect(checks()).toHaveLength(4);
});

test("refusal: a server 422 with rule publish draws the same row", async () => {
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
  handlers["POST /api/content/publish"] = () => ({
    status: 422,
    json: { error: { code: "validation", message: "no", rule: "publish", issues: MISSING } },
  });
  await openSheet();
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"] .cms-readiness')?.textContent).toContain(
    "Add a desktop image",
  );
  expect(checks()).toHaveLength(2);
});

test("Go to field: closes the sheet, focuses the field without opening it, writes nothing to host markup", async () => {
  const before = document.body.querySelector("main")?.outerHTML;
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Publish")?.click();
  await settle();
  (goTo("Add a desktop image") as HTMLButtonElement).click();
  const desk = field("pages/atlas:cover.desktop");
  expect(document.querySelector(".cms-sheet")?.hasAttribute("hidden")).toBe(true);
  expect(document.activeElement).toBe(desk);
  expect(desk.hasAttribute("contenteditable")).toBe(false);
  expect(desk.dataset.cmsState).toBe("idle");
  expect(document.querySelector('.cms-badge--unready, [data-cms-state="unready"]')).toBeNull();
  // Done: the page comes back exactly as found.
  buttonNamed("Done")?.click();
  await settle();
  expect(document.body.querySelector("main")?.outerHTML.replace(/ data-edit-value="[^"]*"/g, "")).toBe(
    before?.replace(/ data-edit-value="[^"]*"/g, "").replace("Atlas</h1>", "Atlas, a wayfinding app</h1>"),
  );
});

test("abort: closing the sheet before the answer drops the answer, and Go to field is never offered from it", async () => {
  let release: (answer: Answer) => void = () => {};
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>((resolve) => (release = resolve));
  await openSheet();
  expect(document.querySelector(".cms-sheet")?.textContent).toContain("Checking if pages/atlas is ready…");
  (sheetButton("Cancel") as HTMLButtonElement).click();
  release(notReady());
  await settle();
  expect(goTo("Add a desktop image")).toBeNull();
  expect(document.querySelector(".cms-toast")?.textContent ?? "").not.toContain("things to fix");
});

test("timeout: a check unanswered after 10 s is a failed check, and Publish stays available", async () => {
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>(() => {});
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  buttonNamed("Publish")?.click();
  await vi.advanceTimersByTimeAsync(10_001);
  expect(document.querySelector(".cms-sheet")?.textContent).toContain("Couldn’t check whether pages/atlas is ready.");
  expect((sheetButton("Publish") as HTMLButtonElement).disabled).toBe(false);
});

test("at most four requests in flight: a fifth row waits for a place", async () => {
  const keys = ["a", "b", "c", "d", "e"].map((name) => `pages/${name}`);
  document.body.innerHTML = `<main>${keys.map((key) => `<p data-edit-field="${key}:t" data-edit-type="text">x</p>`).join("")}</main>`;
  handlers["GET /api/content/documents"] = () => ({
    json: { documents: Object.fromEntries(keys.map((key) => [key, summary(key)])) },
  });
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>((resolve) => waiting.push(resolve));
  handle = mountEditor({});
  await handle.ready;
  for (const key of keys) await edit(`${key}:t`, "y");
  buttonNamed("Publish")?.click();
  await settle();
  expect(checks()).toHaveLength(4);
  waiting[0]?.({ json: { ready: true } });
  await settle();
  expect(checks()).toHaveLength(5);
});

// ---------- Review round 1 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------

test("hold back: Show what's missing reopens the sheet on every held document, not only the first", async () => {
  document.body.innerHTML = `${PAGE}<p data-edit-field="pages/coast:summary" data-edit-type="text">Coast</p>`;
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": summary("pages/atlas"),
        "pages/harbor": summary("pages/harbor"),
        "pages/coast": summary("pages/coast"),
      },
    },
  });
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/harbor" ? { json: { ready: true } } : notReady();
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  await edit("pages/harbor:summary", "Ferries, live");
  await edit("pages/coast:summary", "Coast, live");
  buttonNamed("Publish")?.click();
  await settle();
  (sheetButton("Publish 1 of 3") as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector(".cms-toast")?.textContent).toContain("pages/atlas, pages/coast stayed a draft");
  (buttonNamed("Show what’s missing") as HTMLButtonElement).click();
  await settle();
  const listed = [...document.querySelectorAll<HTMLElement>(".cms-sheet li[data-key]")].map((li) => li.dataset.key);
  expect(listed).toEqual(["pages/atlas", "pages/coast"]);
});

test("hold back: with a time set, the toast after the run says Scheduled, not Published", async () => {
  handle = mountEditor({ scheduling: true });
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  await edit("pages/harbor:summary", "Ferries, live");
  buttonNamed("Publish")?.click();
  await settle();
  const at = document.querySelector<HTMLInputElement>('.cms-sheet input[type="datetime-local"]') as HTMLInputElement;
  at.value = "2099-01-01T10:00";
  at.dispatchEvent(new Event("input", { bubbles: true }));
  (sheetButton("Schedule 1 of 2") as HTMLButtonElement).click();
  await settle();
  const publishes = calls.filter((call) => call.route === "POST /api/content/publish");
  expect(publishes.map((call) => call.body?.key)).toEqual(["pages/harbor"]);
  expect(document.querySelector(".cms-toast")?.textContent).toContain(
    "Scheduled 1 of 2. pages/atlas stayed a draft: not ready.",
  );
});

test("timeout: the 10 s cover the check itself, not the wait for the document's writes to settle", async () => {
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // The next save takes 12 s to land: the check waits for it, and only then does its own clock start.
  handlers["POST /api/content/field"] = (body) =>
    new Promise<Answer>((resolve) =>
      setTimeout(
        () => resolve({ json: { document: doc(String(body?.key), Number(body?.expectedVersion ?? 0) + 1) } }),
        12_000,
      ),
    );
  const harbor = field("pages/harbor:summary");
  harbor.click();
  harbor.textContent = "Ferries, live";
  harbor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.advanceTimersByTimeAsync(10);
  buttonNamed("Publish")?.click();
  await vi.advanceTimersByTimeAsync(10_500);
  expect(document.querySelector(".cms-sheet")?.textContent).not.toContain("Couldn’t check whether pages/harbor");
  expect(checks().map((call) => call.body?.key)).toEqual(["pages/atlas"]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(checks().map((call) => call.body?.key)).toContain("pages/harbor");
  expect(document.querySelector(".cms-sheet")?.textContent).not.toContain("Couldn’t check whether pages/harbor");
});

test("Go to field: an issue above the page's fields focuses the first under it", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas"
      ? { json: { ready: false, issues: [{ path: ["cover"], message: "Add a cover" }] } }
      : { json: { ready: true } };
  await openSheet();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  expect(row.textContent).not.toContain("Not on this page");
  (goTo("Add a cover") as HTMLButtonElement).click();
  expect(document.activeElement).toBe(field("pages/atlas:cover.desktop"));
  expect(warn).not.toHaveBeenCalled();
});

test("redraw: a refresh that takes edit access away while the sheet is open shows Needs edit access", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await openSheet();
  expect(goTo("Add a desktop image")).not.toBeNull();
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: { "pages/atlas": summary("pages/atlas", false, true), "pages/harbor": summary("pages/harbor") },
    },
  });
  await handle?.api.refresh();
  await settle();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  expect(goTo("Add a desktop image")).toBeNull();
  expect(row.textContent).toContain("Needs someone with edit access");
});

test("redraw: a field that comes onto the page gets Go to field, and focus stays on the button it was on", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await openSheet();
  const desk = goTo("Add a desktop image") as HTMLButtonElement;
  desk.focus();
  document
    .querySelector("main")
    ?.insertAdjacentHTML("beforeend", `<p data-edit-field="pages/atlas:category" data-edit-type="text">x</p>`);
  await handle?.api.refresh();
  await settle();
  expect(goTo("Pick a category")).not.toBeNull();
  expect(document.activeElement).toBe(desk);
});

test("list write: moving an item while the sheet is open asks the row again", async () => {
  const edit_ = editable("pages/atlas");
  const attrs = (record: Record<string, string>) =>
    Object.entries(record)
      .map(([name, value]) => ` ${name}="${value}"`)
      .join("");
  const team = [
    { _key: "a", name: "Ana" },
    { _key: "b", name: "Bo" },
  ];
  const items = team
    .map(
      (member, index) =>
        `<li${attrs(edit_.item("team", member, index))}><p${attrs(edit_(`${itemPath("team", member, index)}.name`, "text"))}>${member.name}</p></li>`,
    )
    .join("");
  document.body.innerHTML = `<main><h1 data-edit-field="pages/atlas:title" data-edit-type="text">Atlas</h1><ul${attrs(edit_.list("team"))}>${items}</ul></main>`;
  handlers["GET /api/content/documents"] = () => ({ json: { documents: { "pages/atlas": summary("pages/atlas") } } });
  const stored = (order: typeof team) => ({ ...doc("pages/atlas", 6), payload: { title: "Atlas", team: order } });
  handlers["GET /api/content/document"] = () => ({ json: { document: stored(team), published: { state: "none" } } });
  handlers["POST /api/content/array"] = () => ({ json: { document: stored([team[1], team[0]] as typeof team) } });
  handlers["POST /api/content/publish-check"] = () => ({
    json: { ready: false, issues: [{ path: ["team"], message: "Name everyone" }] },
  });
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Publish")?.click();
  await settle();
  expect(checks()).toHaveLength(1);
  // The sheet is a non-modal drawer: the list's tools stay reachable while it is open.
  const down = document.querySelector<HTMLButtonElement>('.cms-item__tools [data-action="down"]') as HTMLButtonElement;
  down.click();
  await settle();
  expect(calls.some((call) => call.route === "POST /api/content/array")).toBe(true);
  expect(checks()).toHaveLength(2);
});

// ---------- Review round 2 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------

test("not editing: a review after Done (api.publish conflict) lists the messages only, with no Go to field or note", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Done")?.click();
  await settle();
  handlers["POST /api/content/publish"] = () => ({
    status: 409,
    json: { error: { code: "conflict", message: "Stale" } },
  });
  await expect(handle.api.publish("pages/atlas")).rejects.toThrow();
  (buttonNamed("Review changes") as HTMLButtonElement).click();
  await settle();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Add a desktop image");
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Pick a category");
  expect(goTo("Add a desktop image")).toBeNull();
  expect(row.textContent).not.toContain("Not on this page");
});

test("not editing: Done takes away the toast's Show what's missing", async () => {
  await openSheet();
  (sheetButton("Publish 1 of 2") as HTMLButtonElement).click();
  await settle();
  expect(buttonNamed("Show what’s missing")).toBeDefined();
  buttonNamed("Done")?.click();
  await settle();
  expect(buttonNamed("Show what’s missing")).toBeUndefined();
});

test("bulk run: a row that loses publish access mid-run is not sent, counted not done, and leaves after the run", async () => {
  let harborChecks = 0;
  handlers["POST /api/content/publish-check"] = (body) => {
    if (body?.key !== "pages/harbor") return { json: { ready: true } };
    harborChecks += 1;
    // Asked again mid-run (a save moved its draft): the publisher has lost access by then.
    return harborChecks === 1
      ? { json: { ready: true } }
      : { status: 403, json: { error: { code: "forbidden", message: "no" } } };
  };
  let release: () => void = () => {};
  const published = handlers["POST /api/content/publish"] as Handler;
  handlers["POST /api/content/publish"] = (body) =>
    new Promise<Answer>((resolve) => (release = () => resolve(published(body) as Answer)));
  await openSheet();
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  // pages/atlas is on the wire; a save of pages/harbor re-asks its check, which answers 403.
  await edit("pages/harbor:summary", "Ferries, later");
  expect(harborChecks).toBe(2);
  // The row stays until the run ends.
  expect(document.querySelector('.cms-sheet li[data-key="pages/harbor"]')).not.toBeNull();
  release();
  await settle();
  expect(calls.filter((call) => call.route === "POST /api/content/publish").map((call) => call.body?.key)).toEqual([
    "pages/atlas",
  ]);
  expect(document.querySelector(".cms-toast")?.textContent).toContain("Not done: pages/harbor");
  expect(document.querySelector('.cms-sheet li[data-key="pages/harbor"]')).toBeNull();
  // The last row gone: no Confirm is left enabled on an empty sheet.
  const enabled = [...document.querySelectorAll<HTMLButtonElement>(".cms-sheet button")].filter(
    (b) => b.textContent?.startsWith("Publish") === true && !b.disabled,
  );
  expect(enabled).toEqual([]);
});

test("document issue: an empty path shows the host's message only, with no Go to field, note or warning", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas"
      ? { json: { ready: false, issues: [{ path: [], message: "Fill in the page" }] } }
      : { json: { ready: true } };
  await openSheet();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  expect(row.querySelector(".cms-readiness__text")?.textContent).toBe("Fill in the page");
  expect(goTo("Fill in the page")).toBeNull();
  expect(row.querySelector(".cms-readiness")?.textContent).toBe(
    "1 thing to fix before this can go liveFill in the page",
  );
  expect(warn).not.toHaveBeenCalled();
});

// ---------- Review round 3 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------

test("stale: a ready row a save made stale draws the checking line, never 0 things to fix", async () => {
  await openSheet();
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>(() => {});
  await edit("pages/harbor:summary", "Ferries, later");
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/harbor"]') as HTMLElement;
  expect(row.querySelector('[aria-busy="true"]')?.textContent).toBe("Checking if pages/harbor is ready…");
  expect(row.textContent).not.toContain("0 things");
  expect(row.querySelector(".cms-readiness__title")).toBeNull();
});

test("refresh: a version moved under the open sheet asks the row again; an unchanged one asks nothing", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await openSheet();
  const asked = () => checks().filter((call) => call.body?.key === "pages/atlas").length;
  expect(asked()).toBe(1);
  await handle?.api.refresh();
  await settle();
  expect(asked()).toBe(1);
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": { ...summary("pages/atlas"), version: 20 },
        "pages/harbor": summary("pages/harbor"),
      },
    },
  });
  await handle?.api.refresh();
  await settle();
  expect(asked()).toBe(2);
});

test("discard: a host Discard of a listed document while the sheet is open asks its row again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/discard"] = () => ({ json: { document: doc("pages/atlas", 12) } });
  await openSheet();
  const asked = () => checks().filter((call) => call.body?.key === "pages/atlas").length;
  expect(asked()).toBe(1);
  await handle?.api.discard("pages/atlas");
  await settle();
  expect(asked()).toBe(2);
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"] .cms-readiness')?.textContent).toContain(
    "Add a desktop image",
  );
});

test("forbidden: a 403 from the check takes both rights: the row leaves and Go to field is not offered", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas"
      ? { status: 403, json: { error: { code: "forbidden", message: "no" } } }
      : { json: { ready: true } };
  await openSheet();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).toBeNull();
  expect(document.querySelector('.cms-sheet li[data-key="pages/harbor"]')).not.toBeNull();
  expect(goTo("Add a desktop image")).toBeNull();
});

// ---------- Review round 4 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------

test("focus: Confirm turning disabled while it has focus sends focus to the first Go to field, never the body", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>((resolve) => waiting.push(resolve));
  await openSheet();
  const confirm = sheetButton("Publish") as HTMLButtonElement;
  confirm.focus();
  expect(document.activeElement).toBe(confirm);
  for (const answer of waiting) answer(notReady());
  await settle();
  expect(confirm.disabled).toBe(true);
  expect(document.activeElement).toBe(goTo("Add a desktop image"));
});

test("focus: a run that finds every row held gives focus to the first Go to field, not the disabled Confirm", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = () => new Promise<Answer>((resolve) => waiting.push(resolve));
  await openSheet();
  const confirm = sheetButton("Publish") as HTMLButtonElement;
  confirm.click();
  await settle();
  // The run waits for the answers; both say not ready, so nothing goes.
  for (const answer of waiting) answer(notReady());
  await settle();
  expect(calls.some((call) => call.route === "POST /api/content/publish")).toBe(false);
  expect(confirm.disabled).toBe(true);
  expect(document.activeElement).toBe(goTo("Add a desktop image"));
});

test("focus: with no Go to field to offer, focus goes to the sheet", async () => {
  handlers["POST /api/content/publish-check"] = (body) => ({
    json: { ready: false, issues: [{ path: [], field: "", message: `Fill in ${String(body?.key)}` }] },
  });
  const waiting: (() => void)[] = [];
  const answer = handlers["POST /api/content/publish-check"] as Handler;
  handlers["POST /api/content/publish-check"] = (body) =>
    new Promise<Answer>((resolve) => waiting.push(() => resolve(answer(body) as Answer)));
  await openSheet();
  const confirm = sheetButton("Publish") as HTMLButtonElement;
  confirm.focus();
  for (const release of waiting) release();
  await settle();
  expect(confirm.disabled).toBe(true);
  expect(document.activeElement).toBe(sheetButton("Close"));
});

test("mixed run: a failure toast also names the held documents and offers Show what's missing", async () => {
  document.body.innerHTML = `${PAGE}<p data-edit-field="pages/coast:summary" data-edit-type="text">Coast</p>`;
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": summary("pages/atlas"),
        "pages/harbor": summary("pages/harbor"),
        "pages/coast": summary("pages/coast"),
      },
    },
  });
  const published = handlers["POST /api/content/publish"] as Handler;
  handlers["POST /api/content/publish"] = (body) =>
    body?.key === "pages/harbor"
      ? { status: 500, json: { error: { code: "internal", message: "down" } } }
      : published(body);
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  await edit("pages/harbor:summary", "Ferries, live");
  await edit("pages/coast:summary", "Coast, live");
  buttonNamed("Publish")?.click();
  await settle();
  (sheetButton("Publish 2 of 3") as HTMLButtonElement).click();
  await settle();
  const toast = document.querySelector(".cms-toast") as HTMLElement;
  // The counts stay over the documents sent; the held one is named after them.
  expect(toast.textContent).toContain(
    "Publish: 1 of 2 done. Not done: pages/harbor. pages/atlas stayed a draft: not ready.",
  );
  (buttonNamed("Show what’s missing") as HTMLButtonElement).click();
  await settle();
  const listed = [...document.querySelectorAll<HTMLElement>(".cms-sheet li[data-key]")].map((li) => li.dataset.key);
  expect(listed).toEqual(["pages/atlas"]);
});

test("keyed field: an issue the server names by key reaches its list item's field with no cached payload", async () => {
  document.body.innerHTML = `
    <main>
      <h1 data-edit-field="pages/atlas:title" data-edit-type="text">Atlas</h1>
      <p data-edit-field="pages/atlas:team[_key=a].name" data-edit-type="text">Ana</p>
      <p data-edit-field="pages/atlas:team[_key=b].name" data-edit-type="text">Bo</p>
    </main>`;
  handlers["GET /api/content/documents"] = () => ({ json: { documents: { "pages/atlas": summary("pages/atlas") } } });
  const issues = [{ path: ["team", 1, "name"], field: "team[_key=b].name", message: "Name Bo properly" }];
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: false, issues } });
  handle = mountEditor({});
  await handle.ready;
  // The session's payload has no team at all (the save answered `{}`): only `field` can place the issue.
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Publish")?.click();
  await settle();
  (goTo("Name Bo properly") as HTMLButtonElement).click();
  expect(document.activeElement).toBe(field("pages/atlas:team[_key=b].name"));
});

test("keyed field: a publish refusal's issues keep their field, so the row reaches the keyed item too", async () => {
  document.body.innerHTML = `
    <main>
      <h1 data-edit-field="pages/atlas:title" data-edit-type="text">Atlas</h1>
      <p data-edit-field="pages/atlas:team[_key=b].name" data-edit-type="text">Bo</p>
    </main>`;
  handlers["GET /api/content/documents"] = () => ({ json: { documents: { "pages/atlas": summary("pages/atlas") } } });
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
  handlers["POST /api/content/publish"] = () => ({
    status: 422,
    json: {
      error: {
        code: "validation",
        message: "no",
        rule: "publish",
        issues: [{ code: "custom", path: ["team", 0, "name"], field: "team[_key=b].name", message: "Name Bo" }],
      },
    },
  });
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Publish")?.click();
  await settle();
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  expect(goTo("Name Bo")).not.toBeNull();
});

// ---------- Review round 6 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------
// G1. A row not in the sheet owns no ticket: whatever takes it off (a document deleted, gone from the summaries, or
// its publish access lost to a catch-up), no check goes out or lands for it, and nothing is announced.

test("row leaves (G1): a host Discard that deletes a never-published listed document asks nothing for it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/discard"] = () => ({ json: { document: null } });
  await openSheet();
  const asked = () => checks().filter((call) => call.body?.key === "pages/atlas").length;
  expect(asked()).toBe(1);
  await handle?.api.discard("pages/atlas");
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).toBeNull();
  expect(asked()).toBe(1);
});

test("row leaves (G1): a refresh whose summaries omit a listed document ends its check; its answer announces nothing", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let release: (answer: Answer) => void = () => {};
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => (release = resolve)) : { json: { ready: true } };
  await openSheet();
  handlers["GET /api/content/documents"] = () => ({
    json: { documents: { "pages/harbor": summary("pages/harbor") } },
  });
  await handle?.api.refresh();
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).toBeNull();
  const live = document.querySelector(".cms-live") as HTMLElement;
  live.textContent = "";
  release(notReady());
  await settle();
  expect(live.textContent).not.toContain("pages/atlas");
});

test("row leaves (G1): publish access lost to a conflict's catch-up ends the row's check, so a later refresh asks nothing", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
  const published = handlers["POST /api/content/publish"] as Handler;
  handlers["POST /api/content/publish"] = (body) =>
    body?.key === "pages/atlas"
      ? { status: 409, json: { error: { code: "conflict", message: "Stale" } } }
      : published(body);
  await openSheet();
  // The conflict's summary read: another editor moved it, and this caller may neither edit nor publish it now.
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": { ...summary("pages/atlas", false, false), version: 7 },
        "pages/harbor": summary("pages/harbor"),
      },
    },
  });
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).toBeNull();
  const asked = () => checks().filter((call) => call.body?.key === "pages/atlas").length;
  const before = asked();
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": { ...summary("pages/atlas", false, false), version: 20 },
        "pages/harbor": summary("pages/harbor"),
      },
    },
  });
  await handle?.api.refresh();
  await settle();
  expect(asked()).toBe(before);
});

/** A primary-button mouse press. */
const press = (init: PointerEventInit = {}) =>
  new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerType: "mouse", ...init });

// G2. A press on the sheet's actions is never lost to a text swap or a moved button: readiness-driven changes to
// Confirm's label and the held note wait until the press is over, like the blur path. happy-dom proves the deferral
// only; that WebKit loses the click otherwise is an e2e fact.

test("press (G2): an answer landing during a press on the actions changes Confirm and the held note only after it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => waiting.push(resolve)) : { json: { ready: true } };
  await openSheet();
  const confirm = sheetButton("Publish") as HTMLButtonElement;
  const sheet = document.querySelector(".cms-sheet") as HTMLElement;
  confirm.dispatchEvent(press());
  for (const answer of waiting) answer(notReady());
  await settle();
  expect(confirm.textContent).toBe("Publish");
  expect(sheet.textContent).not.toContain("won’t be published until fixed");
  window.dispatchEvent(new Event("pointerup"));
  await settle();
  expect(confirm.textContent).toBe("Publish 1 of 2");
  expect(sheet.textContent).toContain("1 of 2 won’t be published until fixed.");
});

test("press (G2): an answer landing during a press redraws the row only after it, so Confirm doesn't move", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => waiting.push(resolve)) : { json: { ready: true } };
  await openSheet();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  (sheetButton("Publish") as HTMLButtonElement).dispatchEvent(press());
  for (const answer of waiting) answer(notReady());
  await settle();
  expect(row.textContent).toContain("Checking if pages/atlas is ready…");
  expect(row.querySelector(".cms-readiness")).toBeNull();
  window.dispatchEvent(new Event("pointerup"));
  await settle();
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Add a desktop image");
});

test("press (G2): a row a 403 takes off during a press leaves only after it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => waiting.push(resolve)) : { json: { ready: true } };
  await openSheet();
  (sheetButton("Publish") as HTMLButtonElement).dispatchEvent(press());
  for (const answer of waiting) answer({ status: 403, json: { error: { code: "forbidden", message: "no" } } });
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).not.toBeNull();
  window.dispatchEvent(new Event("pointerup"));
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).toBeNull();
});

// Review round 7 of #101, H2: the press guard can't get stuck. Only a primary press starts one, and a press ends on
// pointerup, pointercancel, contextmenu, lostpointercapture or the window's blur, then runs what waited once.
async function pressWithAnswerWaiting(init?: PointerEventInit): Promise<HTMLElement> {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => waiting.push(resolve)) : { json: { ready: true } };
  await openSheet();
  (sheetButton("Publish") as HTMLButtonElement).dispatchEvent(press(init));
  for (const answer of waiting) answer(notReady());
  await settle();
  return document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
}

test.each([
  ["a secondary button", { button: 2 }],
  ["a middle button", { button: 1 }],
  ["a touch that is not the primary pointer", { pointerType: "touch", isPrimary: false }],
  ["a pen's eraser", { pointerType: "pen", button: 5 }],
])("press (H2): %s starts no press, so an answer redraws the row at once", async (_name, init) => {
  const row = await pressWithAnswerWaiting(init);
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Add a desktop image");
});

test.each([
  ["contextmenu", () => window.dispatchEvent(new Event("contextmenu", { bubbles: true }))],
  ["lostpointercapture", () => window.dispatchEvent(new Event("lostpointercapture"))],
  ["the window's blur", () => window.dispatchEvent(new Event("blur"))],
])("press (H2): %s ends a press, and what waited runs once after it", async (_name, end) => {
  const row = await pressWithAnswerWaiting();
  expect(row.querySelector(".cms-readiness")).toBeNull();
  end();
  await settle();
  expect(row.querySelectorAll(".cms-readiness")).toHaveLength(1);
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Add a desktop image");
});

test("press (H2): a touch that is the primary pointer starts a press", async () => {
  const row = await pressWithAnswerWaiting({ pointerType: "touch", isPrimary: true });
  expect(row.querySelector(".cms-readiness")).toBeNull();
  window.dispatchEvent(new Event("pointerup"));
  await settle();
  expect(row.querySelector(".cms-readiness")?.textContent).toContain("Add a desktop image");
});

test("press (H2): an element's blur during a press does not end it, only the window's own", async () => {
  const row = await pressWithAnswerWaiting();
  (sheetButton("Cancel") as HTMLButtonElement).dispatchEvent(new FocusEvent("blur"));
  await settle();
  expect(row.querySelector(".cms-readiness")).toBeNull();
});

test("catch-up: a conflict's summary read that finds a new version, publish access kept, asks the row again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handlers["POST /api/content/publish-check"] = () => ({ json: { ready: true } });
  const published = handlers["POST /api/content/publish"] as Handler;
  handlers["POST /api/content/publish"] = (body) =>
    body?.key === "pages/atlas"
      ? { status: 409, json: { error: { code: "conflict", message: "Stale" } } }
      : published(body);
  await openSheet();
  const asked = () => checks().filter((call) => call.body?.key === "pages/atlas").length;
  expect(asked()).toBe(1);
  // Another editor moved it; this caller may publish but no longer edit it.
  handlers["GET /api/content/documents"] = () => ({
    json: {
      documents: {
        "pages/atlas": { ...summary("pages/atlas", false, true), version: 7 },
        "pages/harbor": summary("pages/harbor"),
      },
    },
  });
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector('.cms-sheet li[data-key="pages/atlas"]')).not.toBeNull();
  expect(asked()).toBe(2);
});

// ---------- Review round 8 of #101 (feat(chrome): publish readiness on the Publish sheet) ----------

const warnedAbout = (warn: { mock: { calls: unknown[][] } }) => warn.mock.calls.map((call) => String(call[0]));

// J1. DRESSED: entering editing redraws the rows only once the fields are dressed, so a sheet open outside editing
// never shows a false Not on this page, nor spends the off-page warning on a field that is on the page.
test("dressed (J1): Edit with the sheet open outside editing offers Go to field, and warns only for what is off", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  handle = mountEditor({});
  await handle.ready;
  await edit("pages/atlas:title", "Atlas, a wayfinding app");
  buttonNamed("Done")?.click();
  await settle();
  handlers["POST /api/content/publish"] = () => ({
    status: 409,
    json: { error: { code: "conflict", message: "Stale" } },
  });
  await expect(handle.api.publish("pages/atlas")).rejects.toThrow();
  (buttonNamed("Review changes") as HTMLButtonElement).click();
  await settle();
  (buttonNamed("Edit this page") as HTMLButtonElement).click();
  await settle();
  expect(goTo("Add a desktop image")).not.toBeNull();
  expect(warnedAbout(warn).filter((text) => text.includes("publish check names"))).toEqual([
    expect.stringContaining('names "category"'),
  ]);
});

// J2. Every listed row is sent, held, or reported: a row asked again after the run's wait for answers ended (its
// Retry pressed meanwhile) is sent with the ready ones, fail open, never dropped without a word.
test("bulk run (J2): a row asked again after the wait for answers is sent, not silently dropped", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas"
      ? new Promise<Answer>((resolve) => waiting.push(resolve))
      : { status: 500, json: { error: { code: "internal", message: "x" } } };
  await openSheet();
  const harborRetry = [
    ...document.querySelectorAll<HTMLButtonElement>('.cms-sheet li[data-key="pages/harbor"] button'),
  ].find((b) => b.textContent === "Retry") as HTMLButtonElement;
  expect(harborRetry).toBeDefined();
  (sheetButton("Publish") as HTMLButtonElement).click();
  await settle();
  // The atlas answer ends the run's wait; its row's redraw is the moment to press harbor's Retry, before the run plans.
  const atlasRow = document.querySelector('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  let pressed = false;
  const observer = new MutationObserver(() => {
    if (pressed) return;
    pressed = true;
    harborRetry.click();
  });
  observer.observe(atlasRow, { childList: true, subtree: true, characterData: true });
  for (const answer of waiting) answer({ json: { ready: true } });
  await settle();
  observer.disconnect();
  expect(pressed).toBe(true);
  expect(
    calls
      .filter((call) => call.route === "POST /api/content/publish")
      .map((call) => call.body?.key)
      .sort(),
  ).toEqual(["pages/atlas", "pages/harbor"]);
});

// J4. DRESSED: a redraw that waited on a press and runs inside a refresh's undressed gap is skipped; dress()'s sync
// redraws the rows afterwards, so the gap never shows Not on this page or spends the off-page warning.
test("dressed (J4): a row redraw that waited on a press is skipped while a refresh has the fields undressed", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const waiting: ((answer: Answer) => void)[] = [];
  handlers["POST /api/content/publish-check"] = (body) =>
    body?.key === "pages/atlas" ? new Promise<Answer>((resolve) => waiting.push(resolve)) : { json: { ready: true } };
  await openSheet();
  const row = document.querySelector<HTMLElement>('.cms-sheet li[data-key="pages/atlas"]') as HTMLElement;
  (sheetButton("Publish") as HTMLButtonElement).dispatchEvent(press());
  for (const answer of waiting) answer(notReady());
  await settle();
  const loaded: (() => void)[] = [];
  const documents = handlers["GET /api/content/documents"] as Handler;
  handlers["GET /api/content/documents"] = (body) =>
    new Promise<Answer>((resolve) => loaded.push(() => resolve(documents(body) as Answer)));
  const refreshed = handle?.api.refresh();
  await settle();
  window.dispatchEvent(new Event("pointerup"));
  await settle();
  expect(row.textContent).not.toContain("Not on this page");
  for (const load of loaded) load();
  await refreshed;
  await settle();
  expect(goTo("Add a desktop image")).not.toBeNull();
  expect(warnedAbout(warn).filter((text) => text.includes("publish check names"))).toEqual([
    expect.stringContaining('names "category"'),
  ]);
});
