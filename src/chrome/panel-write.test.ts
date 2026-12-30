// @vitest-environment happy-dom
// Panel writes (#98) in the chrome: one test per kind of effect panel-write-core.ts asks for, the spike's stories, and
// what the session records for `basedOn`. The rules and the state table are panel-write-core.test.ts's. happy-dom only:
// it proves the wiring, not browser behaviour (focus and geometry are e2e's).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ContentRequestError, type ContentClient } from "../http/client.ts";
import { applyWrites } from "../path.ts";
import { mountEditor } from "./index.ts";
import { Session } from "./session.ts";
import { Toast } from "./ui.ts";
import type {
  BackgroundTask,
  DocumentSummary,
  EditorApi,
  EditorHandle,
  EditorOptions,
  WidgetContext,
  WireDocument,
} from "./types.ts";

const KEY = "pages/home";
const FIELD = "POST /api/content/field";
const FIELDS = "POST /api/content/fields";
type Payload = Record<string, unknown>;

interface Call {
  route: string;
  body: Record<string, unknown>;
}

let calls: Call[];
/** The server: one versioned document, as the store keeps it. */
let server: { version: number; payload: Payload; exists: boolean; canEdit: boolean };
/** Answers the next request to a route instead of the server; a promise holds it on the wire. */
let answers: Record<string, ((() => Response | undefined) | (() => Promise<Response | undefined>))[]>;
let pageFetches: number;
/** The list's `data-edit-list-order`: a date-ordered one fetches the page again by itself after a write. */
let listOrder: "data" | "manual";
let handle: EditorHandle | undefined;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refusal = (code: string, status: number, extra: object = {}) =>
  json({ error: { code, message: `Said the server: ${code}`, ...extra } }, status);

function wire(): WireDocument {
  return {
    id: 1,
    key: KEY,
    type: "page",
    slug: "home",
    payload: structuredClone(server.payload),
    isDraft: true,
    publishedAt: null,
    draftUpdatedAt: null,
    previousSlugs: [],
    retiredAt: null,
    version: server.version,
    scheduledAt: null,
  };
}

function summaryOf(version: number, edit = true): DocumentSummary {
  return {
    key: KEY,
    type: "page",
    version,
    isDraft: true,
    draftUpdatedAt: null,
    publishedAt: null,
    access: { edit, publish: true },
  };
}

function write(body: Record<string, unknown>, entries: { path: string; value: unknown }[]): Response {
  if (body["expectedVersion"] !== server.version) return refusal("conflict", 409, { current: wire() });
  server.payload = applyWrites(server.payload, entries);
  server.version += 1;
  return json({ document: wire() });
}

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, location.href);
      const route = `${init.method ?? "GET"} ${url.pathname}`;
      if (!url.pathname.startsWith("/api/")) {
        pageFetches += 1;
        const rendered = pageHtml();
        await answers["page"]?.shift()?.();
        return new Response(`<!doctype html><html><body>${rendered}</body></html>`);
      }
      const body = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as Record<string, unknown>;
      calls.push({ route, body });
      const early = await answers[route]?.shift()?.();
      if (early) return early;
      if (route === "GET /api/content/documents")
        return json({ documents: server.exists ? { [KEY]: summaryOf(server.version, server.canEdit) } : {} });
      if (route === "GET /api/content/document") return json({ document: wire(), published: { state: "none" } });
      if (route === FIELD) return write(body, [{ path: body["path"] as string, value: body["value"] }]);
      if (route === FIELDS) return write(body, body["entries"] as { path: string; value: unknown }[]);
      if (route === "POST /api/content/publish-check") return json({ ready: true });
      if (route === "POST /api/content/publish") {
        server.version += 1;
        return json({ document: { ...wire(), isDraft: false } });
      }
      if (route === "POST /api/content/discard") {
        server.exists = false;
        return json({ document: null });
      }
      return refusal("not_found", 404);
    }),
  );
}

/** What the host renders now: the draft. */
function pageHtml(): string {
  const { title, lede, seo, artists } = server.payload as {
    title: string;
    lede: string;
    seo: { title: string };
    artists: { _key: string; bio: string }[];
  };
  const text = (path: string, value: string) =>
    `<p data-edit-field="${KEY}:${path}" data-edit-type="text">${value}</p>`;
  const items = artists.map(
    ({ _key, bio }) =>
      `<li data-edit-item="${KEY}:artists[_key=${_key}]">${text(`artists[_key=${_key}].bio`, bio)}</li>`,
  );
  return `<main>${text("title", title)}${text("lede", lede)}${text("seo.title", seo.title)}<div data-edit-field="${KEY}:image" data-edit-type="media"></div><ul data-edit-list="${KEY}:artists" data-edit-list-order="${listOrder}">${items.join("")}</ul></main>`;
}

async function settle(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(options: EditorOptions = {}): Promise<EditorApi> {
  handle = mountEditor(options);
  await handle.ready;
  return handle.api;
}

const field = (path: string) =>
  document.querySelector<HTMLElement>(`[data-edit-field="${KEY}:${path}"]`) as HTMLElement;
const text = (path: string) => field(path).textContent;
const isOpen = (path: string) => field(path).classList.contains("cms-field--editing");
const toastNode = () => document.querySelector<HTMLElement>(".cms-toast") as HTMLElement;
const toastText = () =>
  toastNode().hidden ? "" : (toastNode().querySelector(".cms-toast__message")?.textContent ?? "");
const toastButtons = () => [...toastNode().querySelectorAll("button")].map((node) => node.textContent);
const press = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((node) => node.textContent === label && !node.closest("[hidden]"))
    ?.click();
const counted = () => document.querySelector<HTMLElement>(".cms-bar__changes")?.dataset["fields"];
const sent = (route: string) => calls.filter((call) => call.route === route).map((call) => call.body);

function type(path: string, value: string): void {
  field(path).click();
  field(path).textContent = value;
}
function enter(path: string): void {
  field(path).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}
/** How a promise ended: "resolved", or its error. */
const ending = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved" as const,
    (error: unknown) => error as ContentRequestError,
  );
/** Holds the next request to `route` until the returned function is called. */
function hold(route: string): () => void {
  let release!: () => void;
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  (answers[route] ??= []).push(() => held);
  return release;
}
const refuse = (route: string, code: string, status: number) =>
  (answers[route] ??= []).push(() => refusal(code, status));

beforeEach(() => {
  calls = [];
  answers = {};
  pageFetches = 0;
  listOrder = "data";
  server = {
    version: 4,
    payload: {
      title: "Hello",
      lede: "Lede",
      seo: { title: "Old", description: "Old words" },
      image: null,
      artists: [
        { _key: "a", bio: "Mara" },
        { _key: "b", bio: "Tobias" },
      ],
    },
    exists: true,
    canEdit: true,
  };
  sessionStorage.clear();
  document.body.innerHTML = pageHtml();
  installFetch();
});

afterEach(async () => {
  handle?.destroy();
  handle = undefined;
  await settle();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a write that lands", () => {
  test("writeField sends one field request, counts in the bar, repaints the field and says so", async () => {
    const api = await mount();
    const changes: unknown[] = [];
    document.addEventListener("cms:change", (event) => changes.push((event as CustomEvent).detail), { once: true });
    const saving = api.writeField(KEY, "seo.title", "New");
    expect(toastText()).toBe("Saving…");
    await saving;
    expect(sent(FIELD)).toEqual([{ key: KEY, path: "seo.title", value: "New", expectedVersion: 4 }]);
    expect(text("seo.title")).toBe("New");
    expect(changes).toEqual([{ key: KEY, path: "seo.title", value: "New" }]);
    expect(counted()).toBe("1");
    expect(toastText()).toBe("Draft saved");
    expect(api.documents().get(KEY)?.version).toBe(5);
  });

  test("writeFields sends one request for every path, and a path with no field on the page counts too", async () => {
    const api = await mount();
    const entries = [
      { path: "seo.title", value: "New" },
      { path: "seo.description", value: "New words" },
    ];
    await api.writeFields(KEY, entries);
    expect(sent(FIELDS)).toEqual([{ key: KEY, entries, expectedVersion: 4 }]);
    expect(sent(FIELD)).toEqual([]);
    expect(counted()).toBe("2");
  });

  test("a page save right after it doesn't conflict", async () => {
    const api = await mount();
    await api.writeField(KEY, "seo.title", "New");
    type("title", "Mine");
    enter("title");
    await settle();
    expect(sent(FIELD).map((body) => body["expectedVersion"])).toEqual([4, 5]);
    expect(server.payload).toMatchObject({ title: "Mine", seo: { title: "New" } });
  });

  test("focus stays in the panel, an overlapping open field's commit included", async () => {
    const api = await mount();
    const panel = document.body.appendChild(document.createElement("input"));
    type("seo.title", "Page");
    panel.focus();
    const saving = api.writeField(KEY, "seo.title", "Panel");
    expect(document.activeElement).toBe(panel);
    await saving;
    expect(document.activeElement).toBe(panel);
  });

  test("an open Publish sheet asks again, and one opened while it is on its way lists it and waits for it", async () => {
    const api = await mount();
    const release = hold(FIELD);
    const saving = api.writeField(KEY, "seo.title", "New");
    press("Publish");
    await settle();
    expect(document.querySelector(`.cms-sheet li[data-key="${KEY}"]`)).not.toBeNull();
    const before = sent("POST /api/content/publish-check").length;
    release();
    await saving;
    await settle();
    expect(sent("POST /api/content/publish-check").length).toBeGreaterThan(before);
    await api.publish(KEY);
    expect(sent("POST /api/content/publish")).toEqual([{ key: KEY, expectedVersion: 5 }]);
  });

  test("a wait for the document's saves ends with it, refused or stored (isSaving never holds past the chain)", async () => {
    const api = await mount();
    refuse(FIELD, "validation", 422);
    for (let round = 0; round < 2; round += 1) {
      const saving = ending(api.writeField(KEY, "seo.title", "New"));
      press("Publish");
      await saving;
      await settle();
      press("Close");
    }
    // Refused, it was never this session's change; stored, it is. Each sheet's wait ended to say so.
    press("Publish");
    expect(document.querySelector(`.cms-sheet li[data-key="${KEY}"]`)).not.toBeNull();
    expect(server.payload).toMatchObject({ seo: { title: "New" } });
  });

  test("a date-ordered list around the path is refreshed in the background, once focus has left it", async () => {
    const api = await mount();
    field("artists[_key=b].bio").focus();
    server.payload = { ...server.payload, artists: [...(server.payload["artists"] as unknown[])].reverse() };
    await api.writeField(KEY, "artists[_key=a].bio", "Zed");
    await settle();
    expect(text("artists[_key=a].bio")).toBe("Zed");
    expect(pageFetches).toBe(0);
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    await settle();
    expect(pageFetches).toBe(1);
    const order = [...document.querySelectorAll("[data-edit-item]")].map(
      (node) => node.querySelector("[data-edit-field]")?.textContent,
    );
    expect(order).toEqual(["Tobias", "Zed"]);
    expect(document.activeElement).toBe(outside);
  });
});

test("a page fetched before the write, for a list, doesn't put the old value back when it arrives", async () => {
  listOrder = "manual";
  document.body.innerHTML = pageHtml();
  const api = await mount();
  server.version += 1;
  const release = hold("page");
  expect(await ending(api.writeField(KEY, "title", "Mine"))).toMatchObject({ code: "conflict" });
  await settle();
  expect(pageFetches).toBe(1);
  await api.writeField(KEY, "artists[_key=a].bio", "New");
  const old = field("artists[_key=a].bio");
  release();
  await settle();
  expect(field("artists[_key=a].bio")).not.toBe(old);
  expect([text("artists[_key=a].bio"), text("artists[_key=b].bio")]).toEqual(["New", "Tobias"]);
});

test("a media field a write is on its way to doesn't say it takes a dropped file", async () => {
  const api = await mount();
  const release = hold(FIELD);
  const saving = api.writeField(KEY, "image", { id: "panel" });
  const drag = (type: "dragenter" | "dragover") => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [], items: [] } });
    field("image").dispatchEvent(event);
    return field("image").classList.contains("cms-field--drop");
  };
  expect(drag("dragenter")).toBe(false);
  release();
  await saving;
  expect(drag("dragover")).toBe(true);
});

describe("a write that is refused", () => {
  test("the promise rejects with the server's error, the toast says it with no Retry, and the page keeps its value", async () => {
    const api = await mount();
    refuse(FIELD, "validation", 422);
    const error = await ending(api.writeField(KEY, "seo.title", ""));
    expect(error).toMatchObject({ name: "ContentRequestError", code: "validation" });
    expect(toastText()).toBe("Not saved: Said the server: validation");
    expect(toastButtons()).toEqual(["Close"]);
    expect([text("seo.title"), counted(), sent(FIELD).length]).toEqual(["Old", "0", 1]);
  });

  test("a network failure rejects with what fetch threw", async () => {
    const api = await mount();
    const down = new TypeError("Failed to fetch");
    (answers[FIELD] ??= []).push(() => Promise.reject(down));
    expect(await ending(api.writeField(KEY, "seo.title", "New"))).toBe(down);
    expect(toastText()).toBe("Not saved: Couldn’t reach the server");
  });

  test("a store without writeFields rejects route_not_found, and nothing falls back to single writes", async () => {
    const api = await mount();
    refuse(FIELDS, "route_not_found", 404);
    const error = await ending(api.writeFields(KEY, [{ path: "seo.title", value: "New" }]));
    expect(error).toMatchObject({ code: "route_not_found" });
    expect([sent(FIELDS).length, sent(FIELD).length]).toEqual([1, 0]);
  });

  test("a document Discard deleted ahead of it is not_found, with nothing sent and a toast", async () => {
    const api = await mount();
    const shown = vi.spyOn(Toast.prototype, "show");
    const discarded = api.discard(KEY);
    const saving = ending(api.writeField(KEY, "seo.title", "New"));
    await discarded;
    expect(await saving).toMatchObject({ code: "not_found" });
    expect(sent(FIELD)).toEqual([]);
    await settle();
    // Discard's own toast then replaces it at once: whoever wrote last, as for any two writes.
    expect(shown.mock.calls.map(([message]) => message)).toEqual([
      "Saving…",
      `Not saved: No document ${KEY}`,
      `Discarded ${KEY}. Nothing was live, so the document is gone.`,
    ]);
  });

  test.each<[string, string, (api: EditorApi) => Promise<unknown>, number]>([
    ["a document the page hasn't loaded", "not_found", (api) => api.writeField("pages/about", "title", "A"), 1],
    ["a whole list", "bad_request", (api) => api.writeField(KEY, "artists", []), 1],
    ["a whole item", "bad_request", (api) => api.writeField(KEY, "artists[_key=a]", {}), 1],
    ["no entries", "bad_request", (api) => api.writeFields(KEY, []), 0],
    ["a value JSON can't carry", "bad_request", (api) => api.writeField(KEY, "title", undefined), 0],
    ["a bare number as options", "bad_request", (api) => api.writeField(KEY, "title", "A", 4 as never), 0],
    ["reading a document the page hasn't loaded", "not_found", (api) => api.document("pages/about"), 1],
    ["reading with a key that isn't a string", "bad_request", (api) => api.document(3 as never), 0],
  ])("%s is %s before any request, widget or toast", async (_, code, act, warnings) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = await mount();
    type("title", "Typing");
    calls = [];
    warn.mockClear();
    expect(await ending(act(api))).toMatchObject({ name: "ContentRequestError", code });
    expect([calls, toastText(), isOpen("title")]).toEqual([[], "", true]);
    expect(warn).toHaveBeenCalledTimes(warnings);
  });
});

describe("another editor's change (rules 4 and 6)", () => {
  const theirs = () => {
    server.payload = { ...server.payload, title: "Theirs", seo: { title: "Theirs", description: "Theirs" } };
    server.version = 9;
  };
  const CONFLICT = `Not saved: ${KEY} changed since this page loaded. The page now shows the latest version.`;

  test("a conflict writes nothing, the page catches up, and saving again on what document() gives works", async () => {
    const api = await mount();
    const { version } = await api.document(KEY);
    theirs();
    const error = await ending(api.writeField(KEY, "seo.title", "Mine", { basedOn: version }));
    expect(error).toMatchObject({ code: "conflict" });
    expect([toastText(), text("title"), text("seo.title"), counted()]).toEqual([CONFLICT, "Theirs", "Theirs", "0"]);
    // The old version is refused again, without a request (P7).
    calls = [];
    expect(await ending(api.writeField(KEY, "seo.title", "Mine", { basedOn: version }))).toMatchObject({
      code: "conflict",
    });
    expect(sent(FIELD)).toEqual([]);
    expect(toastText()).toBe(CONFLICT);
    const latest = await api.document(KEY);
    expect(latest).toMatchObject({ version: 9, payload: { seo: { title: "Theirs" } } });
    await api.writeField(KEY, "seo.title", "Mine", { basedOn: latest.version });
    expect(server.payload).toMatchObject({ title: "Theirs", seo: { title: "Mine" } });
  });

  test("a refresh that found another editor's version refuses text read before it, without a request", async () => {
    const api = await mount();
    const { version } = await api.document(KEY);
    theirs();
    await api.refresh();
    calls = [];
    expect(await ending(api.writeField(KEY, "seo.title", "Mine", { basedOn: version }))).toMatchObject({
      code: "conflict",
    });
    expect(calls.filter((call) => call.route.startsWith("POST"))).toEqual([]);
  });

  test("a text older than a refresh found is refused with nothing sent, and the page then shows the latest (4)", async () => {
    const api = await mount();
    const { version } = await api.document(KEY);
    server.payload = { ...server.payload, title: "Theirs", seo: { title: "Theirs", description: "" } };
    server.version += 1;
    await api.refresh();
    expect(text("title")).toBe("Hello");
    expect(await ending(api.writeField(KEY, "seo.title", "Mine", { basedOn: version }))).toMatchObject({
      code: "conflict",
    });
    expect([sent(FIELD).length, text("title"), text("seo.title")]).toEqual([0, "Theirs", "Theirs"]);
  });

  test("after destroy, an old text is refused with no read for a page that is no longer the editor's", async () => {
    const api = await mount();
    const { version } = await api.document(KEY);
    theirs();
    await api.refresh();
    let release!: () => void;
    (answers[FIELD] ??= []).push(() => new Promise((resolve) => (release = () => resolve(refusal("validation", 422)))));
    const first = ending(api.writeField(KEY, "title", "First"));
    await settle();
    const late = ending(api.writeField(KEY, "seo.title", "Mine", { basedOn: version }));
    handle?.destroy();
    handle = undefined;
    calls = [];
    release();
    await first;
    expect(await late).toMatchObject({ code: "conflict" });
    expect(calls.map((call) => call.route)).toEqual([]);
  });

  test("this session's own writes since don't make a basedOn old", async () => {
    const api = await mount();
    const { version } = await api.document(KEY);
    await api.writeField(KEY, "title", "One", { basedOn: version });
    await api.writeField(KEY, "lede", "Two", { basedOn: version });
    expect(sent(FIELD).map((body) => body["expectedVersion"])).toEqual([4, 5]);
  });

  test("a basedOn newer than the page's version is what is sent, and the whole page takes the answer (P8)", async () => {
    const api = await mount();
    theirs();
    const { version } = await api.document(KEY);
    expect([version, api.documents().get(KEY)?.version]).toEqual([9, 4]);
    await api.writeField(KEY, "seo.title", "Mine", { basedOn: version });
    expect(sent(FIELD).map((body) => body["expectedVersion"])).toEqual([9]);
    expect([text("title"), text("seo.title"), counted()]).toEqual(["Theirs", "Mine", "1"]);
    // Nobody else has written since: the same reading still counts.
    await api.writeField(KEY, "seo.description", "Mine", { basedOn: version });
    expect(sent(FIELD).map((body) => body["expectedVersion"])).toEqual([9, 10]);
  });

  test("document() waits for the writes queued before it, and gives a copy", async () => {
    const api = await mount();
    const saving = api.writeField(KEY, "seo.title", "New");
    const read = await api.document(KEY);
    await saving;
    expect(read).toMatchObject({ version: 5, payload: { seo: { title: "New" } } });
    (read.payload as Payload)["title"] = "Scribble";
    expect((await api.document(KEY)).payload).toMatchObject({ title: "Hello" });
  });
});

describe("the same field on the page (rule 5)", () => {
  test("an open edit is saved first, then the panel's value wins", async () => {
    const api = await mount();
    type("seo.title", "Page");
    await api.writeField(KEY, "seo.title", "Panel");
    expect(sent(FIELD).map((body) => body["value"])).toEqual(["Page", "Panel"]);
    expect([text("seo.title"), isOpen("seo.title")]).toEqual(["Panel", false]);
  });

  test("a widget open on another field stays open with what was typed", async () => {
    const api = await mount();
    type("title", "Typing");
    await api.writeField(KEY, "seo.title", "Panel");
    expect([isOpen("title"), text("title")]).toEqual([true, "Typing"]);
  });

  test("the field doesn't open until the write settles, so a page edit right after isn't lost", async () => {
    const api = await mount();
    // Page commits 1 and 2, the panel's write, then 3 at once: the spike's lost edit.
    type("seo.title", "1");
    enter("seo.title");
    type("seo.title", "2");
    enter("seo.title");
    const saving = api.writeField(KEY, "seo.title", "Panel");
    field("seo.title").click();
    expect([isOpen("seo.title"), toastText()]).toEqual([false, "Saving…"]);
    await saving;
    expect(text("seo.title")).toBe("Panel");
    type("seo.title", "3");
    enter("seo.title");
    await settle();
    expect(server.payload).toMatchObject({ seo: { title: "3" } });
  });

  test("a popover still reading its value is given up when it overlaps, and left when it doesn't", async () => {
    const mounted: string[] = [];
    const widget = { mount: (ctx: WidgetContext) => (mounted.push(ctx.field.path), { destroy() {} }) };
    const api = await mount({ widgets: { media: widget } });
    let release = hold("GET /api/content/document");
    field("image").click();
    const saving = api.writeField(KEY, "image", { id: "m1" });
    release();
    await saving;
    await settle();
    expect(mounted).toEqual([]);
    await api.refresh();
    server.version += 1;
    await api.refresh();
    release = hold("GET /api/content/document");
    field("image").click();
    const other = api.writeField(KEY, "title", "Panel");
    release();
    await other;
    await settle();
    expect(mounted).toEqual(["image"]);
  });

  test("a failed page value the write covers is dropped; one it doesn't cover keeps its text", async () => {
    const api = await mount();
    for (const path of ["seo.title", "lede"]) {
      refuse(FIELD, "validation", 422);
      type(path, "Refused");
      enter(path);
      await settle();
    }
    expect(field("seo.title").dataset["cmsState"]).toBe("failed");
    await api.writeFields(KEY, [{ path: "seo", value: { title: "Panel", description: "" } }]);
    expect([text("seo.title"), field("seo.title").dataset["cmsState"]]).toEqual(["Panel", "idle"]);
    expect([text("lede"), field("lede").dataset["cmsState"]]).toEqual(["Refused", "failed"]);
  });

  test("a Retry pressed while the write is on its way goes after it, and wins", async () => {
    const api = await mount();
    refuse(FIELD, "validation", 422);
    type("seo.title", "Page");
    enter("seo.title");
    await settle();
    const retry = [...toastNode().querySelectorAll("button")].find((node) => node.textContent === "Retry");
    const saving = api.writeField(KEY, "seo.title", "Panel");
    retry?.click();
    await saving;
    await settle();
    expect(sent(FIELD).map((body) => body["value"])).toEqual(["Page", "Panel", "Page"]);
    expect([server.payload["seo"], text("seo.title")]).toMatchObject([{ title: "Page" }, "Page"]);
  });

  test("an upload that becomes ready for the field is kept back, and offered once the write settles", async () => {
    let finish!: (value: unknown) => void;
    const task: BackgroundTask = { done: new Promise((resolve) => (finish = resolve)), abort() {} };
    const api = await mount({
      widgets: { media: { mount: (ctx) => (queueMicrotask(() => ctx.continueInBackground(task)), { destroy() {} }) } },
    });
    field("image").click();
    await settle();
    const release = hold(FIELD);
    const saving = api.writeField(KEY, "image", { id: "panel" });
    finish({ id: "upload" });
    await settle();
    expect(toastText()).toBe("Saving…");
    release();
    await saving;
    await settle();
    expect(toastText()).toContain("is ready");
    press("Save");
    await settle();
    expect(server.payload["image"]).toEqual({ id: "upload" });
  });
});

describe("a ready upload's Save, pressed while a panel's write to its field is on its way", () => {
  test("writes nothing and says Saving…; pressed again once that write has settled, it saves and wins", async () => {
    let finish!: (value: unknown) => void;
    const task: BackgroundTask = { done: new Promise((resolve) => (finish = resolve)), abort() {} };
    const api = await mount({
      widgets: { media: { mount: (ctx) => (queueMicrotask(() => ctx.continueInBackground(task)), { destroy() {} }) } },
    });
    field("image").click();
    await settle();
    finish({ id: "upload" });
    await settle();
    const save = [...toastNode().querySelectorAll("button")].find((node) => node.textContent === "Save");
    const saving = api.writeField(KEY, "image", { id: "panel" });
    await Promise.resolve();
    api.status("Something else");
    await Promise.resolve();
    save?.click();
    expect(document.querySelector(".cms-live")?.textContent).toBe("Saving…");
    await saving;
    expect(sent(FIELD)).toHaveLength(1);
    save?.click();
    await settle();
    expect(server.payload["image"]).toEqual({ id: "upload" });
  });
});

describe("Done and destroy()", () => {
  test("after Done the write lands and the content is repainted, with no chrome dressed", async () => {
    const api = await mount();
    const release = hold(FIELD);
    const saving = api.writeField(KEY, "seo.title", "New");
    press("Done");
    release();
    await saving;
    expect(text("seo.title")).toBe("New");
    expect(field("seo.title").hasAttribute("class")).toBe(false);
    expect(field("seo.title").dataset["cmsState"]).toBeUndefined();
  });

  test("after destroy() it lands, or is refused, as content only, and a later call is refused", async () => {
    const api = await mount();
    const release = hold(FIELD);
    const first = api.writeField(KEY, "artists[_key=a].bio", "New");
    const second = ending(api.writeField(KEY, "title", "Stale", { basedOn: 4 }));
    handle?.destroy();
    const live = document.querySelector(".cms-live");
    release();
    await first;
    server.version += 5;
    expect(await second).toMatchObject({ code: "conflict" });
    await settle();
    expect(text("artists[_key=a].bio")).toBe("New");
    expect([live, document.querySelector(".cms-root"), pageFetches]).toEqual([null, null, 0]);
    expect(field("title").hasAttribute("class")).toBe(false);
    calls = [];
    for (const late of [api.writeField(KEY, "title", "Late"), api.document(KEY)])
      expect(await ending(late)).toMatchObject({ code: "bad_request" });
    expect(calls).toEqual([]);
  });
});

describe("the last foreign version the session took (rule 6, P9)", () => {
  const doc = (version: number): WireDocument => ({ ...wire(), version });
  const events = { stateChanged() {}, saved() {}, failed() {}, conflicted() {}, took() {} };
  let summary: DocumentSummary;
  let fieldAnswer: () => Promise<WireDocument>;
  let gate: Promise<void> | undefined;

  const session = async () => {
    const client = {
      documents: async () => {
        const read = summary;
        await gate;
        return { [KEY]: read };
      },
      field: () => fieldAnswer(),
    } as unknown as ContentClient;
    const made = new Session(client, events, "/test");
    await made.load([KEY]);
    return made;
  };
  beforeEach(() => {
    summary = summaryOf(4);
    gate = undefined;
    fieldAnswer = () => Promise.resolve(doc(5));
  });

  test("the version first loaded, which this session's own writes don't move", async () => {
    const made = await session();
    expect(made.foreignVersion(KEY)).toBe(4);
    await made.save(KEY, "title", "A");
    expect([made.documents.get(KEY)?.version, made.foreignVersion(KEY)]).toEqual([5, 4]);
  });

  test("a catch-up's document, and a load that finds a newer version", async () => {
    const made = await session();
    made.catchUp(doc(7));
    expect(made.foreignVersion(KEY)).toBe(7);
    summary = summaryOf(9);
    await made.load([KEY]);
    expect(made.foreignVersion(KEY)).toBe(9);
  });

  test("a held conflict taken by Keep mine", async () => {
    const made = await session();
    fieldAnswer = () => Promise.reject(new ContentRequestError(409, "conflict", "", undefined, doc(8)));
    await made.save(KEY, "title", "A");
    expect(made.foreignVersion(KEY)).toBe(4);
    fieldAnswer = () => Promise.resolve(doc(9));
    await made.keepMine(made.slot(KEY, "title"));
    expect(made.foreignVersion(KEY)).toBe(8);
  });

  test("a summary taken after a conflict without current", async () => {
    const made = await session();
    summary = summaryOf(6, false);
    await made.catchUpWithoutCurrent(KEY);
    expect(made.foreignVersion(KEY)).toBe(6);
  });

  test("a load that read this session's own write before its answer: the answer puts the old one back (P9)", async () => {
    const made = await session();
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    let answer!: (document: WireDocument) => void;
    fieldAnswer = () => new Promise((resolve) => (answer = resolve));
    summary = summaryOf(5);
    const loading = made.load([KEY]);
    await settle();
    const saving = made.save(KEY, "title", "A");
    open();
    await loading;
    expect(made.foreignVersion(KEY)).toBe(5);
    answer(doc(5));
    await saving;
    expect(made.foreignVersion(KEY)).toBe(4);
  });

  test("an own write answered after a load read a newer version: the session is back behind it, and so is this", async () => {
    const made = await session();
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    let answer!: (document: WireDocument) => void;
    fieldAnswer = () => new Promise((resolve) => (answer = resolve));
    // Theirs, on top of this session's own 5.
    summary = summaryOf(6);
    const loading = made.load([KEY]);
    await settle();
    const saving = made.save(KEY, "title", "A");
    open();
    await loading;
    answer(doc(5));
    await saving;
    // Else a panel that reads 5 is refused for being older than 6, every time.
    expect([made.documents.get(KEY)?.version, made.foreignVersion(KEY)]).toEqual([5, 4]);
  });

  test("a review standing at the version a foreign write was sent with moves on with it", async () => {
    const made = await session();
    const review = made.startReview(KEY);
    review.version = 7;
    made.applyForeignWrite(7, doc(8));
    expect([review.version, made.foreignVersion(KEY)]).toEqual([8, 7]);
  });

  test("Take theirs on a hold the session has moved past gives the document it stands on", async () => {
    const made = await session();
    made.catchUp(doc(5));
    made.holdConflict(KEY, "title", "Mine", doc(5));
    made.applyWrite(5, { ...doc(6), payload: { title: "Panel" } });
    expect(made.takeTheirs(made.slot(KEY, "title"))).toEqual({ title: "Panel" });
  });

  test("it goes with the document", async () => {
    const made = await session();
    made.settle(KEY, null);
    expect(made.foreignVersion(KEY)).toBeUndefined();
  });

  test("a publish at a reviewed version the page didn't have records the reviewed one", async () => {
    const api = await mount();
    await api.writeField(KEY, "title", "Mine");
    server.payload = { ...server.payload, lede: "Theirs" };
    server.version = 8;
    press("Publish");
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>(".cms-sheet button")]
      .find((node) => node.textContent === "Publish")
      ?.click();
    await settle();
    expect(sent("POST /api/content/publish")).toEqual([{ key: KEY, expectedVersion: 8 }]);
    calls = [];
    expect(await ending(api.writeField(KEY, "lede", "Old text", { basedOn: 5 }))).toMatchObject({ code: "conflict" });
    expect(sent(FIELD)).toEqual([]);
  });
});
