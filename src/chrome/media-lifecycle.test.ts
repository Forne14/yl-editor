// @vitest-environment happy-dom
// The media lifecycle in the chrome, with a fake media widget that uses the context API (spec
// docs/specs/artefacts/2026-11-media-widget.html §6.5, §8.3-8.6, §8.9, §8.10, §8.13). happy-dom only: it proves the
// wiring, not browser behaviour.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { editable, itemPath } from "../editable.ts";
import { mountEditor } from "./index.ts";
import {
  addressExists,
  contextMediaOptions,
  markDefaultMediaWidget,
  positionalLists,
  readMediaOptions,
  shownFieldState,
  startBackgroundMedia,
} from "./media-lifecycle.ts";
import { valueAtPath } from "./dom.ts";
import { Toast } from "./ui.ts";
import { defaultStrings } from "./strings.ts";
import type {
  BackgroundTask,
  BackgroundTaskState,
  EditorHandle,
  EditorOptions,
  Widget,
  WidgetContext,
} from "./types.ts";

// ---------- Fixture ----------

type Answer = { status?: number; json: unknown };
type Handler = (body: Record<string, unknown> | undefined, url: URL) => Answer | Promise<Answer>;

interface Call {
  route: string;
  body: Record<string, unknown> | undefined;
}

let calls: Call[];
let handlers: Record<string, Handler>;
let handle: EditorHandle | undefined;
let version: number;
let stored: Record<string, unknown>;
let published: Record<string, unknown> | null;
let canEdit: boolean;

const KEY = "pages/home";

function wireDocument(payload: unknown = stored, at = version) {
  return {
    id: 1,
    key: KEY,
    type: "page",
    slug: "home",
    payload,
    isDraft: true,
    publishedAt: published === null ? null : "2026-11-01T00:00:00.000Z",
    draftUpdatedAt: null,
    previousSlugs: [],
    retiredAt: null,
    version: at,
    scheduledAt: null,
  };
}

const render = (id: string) => ({ kind: "image", src: `/${id}.jpg`, width: 1600, height: 800, filename: `${id}.jpg` });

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
      const answer = await handler(body, url);
      return new Response(JSON.stringify(answer.json), { status: answer.status ?? 200 });
    }),
  );
}

function defaultHandlers(): Record<string, Handler> {
  return {
    "GET /api/content/documents": () => ({
      json: {
        documents: {
          [KEY]: {
            key: KEY,
            type: "page",
            version,
            isDraft: true,
            draftUpdatedAt: null,
            publishedAt: null,
            access: { edit: canEdit, publish: true },
          },
        },
      },
    }),
    "GET /api/content/document": () => ({ json: { document: wireDocument(), publishedPayload: published } }),
    "POST /api/content/field": (body) => {
      const path = String(body?.path);
      if (!path.includes("[")) stored = { ...stored, [path]: body?.value };
      version += 1;
      return { json: { document: wireDocument() } };
    },
    "GET /api/content/media": (_, url) => ({
      json: { media: Object.fromEntries(url.searchParams.getAll("id").map((id) => [id, render(id)])) },
    }),
  };
}

interface FakeTask {
  task: BackgroundTask;
  resolve(value: unknown): void;
  fail(message: string): void;
  abort: ReturnType<typeof vi.fn>;
}

function fakeTask(percent: number | null = 40): FakeTask {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const done = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  done.catch(() => {});
  const listeners = new Set<() => void>();
  let state: BackgroundTaskState = { phase: "running", percent };
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const abort = vi.fn(() => reject(new DOMException("stopped", "AbortError")));
  return {
    task: {
      done,
      abort,
      get state() {
        return state;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    resolve,
    fail(message) {
      state = {
        phase: "failed",
        message,
        action: {
          label: "Retry",
          run: () => {
            state = { phase: "running", percent: 0 };
            emit();
          },
        },
      };
      emit();
    },
    abort,
  };
}

let contexts: WidgetContext[];
/** The task the next mounted widget is uploading, handed to the background when the editor leaves it. */
let picked: FakeTask | undefined;

function fakeMediaWidget(): Widget {
  return {
    mount(ctx) {
      contexts.push(ctx);
      const holding = picked;
      picked = undefined;
      return {
        destroy() {},
        commit() {
          const task = ctx.background ?? holding?.task;
          if (task) ctx.continueInBackground(task);
          else ctx.cancel();
        },
      };
    },
  };
}

const lastContext = () => contexts.at(-1) as WidgetContext;

async function settle(): Promise<void> {
  for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const field = (path: string) =>
  document.querySelector<HTMLElement>(`[data-edit-field="${KEY}:${path}"]`) as HTMLElement;
const heroImg = () => field("hero").querySelector("img") as HTMLImageElement;
const toastText = () => {
  const node = document.querySelector<HTMLElement>(".cms-toast");
  return node && !node.hidden ? (node.textContent ?? "") : "";
};
const liveText = () => document.querySelector(".cms-live")?.textContent ?? "";
const sheet = () => document.querySelector<HTMLElement>(".cms-sheet") as HTMLElement;
const fieldPosts = () => calls.filter((call) => call.route === "POST /api/content/field");

function buttonNamed(label: string, scope: ParentNode = document): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === label && !candidate.closest("[hidden]"),
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function mount(extra: EditorOptions = {}, widget: Widget = markDefaultMediaWidget(fakeMediaWidget())) {
  handle = mountEditor({ widgets: { media: widget }, ...extra });
  await handle.ready;
  return handle;
}

/** Opens a media field and leaves it while `task` runs. */
async function uploadInBackground(path = "hero", task = fakeTask()): Promise<FakeTask> {
  field(path).click();
  await settle();
  lastContext().continueInBackground(task.task);
  return task;
}

beforeEach(() => {
  calls = [];
  contexts = [];
  picked = undefined;
  version = 3;
  canEdit = true;
  published = null;
  stored = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
  sessionStorage.clear();
  document.body.innerHTML = `
    <main id="page">
      <div data-edit-field="${KEY}:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/old.jpg" alt="Old" width="1600" height="900"></div>
      <h1 data-edit-field="${KEY}:title" data-edit-type="text">Hello</h1>
      <div data-edit-field="${KEY}:gallery" data-edit-type="media" data-edit-label="Gallery"></div>
    </main>`;
  handlers = defaultHandlers();
  installFetch();
});

afterEach(async () => {
  handle?.destroy();
  handle = undefined;
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------- Units ----------

describe("what a field shows", () => {
  const running = fakeTask().task;
  const failed = fakeTask();
  failed.fail("down");

  test("a failed save or conflict wins over everything", () => {
    expect(shownFieldState("failed", failed.task)).toBe("failed");
    expect(shownFieldState("failed", running)).toBe("failed");
  });

  test("then a failed or given-up task, then a running one, then the save states", () => {
    expect(shownFieldState("saving", failed.task)).toBe("failed");
    expect(shownFieldState("saved", running)).toBe("uploading");
    expect(shownFieldState("saving", undefined)).toBe("saving");
    expect(shownFieldState("saved", undefined)).toBe("saved");
    expect(shownFieldState("idle", undefined)).toBe("idle");
  });

  test("a task without a state counts as running", () => {
    expect(shownFieldState("idle", { done: new Promise(() => {}), abort() {} })).toBe("uploading");
  });
});

describe("addresses at ready", () => {
  test("a field of a keyed item exists only while its item does", () => {
    const payload = { items: [{ _key: "a1", photo: null }] };
    expect(addressExists(payload, "items[_key=a1].photo", valueAtPath)).toBe(true);
    expect(addressExists(payload, "items[_key=b2].photo", valueAtPath)).toBe(false);
    expect(addressExists(payload, "hero", valueAtPath)).toBe(true);
    expect(addressExists({}, "hero", valueAtPath)).toBe(true);
  });
});

describe("positional addresses", () => {
  test("name the paths their indexes are counted in", () => {
    expect(positionalLists("artists.2.photo")).toEqual(["artists"]);
    expect(positionalLists("page.rows.0.cells.1.img")).toEqual([
      "page",
      "page.rows",
      "page.rows.0",
      "page.rows.0.cells",
    ]);
    expect(positionalLists("artists[_key=a].photo")).toEqual([]);
    expect(positionalLists("hero")).toEqual([]);
  });
});

describe("media options", () => {
  test("jobTimeoutMs must be a positive finite number, else the default with one warning", () => {
    const warn = vi.fn();
    expect(readMediaOptions({ jobTimeoutMs: 5000 }, warn)).toEqual({ jobTimeoutMs: 5000 });
    expect(readMediaOptions(undefined, warn)).toEqual({ jobTimeoutMs: 600_000 });
    expect(warn).not.toHaveBeenCalled();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "5000"]) {
      expect(readMediaOptions({ jobTimeoutMs: bad }, warn)).toEqual({ jobTimeoutMs: 600_000 });
    }
    expect(warn).toHaveBeenCalledTimes(5);
  });

  test("mountEditor validates them and hands them to the widget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await mount({ media: { jobTimeoutMs: -5 } });
    expect(warn.mock.calls.filter(([message]) => String(message).includes("jobTimeoutMs"))).toHaveLength(1);
    field("hero").click();
    await settle();
    expect(contextMediaOptions(lastContext()).jobTimeoutMs).toBe(600_000);
    handle?.destroy();
    contexts = [];
    await mount({ media: { jobTimeoutMs: 5000 } });
    field("hero").click();
    await settle();
    expect(contextMediaOptions(lastContext()).jobTimeoutMs).toBe(5000);
  });
});

describe("announcements", () => {
  test("two in one tick are joined, not overwritten", async () => {
    const live = document.createElement("div");
    const toast = new Toast(live, defaultStrings);
    toast.announce("Hero image: upload finished and saved.");
    toast.announce("Gallery: upload finished and saved.");
    expect(live.textContent).toBe("Hero image: upload finished and saved. Gallery: upload finished and saved.");
    await new Promise((resolve) => setTimeout(resolve, 0));
    toast.announce("Next.");
    expect(live.textContent).toBe("Next.");
  });
});

// ---------- Background tasks ----------

describe("continueInBackground", () => {
  test("closes the popover, shows the field uploading, and commits the value when ready, with its own toast", async () => {
    await mount();
    const task = await uploadInBackground();
    expect(document.querySelector(".cms-field--editing")).toBeNull();
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(fieldPosts()).toHaveLength(0);
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
    expect(field("hero").dataset.cmsState).toBe("saved");
    expect(toastText()).toContain("Hero image: upload finished and saved.");
    expect(toastText()).not.toBe(defaultStrings.saved);
  });

  test("the slot's state stays the save queue's: unsaved is false while it uploads", async () => {
    await mount();
    await uploadInBackground();
    field("hero").click();
    await settle();
    expect(lastContext().unsaved).toBe(false);
  });

  test("a ready value equal to where the widget started sends nothing", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m1", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("idle");
  });

  test("one task per slot: a new one aborts the old, whose late answer writes nothing", async () => {
    await mount();
    const first = await uploadInBackground();
    const second = await uploadInBackground();
    expect(first.abort).toHaveBeenCalledTimes(1);
    first.resolve({ id: "stale", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    second.resolve({ id: "m3", alt: "" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m3", alt: "" }]);
  });

  test("a reopened widget gets the running task; ready while it is open, the popover commits it", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    const reopened = lastContext();
    expect(reopened.background).toBe(task.task);
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    await reopened.commit({ id: "m2", alt: "New alt" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "New alt" }]);
  });

  test("Esc in a reopened widget stops the task and writes nothing", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    lastContext().cancel();
    expect(task.abort).toHaveBeenCalledTimes(1);
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("idle");
  });

  test("ready while its popover is open but closed without settling, the chrome commits it", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    // Opening another field is leaving: the fake widget hands the (now ready) task back.
    field("title").click();
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
  });

  test("a failed task shows the failed outline and an error toast with its action; Retry runs it again", async () => {
    await mount();
    const task = await uploadInBackground();
    task.fail("Hero image: the upload stopped: couldn’t reach the server.");
    await settle();
    expect(field("hero").dataset.cmsState).toBe("failed");
    expect(toastText()).toContain("couldn’t reach the server");
    buttonNamed("Retry", document.querySelector(".cms-toast") as HTMLElement).click();
    expect(field("hero").dataset.cmsState).toBe("uploading");
  });

  test("a background error never replaces an error toast with actions", async () => {
    await mount();
    handlers["POST /api/content/field"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(toastText()).toContain("Not saved");
    const task = await uploadInBackground();
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(toastText()).toContain("Not saved");
    expect(liveText()).toContain("Hero image: the upload stopped.");
  });

  test("the take step marks the task: ready after a catch-up is held as a conflict, never sent", async () => {
    await mount();
    const task = await uploadInBackground();
    handlers["POST /api/content/unpublish"] = () => ({
      status: 409,
      json: {
        error: {
          code: "conflict",
          message: "moved",
          current: wireDocument({ ...stored, hero: { id: "m9", alt: "" } }, 8),
        },
      },
    });
    await handle?.api.unpublish(KEY).catch(() => {});
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).toContain(defaultStrings.conflict);
    expect(field("hero").dataset.cmsState).toBe("failed");
  });

  test("beforeunload is registered only while a task runs", async () => {
    await mount();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    const task = await uploadInBackground();
    expect(unload()).toBe(true);
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(unload()).toBe(false);
  });

  test("destroy() aborts every task, and nothing is written after", async () => {
    await mount();
    const task = await uploadInBackground();
    handle?.destroy();
    expect(task.abort).toHaveBeenCalledTimes(1);
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
  });
});

describe("the address at ready", () => {
  test("an item that is gone gives mediaItemGone and writes nothing", async () => {
    stored = { ...stored, items: [] };
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${KEY}:items[_key=a1].photo" data-edit-type="media" data-edit-label="Photo"></div>`,
      );
    await mount();
    const task = await uploadInBackground("items[_key=a1].photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).toContain("Photo: the item this image was for was removed, so it wasn’t saved.");
  });

  test("a path error on a media save is mediaItemGone too, never a Retry that can't succeed", async () => {
    stored = { ...stored, items: [{ _key: "a1", photo: null }] };
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${KEY}:items[_key=a1].photo" data-edit-type="media" data-edit-label="Photo"></div>`,
      );
    handlers["POST /api/content/field"] = () => ({
      status: 400,
      json: { error: { code: "path", message: "no item" } },
    });
    await mount();
    const task = await uploadInBackground("items[_key=a1].photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(toastText()).toContain("Photo: the item this image was for was removed");
    expect(() => buttonNamed("Retry", document.querySelector(".cms-toast") as HTMLElement)).toThrow();
  });
});

describe("a positional address (§6.4)", () => {
  beforeEach(() => {
    stored = { ...stored, artists: [{ name: "A" }, { name: "B" }, { name: "C" }] };
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<span data-edit-field="${KEY}:artists" data-edit-type="select">artists</span>
       <div data-edit-field="${KEY}:artists.1.photo" data-edit-type="media" data-edit-label="Photo"></div>`,
    );
  });

  const mountWithListWidget = () =>
    mount({ widgets: { media: markDefaultMediaWidget(fakeMediaWidget()), select: fakeMediaWidget() } });

  test("ready after a write to its list is held as a conflict, never written to the item now at that index", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    field("artists").click();
    await settle();
    await lastContext().commit([{ name: "A" }, { name: "C" }]);
    await settle();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(toastText()).toContain(defaultStrings.conflict);
    expect(field("artists.1.photo").dataset.cmsState).toBe("failed");
  });

  test("with its list untouched, it saves as usual", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists.1.photo"]);
  });
});

describe("refresh and the back/forward cache", () => {
  test("refresh aborts the tasks of a document no longer editable", async () => {
    await mount();
    const task = await uploadInBackground();
    canEdit = false;
    await handle?.api.refresh();
    expect(task.abort).toHaveBeenCalledTimes(1);
  });

  test("a failed load that locks every field aborts nothing", async () => {
    await mount();
    const task = await uploadInBackground();
    handlers["GET /api/content/documents"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "x" } },
    });
    await handle?.api.refresh();
    expect(task.abort).not.toHaveBeenCalled();
  });

  test("pageshow from the back/forward cache fails a task that was sending", async () => {
    await mount();
    field("hero").click();
    await settle();
    const task = startBackgroundMedia({
      client: {
        uploadMedia: () => new Promise(() => {}),
        mediaJob: () => new Promise(() => {}),
        cancelMediaJob: async () => {},
      },
      field: { key: KEY, path: "hero" },
      file: Object.assign(new Blob(["x"]), { name: "a.jpg" }),
      toValue: (media) => ({ id: media.id, alt: "" }),
      failure: () => ({ message: "Hero image: the upload stopped.", action: "Retry" }),
    });
    lastContext().continueInBackground(task);
    expect(field("hero").dataset.cmsState).toBe("uploading");
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await settle();
    expect(field("hero").dataset.cmsState).toBe("failed");
    task.abort();
  });
});

// ---------- Done and the Finish editing sheet ----------

describe("Done", () => {
  test("with an upload going shows the Finish sheet before tearing down; Esc keeps uploading", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground("hero", fakeTask(62));
    buttonNamed("Done").click();
    await settle();
    expect(sheet().hidden).toBe(false);
    expect(sheet().textContent).toContain("Finish editing?");
    expect(sheet().textContent).toContain("1 upload is still going: Hero image (62%).");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sheet().hidden).toBe(true);
    expect(onExit).not.toHaveBeenCalled();
    expect(field("hero").classList.contains("cms-field")).toBe(true);
    expect(task.abort).not.toHaveBeenCalled();
  });

  test("an upload whose percent is unknown is named without one, never as 0%", async () => {
    await mount();
    await uploadInBackground("hero", fakeTask(null));
    buttonNamed("Done").click();
    await settle();
    expect(sheet().textContent).toContain(
      "1 upload is still going: Hero image. If you finish now it stops and nothing from it is saved.",
    );
    expect(sheet().textContent).not.toContain("0%");
  });

  test("Keep uploading stays in edit mode", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    await uploadInBackground();
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Keep uploading").click();
    expect(sheet().hidden).toBe(true);
    expect(onExit).not.toHaveBeenCalled();
  });

  test("Stop and finish aborts every upload, writes nothing, then Done goes ahead and onExit runs", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    buttonNamed("Done").click();
    await settle();
    expect(sheet().textContent).toContain("2 uploads are still going: Hero image, Gallery.");
    buttonNamed("Stop and finish").click();
    expect(hero.abort).toHaveBeenCalled();
    expect(gallery.abort).toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(field("hero").classList.contains("cms-field")).toBe(false);
    hero.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
  });

  test("finishes by itself when the last upload becomes ready while the sheet is open", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground();
    buttonNamed("Done").click();
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(sheet().hidden).toBe(true);
    expect(field("hero").classList.contains("cms-field")).toBe(false);
  });

  test("the open widget leaves first: an upload it holds goes to the background and gets the sheet", async () => {
    await mount();
    picked = fakeTask();
    field("hero").click();
    await settle();
    buttonNamed("Done").click();
    await settle();
    expect(sheet().textContent).toContain("Finish editing?");
  });

  test("drops failed tasks and hides their toasts, with no sheet", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground();
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(toastText()).toContain("the upload stopped");
    buttonNamed("Done").click();
    await settle();
    expect(sheet().hidden).toBe(true);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(toastText()).toBe("");
  });
});

// ---------- Discard, Restore, Publish ----------

function deferredAnswer(): { handler: Handler; release(answer: Answer): void } {
  let release!: (answer: Answer) => void;
  const answer = new Promise<Answer>((resolve) => {
    release = resolve;
  });
  return { handler: () => answer, release };
}

describe("Discard and Restore", () => {
  test("Discard freezes the document's tasks, drops them on success and says so in its toast", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    await mount();
    const task = await uploadInBackground();
    const pending = deferredAnswer();
    handlers["POST /api/content/discard"] = pending.handler;
    const discarding = handle?.api.discard(KEY);
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    pending.release({ json: { document: wireDocument(published ?? {}, 9) } });
    await discarding;
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(toastText()).toContain("Discard stopped the upload for Hero image.");
  });

  test("a failed Discard unfreezes them, and a ready answer held meanwhile commits", async () => {
    await mount();
    const task = await uploadInBackground();
    const pending = deferredAnswer();
    handlers["POST /api/content/discard"] = pending.handler;
    const discarding = handle?.api.discard(KEY).catch(() => {});
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    pending.release({ status: 500, json: { error: { code: "internal", message: "down" } } });
    await discarding;
    await settle();
    expect(task.abort).not.toHaveBeenCalled();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
  });

  test("the Discard sheet names the uploads it will stop", async () => {
    await mount();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    await uploadInBackground();
    buttonNamed("Discard").click();
    await settle();
    expect(sheet().textContent).toContain("The upload for Hero image will stop.");
  });

  test("Restore drops them on success, with mediaStoppedBy in its toast", async () => {
    await mount();
    const task = await uploadInBackground();
    handlers["POST /api/content/restore-revision"] = () => ({ json: { document: wireDocument(stored, 9) } });
    await handle?.api.restoreRevision(KEY, 1);
    await settle();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(toastText()).toContain("Restore stopped the upload for Hero image.");
  });
});

describe("the Publish sheet", () => {
  test("notes an upload in progress, also when nothing else is to publish", async () => {
    await mount();
    await uploadInBackground();
    buttonNamed("Publish").click();
    await settle();
    expect(sheet().textContent).toContain(defaultStrings.nothingToPublish);
    expect(sheet().textContent).toContain("Hero image is still uploading and won’t be in this publish.");
  });

  test("a background commit while it is open re-runs that document's review, and the diff names the files", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    await mount();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    const task = await uploadInBackground();
    buttonNamed("Publish").click();
    await settle();
    expect(sheet().textContent).toContain("Hero image is still uploading");
    expect(sheet().textContent).not.toContain("m2.jpg");
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(sheet().textContent).toContain("m2.jpg (was m1.jpg)");
    expect(sheet().textContent).not.toContain("is still uploading");
  });

  test("Confirm waits for the re-run review", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    handlers["POST /api/content/publish"] = (body) => ({
      json: { document: wireDocument(stored, Number(body?.expectedVersion) + 1) },
    });
    await mount();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    const task = await uploadInBackground();
    buttonNamed("Publish").click();
    await settle();
    // The re-run review's read hangs until released.
    const read = deferredAnswer();
    handlers["GET /api/content/document"] = read.handler;
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(2);
    buttonNamed("Publish", sheet()).click();
    await settle();
    expect(calls.some((call) => call.route === "POST /api/content/publish")).toBe(false);
    read.release({ json: { document: wireDocument(), publishedPayload: published } });
    await settle();
    expect(calls.some((call) => call.route === "POST /api/content/publish")).toBe(true);
    expect(sheet().textContent ?? "").not.toContain("is still uploading");
  });

  test("notes a media field on this page with no alt text", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    stored = { ...stored, hero: { id: "m2", alt: "" } };
    await mount();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    buttonNamed("Publish").click();
    await settle();
    expect(sheet().textContent).toContain("Hero image has no alt text.");
    expect(sheet().textContent).toContain("m2.jpg (was m1.jpg)");
  });
});

// ---------- Lists ----------

describe("a list item's upload", () => {
  test("Remove aborts it and counts it as a dropped change", async () => {
    const edit = editable(KEY);
    const items = [
      { _key: "a1", name: "One", photo: null },
      { _key: "b2", name: "Two", photo: null },
    ];
    stored = { ...stored, items };
    const attrs = (record: Record<string, string>) =>
      Object.entries(record)
        .map(([name, value]) => ` ${name}="${value}"`)
        .join("");
    const li = items
      .map(
        (item, index) =>
          `<li${attrs(edit.item("items", item, index))}><h3${attrs(edit(`${itemPath("items", item, index)}.name`, "text"))}>${item.name}</h3><div${attrs(edit(`${itemPath("items", item, index)}.photo`, "media", { label: "Photo" }))}></div></li>`,
      )
      .join("");
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<ul${attrs(edit.list("items", { label: "Items", noun: "item", plural: "items", min: 0, itemLabel: "name" }))}>${li}</ul>`,
      );
    handlers["POST /api/content/array"] = () => {
      stored = { ...stored, items: [items[0]] };
      version += 1;
      return { json: { document: wireDocument() } };
    };
    await mount();
    const task = await uploadInBackground("items[_key=b2].photo");
    const remove = document.querySelectorAll<HTMLButtonElement>('.cms-item__tools [data-action="remove"]')[1];
    remove?.click();
    await settle();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(toastText()).toContain("Removed Two. Its unsaved change was dropped.");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
  });
});

// ---------- The content render ----------

describe("the content render, with the default media widget registered", () => {
  test("a saved value renders through the renderer, before a cancelable cms:change", async () => {
    await mount();
    const seen: { cancelable: boolean; render: unknown }[] = [];
    field("hero").addEventListener("cms:change", (event) => {
      seen.push({ cancelable: event.cancelable, render: (event as CustomEvent).detail.render });
    });
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "New" });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/m2.jpg");
    expect(heroImg().getAttribute("alt")).toBe("New");
    expect(heroImg().getAttribute("height")).toBe("800");
    expect(seen).toEqual([{ cancelable: true, render: render("m2") }]);
    expect(field("hero").textContent).toBe("");
    expect(field("hero").children).toHaveLength(1);
  });

  test("going back to the value the page rendered gives the host's own markup back", async () => {
    await mount();
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "New" });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/m2.jpg");
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m1", alt: "Old" });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/old.jpg");
    expect(heroImg().getAttribute("height")).toBe("900");
  });

  test("Discard repaints a media field through the renderer, never as text", async () => {
    published = { hero: { id: "m5", alt: "Five" }, title: "Hello", gallery: null };
    handlers["POST /api/content/discard"] = () => ({ json: { document: wireDocument(published, 9) } });
    await mount();
    await handle?.api.discard(KEY);
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/m5.jpg");
    expect(heroImg().getAttribute("alt")).toBe("Five");
  });

  test("an empty wrapper carries data-cms-empty while editing, and Done gives it back", async () => {
    await mount();
    expect(field("gallery").hasAttribute("data-cms-empty")).toBe(true);
    expect(field("hero").hasAttribute("data-cms-empty")).toBe(false);
    buttonNamed("Done").click();
    await settle();
    expect(field("gallery").hasAttribute("data-cms-empty")).toBe(false);
  });

  test("checks the markup at scan, with one warning per field", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${KEY}:odd" data-edit-type="media"><span>not an image</span></div>`,
      );
    await mount();
    await handle?.api.refresh();
    expect(warn.mock.calls.filter(([message]) => String(message).includes("gets no content render"))).toHaveLength(1);
  });

  test("warns once about an <img> or <picture> field that is itself a data-edit-item", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<img data-edit-field="${KEY}:card" data-edit-type="media" data-edit-item="${KEY}:cards[_key=a]" src="/c.jpg" alt="">
       <picture data-edit-field="${KEY}:banner" data-edit-type="media" data-edit-item="${KEY}:banners[_key=b]"><img src="/b.jpg" alt=""></picture>`,
    );
    await mount();
    await handle?.api.refresh();
    const told = warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes("is a data-edit-item"));
    expect(told).toHaveLength(2);
    expect(told[0]).toContain("<img");
    expect(told[1]).toContain("<picture");
  });

  test("Space opens a media field", async () => {
    await mount();
    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    field("hero").dispatchEvent(event);
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(contexts).toHaveLength(1);
  });
});

describe("without the default media widget", () => {
  test("a media field behaves like any other type: no GET media, no data-cms-empty", async () => {
    await mount({}, fakeMediaWidget());
    expect(field("gallery").hasAttribute("data-cms-empty")).toBe(false);
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "New" });
    await settle();
    expect(calls.some((call) => call.route === "GET /api/content/media")).toBe(false);
  });
});

// ---------- The media slot lifecycle policy (PR #58, review round 1) ----------

describe("one equality for media values (rule 9)", () => {
  test("a ready value that only writes a legacy id as its object is no change, and sends nothing", async () => {
    stored = { ...stored, hero: "m1" };
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m1", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
  });
});

describe("the content render keeps what is on the page (rules 1 and 6)", () => {
  test("back to the host's value restores its markup with no lookup, even when GET media can't resolve it", async () => {
    await mount();
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "New" });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/m2.jpg");
    handlers["GET /api/content/media"] = () => ({ json: { media: {} } });
    const lookups = calls.length;
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m1", alt: "Old" });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/old.jpg");
    expect(heroImg().getAttribute("height")).toBe("900");
    expect(calls.slice(lookups).some((call) => call.route === "GET /api/content/media")).toBe(false);
  });

  test("an alt change after a render still on its way writes the whole image, never only alt over the older one", async () => {
    await mount();
    const lookup = deferredAnswer();
    handlers["GET /api/content/media"] = lookup.handler;
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "New" });
    await settle();
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m2", alt: "Changed" });
    await settle();
    lookup.release({ json: { media: { m2: render("m2") } } });
    await settle();
    expect(heroImg().getAttribute("src")).toBe("/m2.jpg");
    expect(heroImg().getAttribute("alt")).toBe("Changed");
  });
});

describe("no text write for media (rule 8)", () => {
  test("with a host media widget, a saved value never becomes the field's text", async () => {
    await mount({}, fakeMediaWidget());
    const seen: unknown[] = [];
    field("gallery").addEventListener("cms:change", (event) => seen.push((event as CustomEvent).detail.value));
    field("gallery").click();
    await settle();
    await lastContext().commit("m7");
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual(["m7"]);
    expect(field("gallery").textContent).toBe("");
    expect(seen).toEqual(["m7"]);
  });
});

describe("no orphans (rule 7)", () => {
  test("continueInBackground after the popover has closed aborts the task", async () => {
    await mount();
    field("hero").click();
    await settle();
    const ctx = lastContext();
    ctx.cancel();
    const late = fakeTask();
    ctx.continueInBackground(late.task);
    expect(late.abort).toHaveBeenCalledTimes(1);
    expect(field("hero").dataset.cmsState).toBe("idle");
  });
});

describe("one exit (rule 2): the Finish sheet re-checks whichever way the last task leaves", () => {
  test("the last upload failing while the sheet is open finishes Done", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground();
    buttonNamed("Done").click();
    await settle();
    expect(sheet().hidden).toBe(false);
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(sheet().hidden).toBe(true);
  });

  test("the last upload's item gone while the sheet is open finishes Done", async () => {
    stored = { ...stored, items: [] };
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${KEY}:items[_key=a1].photo" data-edit-type="media" data-edit-label="Photo"></div>`,
      );
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground("items[_key=a1].photo");
    buttonNamed("Done").click();
    await settle();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe("the unload guard (rule 4)", () => {
  test("a ready value held by a Discard still holds it until the Discard settles", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    await mount();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const task = await uploadInBackground();
    const pending = deferredAnswer();
    handlers["POST /api/content/discard"] = pending.handler;
    const discarding = handle?.api.discard(KEY);
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(unload()).toBe(true);
    pending.release({ json: { document: wireDocument(published ?? {}, 9) } });
    await discarding;
    await settle();
    expect(unload()).toBe(false);
  });
});

describe("a positional address at ready (rules 3 and 5)", () => {
  beforeEach(() => {
    stored = { ...stored, artists: [{ name: "A" }, { name: "B" }, { name: "C" }] };
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<span data-edit-field="${KEY}:artists" data-edit-type="select">artists</span>
       <div data-edit-field="${KEY}:artists.1.photo" data-edit-type="media" data-edit-label="Photo"></div>`,
    );
  });

  const mountWithListWidget = () =>
    mount({ widgets: { media: markDefaultMediaWidget(fakeMediaWidget()), select: fakeMediaWidget() } });

  /** List saves wait for the returned gate; every other field save answers at once. */
  function holdListSaves() {
    const gate = deferredAnswer();
    const plain = handlers["POST /api/content/field"] as Handler;
    handlers["POST /api/content/field"] = async (body, url) => {
      if (body?.path !== "artists") return plain(body, url);
      const answer = await gate.handler(body, url);
      version += 1;
      return answer;
    };
    return gate;
  }

  async function commitArtists(next: unknown[]): Promise<void> {
    field("artists").click();
    await settle();
    void lastContext().commit(next);
    await settle();
  }

  test("a list write queued after the hand-over and not yet landed counts as moved", async () => {
    await mountWithListWidget();
    const gate = holdListSaves();
    const task = await uploadInBackground("artists.1.photo");
    await commitArtists([{ name: "A" }, { name: "C" }]);
    task.resolve({ id: "m2", alt: "" });
    await settle();
    gate.release({ json: { document: wireDocument() } });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(field("artists.1.photo").dataset.cmsState).toBe("failed");
  });

  test("a list write still pending when the upload was handed over counts as moved", async () => {
    await mountWithListWidget();
    const gate = holdListSaves();
    await commitArtists([{ name: "A" }, { name: "C" }]);
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    gate.release({ json: { document: wireDocument() } });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(field("artists.1.photo").dataset.cmsState).toBe("failed");
  });

  test("the moved hold re-checks after its read: Done meanwhile drops it, and nothing is held", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    await commitArtists([{ name: "A" }, { name: "C" }]);
    // Another editor moves the server on, so the refresh drops the cached document and the hold has to read it again.
    version += 1;
    await handle?.api.refresh();
    await settle();
    const read = deferredAnswer();
    handlers["GET /api/content/document"] = read.handler;
    task.resolve({ id: "m2", alt: "" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    if (!sheet().hidden) buttonNamed("Stop and finish").click();
    await settle();
    read.release({ json: { document: wireDocument(), publishedPayload: published } });
    await settle();
    expect(toastText()).not.toContain(defaultStrings.conflict);
    buttonNamed(defaultStrings.editThisPage).click();
    await settle();
    expect(field("artists.1.photo").dataset.cmsState).not.toBe("failed");
  });
});
