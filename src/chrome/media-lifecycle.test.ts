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
  discardBackground,
  markDefaultMediaWidget,
  positionalLists,
  readMediaOptions,
  shownFieldState,
  startBackgroundMedia,
  taskState,
} from "./media-lifecycle.ts";
import { valueAtPath } from "./dom.ts";
import { Session } from "./session.ts";
import { Toast } from "./ui.ts";
import { defaultStrings, format } from "./strings.ts";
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

const toastNode = () => document.querySelector<HTMLElement>(".cms-toast") as HTMLElement;
/** The ready toast's Save. */
const saveFromToast = () => buttonNamed(defaultStrings.mediaSave, toastNode()).click();
const badgeNode = () => document.querySelector<HTMLElement>(".cms-badge") as HTMLElement;
const unloadBlocked = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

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
  test("a failed save or conflict wins over everything", () => {
    expect(shownFieldState("failed", "failed")).toBe("failed");
    expect(shownFieldState("failed", "running")).toBe("failed");
    expect(shownFieldState("failed", "ready")).toBe("failed");
  });

  test("then a failed task, then a running one, then a ready one, then the save states", () => {
    expect(shownFieldState("saving", "failed")).toBe("failed");
    expect(shownFieldState("saved", "running")).toBe("uploading");
    expect(shownFieldState("idle", "ready")).toBe("ready");
    expect(shownFieldState("saving", undefined)).toBe("saving");
    expect(shownFieldState("saved", undefined)).toBe("saved");
    expect(shownFieldState("idle", undefined)).toBe("idle");
  });

  test("a task without a state counts as running", () => {
    expect(taskState({ done: new Promise(() => {}), abort() {} })).toEqual({ phase: "running", percent: null });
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
  test("closes the popover and shows the field uploading", async () => {
    await mount();
    await uploadInBackground();
    expect(document.querySelector(".cms-field--editing")).toBeNull();
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(fieldPosts()).toHaveLength(0);
  });

  test("the slot's state stays the save queue's: unsaved is false while it uploads", async () => {
    await mount();
    await uploadInBackground();
    field("hero").click();
    await settle();
    expect(lastContext().unsaved).toBe(false);
  });

  test("one task per slot: a new one aborts the old, whose late answer is never ready", async () => {
    await mount();
    const first = await uploadInBackground();
    const second = await uploadInBackground();
    expect(first.abort).toHaveBeenCalledTimes(1);
    first.resolve({ id: "stale", alt: "" });
    await settle();
    expect(field("hero").dataset.cmsState).toBe("uploading");
    second.resolve({ id: "m3", alt: "" });
    await settle();
    saveFromToast();
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m3", alt: "" }]);
  });

  test("a failed task shows the failed outline and an error toast with its action; Retry runs it again", async () => {
    await mount();
    const task = await uploadInBackground();
    task.fail("Hero image: the upload stopped: couldn’t reach the server.");
    await settle();
    expect(field("hero").dataset.cmsState).toBe("failed");
    expect(toastText()).toContain("couldn’t reach the server");
    buttonNamed("Retry", toastNode()).click();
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
});

// ---------- Rule 2: a task that finishes in the background is a ready entry, never a save ----------

describe("a ready entry (rule 2)", () => {
  test("holds the value: nothing is saved, the field shows ready, the badge says ready to save", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("ready");
    field("hero").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(badgeNode().textContent).toBe("Hero image · ready to save");
    expect(badgeNode().classList.contains("cms-badge--ready")).toBe(true);
    field("title").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(badgeNode().classList.contains("cms-badge--ready")).toBe(false);
  });

  test("a toast says it is ready and offers Save and Open, and waits for the editor", async () => {
    await mount();
    const task = await uploadInBackground();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      task.resolve({ id: "m2", alt: "Old" });
      for (let round = 0; round < 12; round += 1) await vi.advanceTimersByTimeAsync(0);
      expect(toastText()).toContain("Hero image is ready.");
      expect(buttonNamed("Save", toastNode())).toBeTruthy();
      expect(buttonNamed("Open", toastNode())).toBeTruthy();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(toastText()).toContain("Hero image is ready.");
    } finally {
      vi.useRealTimers();
    }
  });

  test("the toast never replaces an error toast with actions: it only announces", async () => {
    await mount();
    handlers["POST /api/content/field"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    const task = await uploadInBackground();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(toastText()).toContain("Not saved");
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(toastText()).toContain("Not saved");
    expect(liveText()).toContain("Hero image is ready.");
    expect(field("hero").dataset.cmsState).toBe("ready");
  });
});

// ---------- Rule 3: Save and Open ----------

/** A catch-up that takes another editor's document with a different hero. */
async function catchUp(): Promise<void> {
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
}

describe("Save and Open (rule 3)", () => {
  test("Save commits the ready value through the widget's commit path, with the usual Saved toast", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    saveFromToast();
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
    expect(field("hero").dataset.cmsState).toBe("saved");
    expect(toastText()).toBe(defaultStrings.saved);
  });

  test("Save of a value equal to where the widget started sends nothing", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m1", alt: "Old" });
    await settle();
    saveFromToast();
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("idle");
  });

  test("a catch-up while it runs marks it theirs: Done in its popover holds it as a conflict, never sent", async () => {
    await mount();
    const task = await uploadInBackground();
    await catchUp();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    // The catch-up's error toast is showing, so the ready toast only announced: the popover is the way to save.
    expect(liveText()).toContain("Hero image is ready.");
    field("hero").click();
    await settle();
    lastContext().continueInBackground(task.task);
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).toContain(defaultStrings.conflict);
    expect(field("hero").dataset.cmsState).toBe("failed");
  });

  test("Open mounts the popover from the ready entry; Done there saves it", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    buttonNamed("Open", toastNode()).click();
    await settle();
    const ctx = lastContext();
    expect(ctx.element).toBe(field("hero"));
    expect(ctx.background).toBe(task.task);
    expect(toastText()).not.toContain("is ready");
    await ctx.commit({ id: "m2", alt: "Described" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Described" }]);
    expect(field("hero").dataset.cmsState).toBe("saved");
  });

  test("Discard upload in the popover drops it: nothing is saved and the field is back to idle", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    buttonNamed("Open", toastNode()).click();
    await settle();
    const ctx = lastContext();
    discardBackground(ctx);
    ctx.cancel();
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("idle");
    expect(unloadBlocked()).toBe(false);
    field("hero").click();
    await settle();
    expect(lastContext().background).toBeUndefined();
  });

  test("Save for an item removed meanwhile gives mediaItemGone and writes nothing", async () => {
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
    expect(toastText()).toContain("Photo is ready.");
    saveFromToast();
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).toContain("Photo: the item this image was for was removed, so it wasn’t saved.");
  });

  test("a path error on Save is mediaItemGone too, never a Retry that can't succeed", async () => {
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
    saveFromToast();
    await settle();
    expect(toastText()).toContain("Photo: the item this image was for was removed");
    expect(() => buttonNamed("Retry", toastNode())).toThrow();
  });
});

// ---------- Round 2: an unrelated save is never announced as an upload ----------

describe("no upload announcement on an unrelated save (round 2)", () => {
  test("there is no background-save copy, and a later save of the same slot says Saved", async () => {
    expect("mediaSavedLater" in defaultStrings).toBe(false);
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    saveFromToast();
    await settle();
    field("hero").click();
    await settle();
    await lastContext().commit({ id: "m3", alt: "Old" });
    await settle();
    expect(toastText()).toBe(defaultStrings.saved);
    expect(liveText()).not.toContain("upload");
  });

  test("a save of another field while an entry is ready says Saved, and the entry stays ready", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["title"]);
    expect(toastText()).toBe(defaultStrings.saved);
    expect(field("hero").dataset.cmsState).toBe("ready");
  });
});

// ---------- Rule 8: silent failures ----------

describe("a task whose done rejects on its own (rule 8)", () => {
  test("becomes failed with mediaServerError, and the editor is told", async () => {
    await mount();
    let reject!: (error: unknown) => void;
    const done = new Promise<unknown>((_, no) => {
      reject = no;
    });
    done.catch(() => {});
    const task: BackgroundTask = { done, abort: vi.fn() };
    field("hero").click();
    await settle();
    lastContext().continueInBackground(task);
    expect(field("hero").dataset.cmsState).toBe("uploading");
    reject(new Error("the host task broke"));
    await settle();
    expect(field("hero").dataset.cmsState).toBe("failed");
    expect(toastText()).toContain(defaultStrings.mediaServerError);
    expect(unloadBlocked()).toBe(false);
  });

  test("our own abort is not a failure: nothing is told", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    lastContext().cancel();
    await settle();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(toastText()).not.toContain(defaultStrings.mediaServerError);
    expect(field("hero").dataset.cmsState).toBe("idle");
  });
});

describe("refresh and the back/forward cache", () => {
  test("a document no longer editable: running tasks abort, ready entries drop, with a note (rule 4)", async () => {
    await mount();
    const running = await uploadInBackground("hero");
    const ready = await uploadInBackground("gallery");
    ready.resolve({ id: "m3", alt: "" });
    await settle();
    canEdit = false;
    await handle?.api.refresh();
    await settle();
    expect(running.abort).toHaveBeenCalledTimes(1);
    expect(fieldPosts()).toHaveLength(0);
    expect(liveText()).toContain(format(defaultStrings.mediaCantSave, { label: "Hero image, Gallery" }));
    expect(unloadBlocked()).toBe(false);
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

  test("Stop and finish aborts every upload and writes nothing; with nothing ready, Done goes ahead", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Stop and finish").click();
    expect(hero.abort).toHaveBeenCalled();
    expect(gallery.abort).toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(field("hero").classList.contains("cms-field")).toBe(false);
    hero.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(unloadBlocked()).toBe(false);
  });

  test("Stop and finish with a ready entry left stops the running ones and switches to the ready view (round 3, finding 9)", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    expect(sheet().textContent).toContain("1 upload is still going: Hero image");
    expect(sheet().textContent).toContain("Gallery is ready but not saved.");
    buttonNamed("Stop and finish").click();
    await settle();
    expect(hero.abort).toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
    expect(sheet().hidden).toBe(false);
    expect(buttonNamed("Save and finish", sheet())).toBeTruthy();
    expect(buttonNamed("Discard upload", sheet())).toBeTruthy();
    expect(field("gallery").dataset.cmsState).toBe("ready");
    expect(fieldPosts()).toHaveLength(0);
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

describe("the Finish sheet with ready entries (rule 5)", () => {
  test("only ready: Save and finish / Discard upload, and the sheet stays open without a flash", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    await settle();
    expect(sheet().hidden).toBe(false);
    expect(sheet().textContent).toContain("Hero image is ready but not saved.");
    expect(buttonNamed("Save and finish", sheet())).toBeTruthy();
    expect(buttonNamed("Discard upload", sheet())).toBeTruthy();
    expect(() => buttonNamed("Keep uploading", sheet())).toThrow();
    expect(fieldPosts()).toHaveLength(0);
    expect(onExit).not.toHaveBeenCalled();
  });

  test("several ready: the body names them all", async () => {
    await mount();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    hero.resolve({ id: "m2", alt: "" });
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    expect(sheet().textContent).toContain("2 uploads are ready but not saved: Hero image, Gallery.");
  });

  test("Save and finish saves each, then Done once they settle", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const pending = deferredAnswer();
    const plain = handlers["POST /api/content/field"] as Handler;
    handlers["POST /api/content/field"] = async (body, url) => {
      const answer = await pending.handler(body, url);
      return answer.status ? answer : plain(body, url);
    };
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    hero.resolve({ id: "m2", alt: "" });
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Save and finish", sheet()).click();
    await settle();
    expect(onExit).not.toHaveBeenCalled();
    pending.release({ json: null });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["hero", "gallery"]);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(field("hero").classList.contains("cms-field")).toBe(false);
  });

  test("Save and finish stays in edit mode when a save fails", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    handlers["POST /api/content/field"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Save and finish", sheet()).click();
    await settle();
    expect(onExit).not.toHaveBeenCalled();
    expect(toastText()).toContain("Not saved");
    expect(field("hero").dataset.cmsState).toBe("failed");
  });

  test("the last running fails while the sheet is open: it stays open with the failure, Retry and Stop and finish", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground();
    buttonNamed("Done").click();
    await settle();
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(onExit).not.toHaveBeenCalled();
    expect(sheet().hidden).toBe(false);
    expect(sheet().textContent).toContain("Hero image: the upload stopped.");
    buttonNamed("Retry", sheet()).click();
    await settle();
    expect(buttonNamed("Keep uploading", sheet())).toBeTruthy();
    task.fail("Hero image: the upload stopped.");
    await settle();
    buttonNamed("Stop and finish", sheet()).click();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(task.abort).toHaveBeenCalled();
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

describe("Discard and Restore (rule 4)", () => {
  test("ready during a Discard writes nothing; success drops the running and ready entries and names them", async () => {
    published = { hero: { id: "m1", alt: "Old" }, title: "Hello", gallery: null };
    await mount();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    const pending = deferredAnswer();
    handlers["POST /api/content/discard"] = pending.handler;
    const discarding = handle?.api.discard(KEY);
    await settle();
    hero.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    pending.release({ json: { document: wireDocument(published ?? {}, 9) } });
    await discarding;
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).toContain("Discard dropped the upload for Hero image, Gallery.");
    expect(unloadBlocked()).toBe(false);
  });

  test("a failed Discard leaves them: running still runs, ready still ready, nothing written", async () => {
    await mount();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    const pending = deferredAnswer();
    handlers["POST /api/content/discard"] = pending.handler;
    const discarding = handle?.api.discard(KEY).catch(() => {});
    await settle();
    pending.release({ status: 500, json: { error: { code: "internal", message: "down" } } });
    await discarding;
    await settle();
    expect(hero.abort).not.toHaveBeenCalled();
    expect(fieldPosts()).toHaveLength(0);
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(field("gallery").dataset.cmsState).toBe("ready");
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
    expect(toastText()).toContain("Restore dropped the upload for Hero image.");
  });

  test("a failed Restore leaves a ready entry ready", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    handlers["POST /api/content/restore-revision"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    await handle?.api.restoreRevision(KEY, 1).catch(() => {});
    await settle();
    expect(field("hero").dataset.cmsState).toBe("ready");
    expect(fieldPosts()).toHaveLength(0);
  });
});

describe("the Publish sheet (rule 6)", () => {
  test("notes an upload in progress, also when nothing else is to publish", async () => {
    await mount();
    await uploadInBackground();
    buttonNamed("Publish").click();
    await settle();
    expect(sheet().textContent).toContain(defaultStrings.nothingToPublish);
    expect(sheet().textContent).toContain("Hero image is still uploading and won’t be in this publish.");
  });

  test("notes a ready entry as not saved, and a task that becomes ready while it is open saves nothing", async () => {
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
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["title"]);
    expect(sheet().textContent).toContain("Hero image is ready but not saved, so it won’t be in this publish.");
    expect(sheet().textContent).not.toContain("is still uploading");
    expect(sheet().textContent).not.toContain("m2.jpg");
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
  const items = [
    { _key: "a1", name: "One", photo: null },
    { _key: "b2", name: "Two", photo: null },
  ];

  /** A keyed list of two items, each with a media field addressed by key. `array` answers list writes. */
  function keyedList(array: (body: Record<string, unknown> | undefined) => unknown[]): void {
    const edit = editable(KEY);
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
        `<ul${attrs(edit.list("items", { label: "Items", noun: "item", plural: "items", min: 0, itemLabel: "name", order: "manual" }))}>${li}</ul>`,
      );
    handlers["POST /api/content/array"] = (body) => {
      stored = { ...stored, items: array(body) };
      version += 1;
      return { json: { document: wireDocument() } };
    };
  }

  test("Remove aborts it and counts it as a dropped change", async () => {
    keyedList(() => [items[0]]);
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

  test("a keyed address follows its key: a move keeps the entry, and Save writes to that key", async () => {
    keyedList(() => [items[1], items[0]]);
    await mount();
    const task = await uploadInBackground("items[_key=b2].photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    const up = document.querySelectorAll<HTMLButtonElement>('.cms-item__tools [data-action="up"]')[1];
    up?.click();
    await settle();
    expect(calls.some((call) => call.route === "POST /api/content/array")).toBe(true);
    expect(unloadBlocked()).toBe(true);
    const photo = document.querySelector<HTMLElement>(`[data-edit-field="${KEY}:items[_key=b2].photo"]`);
    expect(photo?.dataset.cmsState).toBe("ready");
    saveFromToast();
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["items[_key=b2].photo"]);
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

describe("one equality for media values (round 1 rule 9)", () => {
  test("a ready value that only writes a legacy id as its object is no change, and sends nothing", async () => {
    stored = { ...stored, hero: "m1" };
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m1", alt: "" });
    await settle();
    saveFromToast();
    await settle();
    expect(fieldPosts()).toHaveLength(0);
  });
});

describe("the content render keeps what is on the page (round 1 rules 1 and 6)", () => {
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

describe("no text write for media (round 1 rule 8)", () => {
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

describe("no orphans (round 1 rule 7)", () => {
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

describe("the unload guard and destroy() (rule 7)", () => {
  test("covers running and ready entries, and lets go once the ready one is saved", async () => {
    await mount();
    expect(unloadBlocked()).toBe(false);
    const task = await uploadInBackground();
    expect(unloadBlocked()).toBe(true);
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(unloadBlocked()).toBe(true);
    saveFromToast();
    await settle();
    expect(unloadBlocked()).toBe(false);
  });

  test("destroy() aborts running entries and drops ready ones, writing nothing", async () => {
    await mount();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    gallery.resolve({ id: "m3", alt: "" });
    await settle();
    handle?.destroy();
    await settle();
    expect(hero.abort).toHaveBeenCalledTimes(1);
    expect(fieldPosts()).toHaveLength(0);
    expect(unloadBlocked()).toBe(false);
  });
});

describe("a positional address (rule 4)", () => {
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

  async function commitArtists(next: unknown[]): Promise<void> {
    field("artists").click();
    await settle();
    void lastContext().commit(next);
    await settle();
  }

  test("a write to its list drops a running entry with a note; its late answer is never ready", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    await commitArtists([{ name: "A" }, { name: "C" }]);
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(liveText()).toContain("Photo: the list changed, so the upload wasn’t saved.");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(field("artists.1.photo").dataset.cmsState).not.toBe("ready");
  });
});

// ---------- Review round 3 on PR #58 ----------

describe("round 3, finding 1: a positional entry drops only once a write to its list has landed", () => {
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

  async function commitArtists(next: unknown[]): Promise<void> {
    field("artists").click();
    await settle();
    void lastContext().commit(next);
    await settle();
  }

  test("a list save that fails keeps the entry ready, with no note", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    handlers["POST /api/content/field"] = () => ({
      status: 500,
      json: { error: { code: "internal", message: "down" } },
    });
    await commitArtists([{ name: "A" }, { name: "C" }]);
    expect(liveText()).not.toContain("the list changed");
    expect(field("artists.1.photo").dataset.cmsState).toBe("ready");
    expect(unloadBlocked()).toBe(true);
  });

  test("a list save that conflicts keeps the entry, with no note", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    handlers["POST /api/content/field"] = () => ({
      status: 409,
      json: { error: { code: "conflict", message: "moved", current: wireDocument(stored, 8) } },
    });
    await commitArtists([{ name: "A" }, { name: "C" }]);
    expect(liveText()).not.toContain("the list changed");
    expect(field("artists.1.photo").dataset.cmsState).toBe("ready");
  });

  test("Save while a write to its list is on its way writes nothing to the index; the landing drops it", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    const save = buttonNamed("Save", toastNode());
    const gate = deferredAnswer();
    const plain = handlers["POST /api/content/field"] as Handler;
    handlers["POST /api/content/field"] = async (body, url) => {
      if (body?.path !== "artists") return plain(body, url);
      await gate.handler(body, url);
      return plain(body, url);
    };
    await commitArtists([{ name: "A" }, { name: "C" }]);
    save.click();
    await settle();
    gate.release({ json: null });
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(liveText()).toContain("Photo: the list changed, so the upload wasn’t saved.");
    expect(unloadBlocked()).toBe(false);
  });
});

describe("round 3, finding 2: a task that finished inside its popover is saved when handed back on leave", () => {
  test("already resolved at hand-over, it is saved, with no ready toast", async () => {
    await mount();
    picked = fakeTask();
    field("hero").click();
    await settle();
    picked = undefined;
    const holding = contexts.length;
    expect(holding).toBe(1);
    // The widget's own upload finished while it was open; leaving hands it over.
    const task = fakeTask();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    lastContext().continueInBackground(task.task);
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
    expect(toastText()).not.toContain("is ready");
  });
});

describe("round 3, finding 3: an abort the registry didn't issue is an abort, not a failure", () => {
  test("a reopened widget's Cancel upload aborting ctx.background leaves the field idle, with nothing told", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    lastContext().background?.abort();
    await settle();
    expect(toastText()).not.toContain(defaultStrings.mediaServerError);
    expect(field("hero").dataset.cmsState).toBe("idle");
    expect(unloadBlocked()).toBe(false);
    expect(task.abort).toHaveBeenCalled();
  });
});

describe("round 3, finding 4: no ready toast while a Publish sheet is open", () => {
  test("ready while the sheet is open offers no Save and announces nothing; it comes back when the sheet closes", async () => {
    await mount();
    const task = await uploadInBackground();
    buttonNamed("Publish").click();
    await settle();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(toastText()).not.toContain("Hero image is ready.");
    expect(liveText()).not.toContain("Hero image is ready.");
    expect(sheet().textContent).toContain("Hero image is ready but not saved");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(toastText()).toContain("Hero image is ready.");
    expect(buttonNamed("Save", toastNode())).toBeTruthy();
  });

  test("a ready toast showing when the sheet opens is hidden", async () => {
    await mount();
    const task = await uploadInBackground();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(toastText()).toContain("Hero image is ready.");
    buttonNamed("Publish").click();
    await settle();
    expect(toastText()).not.toContain("Hero image is ready.");
  });
});

describe("round 3, finding 5: ready or failed while its popover is open is told once it closes", () => {
  test("failed while open, then closed: the failure toast shows", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").click();
    await settle();
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(toastText()).not.toContain("the upload stopped");
    // Opening a sheet is leaving the popover.
    buttonNamed("Revisions").click();
    await settle();
    expect(liveText() + toastText()).toContain("Hero image: the upload stopped.");
  });
});

describe("round 3, finding 6: the Finish sheet's Retry acts on every failure it lists", () => {
  test("two failed: Retry runs both, and a new failure rebuilds the actions", async () => {
    await mount();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    buttonNamed("Done").click();
    await settle();
    hero.fail("Hero image: the upload stopped.");
    await settle();
    gallery.fail("Gallery: the upload stopped.");
    await settle();
    expect(sheet().textContent).toContain("Gallery: the upload stopped.");
    buttonNamed("Retry", sheet()).click();
    await settle();
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(field("gallery").dataset.cmsState).toBe("uploading");
  });
});

describe("round 3, finding 8: the Discard sheet's upload lines follow the phase", () => {
  test("ready and failed entries will be dropped; a change while it is open redraws the line", async () => {
    await mount();
    field("title").click();
    field("title").textContent = "Changed";
    field("title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    const hero = await uploadInBackground("hero");
    const gallery = await uploadInBackground("gallery");
    gallery.fail("Gallery: the upload stopped.");
    await settle();
    buttonNamed("Discard").click();
    await settle();
    expect(sheet().textContent).toContain("The upload for Hero image will stop.");
    expect(sheet().textContent).toContain("The failed upload for Gallery will be dropped.");
    hero.resolve({ id: "m2", alt: "" });
    await settle();
    expect(sheet().textContent).toContain("The ready upload for Hero image will be dropped.");
    expect(sheet().textContent).not.toContain("The upload for Hero image will stop.");
  });
});

// ---------- Review round 4 on PR #58 ----------

/** An upload that is ready by the time the test hands it over: the server answers at once. */
function readyUpload(id = "m2") {
  return startBackgroundMedia({
    client: {
      uploadMedia: async () => ({ status: "ready", media: { id, ...render(id) } }) as never,
      mediaJob: () => new Promise(() => {}),
      cancelMediaJob: async () => {},
    },
    field: { key: KEY, path: "hero" },
    file: Object.assign(new Blob(["x"]), { name: `${id}.jpg` }),
    toValue: (media) => ({ id: media.id, alt: "Old" }),
    failure: () => ({ message: "Hero image: the upload stopped.", action: "Retry" }),
  });
}

describe("round 4, finding 1: a task ready at hand-over settles at once", () => {
  test("startBackgroundMedia's state says ready once it is", async () => {
    const task = readyUpload();
    await settle();
    expect(task.state?.phase).toBe("ready");
  });

  test("handed over ready, it is saved synchronously, before anything else can open", async () => {
    await mount();
    field("hero").click();
    await settle();
    const task = readyUpload();
    await settle();
    lastContext().continueInBackground(task);
    expect(field("hero").dataset.cmsState).toBe("saving");
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
    expect(toastText()).not.toContain("is ready");
  });

  test("a settled task handed over just before Publish opens is not saved behind the sheet", async () => {
    await mount();
    field("hero").click();
    await settle();
    const task = fakeTask();
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    lastContext().continueInBackground(task.task);
    buttonNamed("Publish").click();
    await settle();
    expect(fieldPosts()).toHaveLength(0);
    expect(sheet().textContent).toContain("Hero image is ready but not saved");
  });
});

describe("round 4, findings 2 and 7: a ready value and a list write on its way", () => {
  beforeEach(() => {
    stored = { ...stored, artists: [{ name: "A" }, { name: "B" }, { name: "C" }] };
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<span data-edit-field="${KEY}:artists" data-edit-type="select">artists</span>
       <div data-edit-field="${KEY}:artists.1.photo" data-edit-type="media" data-edit-label="Photo"></div>`,
    );
  });

  /** Holds every save of `artists` until released. */
  function gateArtists() {
    const gate = deferredAnswer();
    const plain = handlers["POST /api/content/field"] as Handler;
    handlers["POST /api/content/field"] = async (body, url) => {
      if (body?.path !== "artists") return plain(body, url);
      const answer = await gate.handler(body, url);
      return answer.status ? answer : plain(body, url);
    };
    return gate;
  }

  async function startArtistsSave(): Promise<void> {
    field("artists").click();
    await settle();
    void lastContext().commit([{ name: "A" }, { name: "C" }]);
    await settle();
  }

  const mountWithListWidget = () =>
    mount({ widgets: { media: markDefaultMediaWidget(fakeMediaWidget()), select: fakeMediaWidget() } });

  test("handed back ready while its list is being written, it is offered, not lost", async () => {
    await mountWithListWidget();
    const gate = gateArtists();
    await startArtistsSave();
    field("artists.1.photo").click();
    await settle();
    const photo = lastContext();
    const task = fakeTask();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    photo.continueInBackground(task.task);
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
    expect(field("artists.1.photo").dataset.cmsState).toBe("ready");
    gate.release({ status: 500, json: { error: { code: "internal", message: "down" } } });
    await settle();
    expect(field("artists.1.photo").dataset.cmsState).toBe("ready");
    expect(liveText() + toastText()).toContain("Photo is ready.");
  });

  test("Save from the ready toast while its list is being written says the list is updating", async () => {
    await mountWithListWidget();
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    const save = buttonNamed("Save", toastNode());
    gateArtists();
    await startArtistsSave();
    save.click();
    expect(liveText()).toContain(defaultStrings.listBusy);
  });
});

describe("round 4, finding 3: an address whose index is past the end of its list", () => {
  test("doesn't exist", () => {
    const payload = { gallery: [{ id: "a" }, { id: "b" }] };
    expect(addressExists(payload, "gallery.1", valueAtPath)).toBe(true);
    expect(addressExists(payload, "gallery.2", valueAtPath)).toBe(false);
  });
});

describe("round 4, finding 5: the badge follows the task while it shows", () => {
  test("a task becoming ready under the badge turns it into ready to save", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(badgeNode().classList.contains("cms-badge--ready")).toBe(false);
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(badgeNode().textContent).toBe("Hero image · ready to save");
    expect(badgeNode().classList.contains("cms-badge--ready")).toBe(true);
  });
});

describe("round 4, finding 6: a broken task offers Open", () => {
  test("its toast's Open reopens the field, which starts afresh", async () => {
    await mount();
    let reject!: (error: unknown) => void;
    const done = new Promise<unknown>((_, no) => {
      reject = no;
    });
    done.catch(() => {});
    field("hero").click();
    await settle();
    lastContext().continueInBackground({ done, abort: vi.fn() });
    reject(new Error("broke"));
    await settle();
    expect(toastText()).toContain(defaultStrings.mediaServerError);
    const before = contexts.length;
    buttonNamed("Open", toastNode()).click();
    await settle();
    expect(contexts.length).toBe(before + 1);
    expect(lastContext().background).toBeUndefined();
  });
});

// ---------- Review round 5 on PR #58 ----------

describe("round 5, finding 1: the Finish sheet keeps Open apart from Retry", () => {
  test("a broken entry gets its own Open; Retry retries only the failed ones", async () => {
    await mount();
    const hero = await uploadInBackground("hero");
    let reject!: (error: unknown) => void;
    const done = new Promise<unknown>((_, no) => {
      reject = no;
    });
    done.catch(() => {});
    field("gallery").click();
    await settle();
    lastContext().continueInBackground({ done, abort: vi.fn() });
    buttonNamed("Done").click();
    await settle();
    hero.fail("Hero image: the upload stopped.");
    reject(new Error("broke"));
    await settle();
    const buttons = [...sheet().querySelectorAll("button")].map((node) => node.textContent);
    expect(buttons.filter((label) => label === "Retry")).toHaveLength(1);
    expect(buttons.filter((label) => label === "Open")).toHaveLength(1);
    const opened = contexts.length;
    buttonNamed("Retry", sheet()).click();
    await settle();
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(field("gallery").dataset.cmsState).toBe("failed");
    // Retry opened nothing: the broken upload's Open is its own.
    expect(contexts).toHaveLength(opened);
  });
});

describe("round 5, finding 2: Save and finish over a list write on its way", () => {
  beforeEach(() => {
    stored = { ...stored, artists: [{ name: "A" }, { name: "B" }, { name: "C" }] };
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<span data-edit-field="${KEY}:artists" data-edit-type="select">artists</span>
       <div data-edit-field="${KEY}:artists.1.photo" data-edit-type="media" data-edit-label="Photo"></div>`,
    );
  });

  test("says the list is updating, and doesn't finish", async () => {
    const onExit = vi.fn();
    await mount({
      onExit,
      widgets: { media: markDefaultMediaWidget(fakeMediaWidget()), select: fakeMediaWidget() },
    });
    const task = await uploadInBackground("artists.1.photo");
    task.resolve({ id: "m2", alt: "" });
    await settle();
    const gate = deferredAnswer();
    const plain = handlers["POST /api/content/field"] as Handler;
    handlers["POST /api/content/field"] = async (body, url) => {
      if (body?.path !== "artists") return plain(body, url);
      await gate.handler(body, url);
      return plain(body, url);
    };
    field("artists").click();
    await settle();
    void lastContext().commit([{ name: "A" }, { name: "C" }]);
    await settle();
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Save and finish", sheet()).click();
    expect(liveText()).toContain(defaultStrings.listBusy);
    await settle();
    expect(onExit).not.toHaveBeenCalled();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["artists"]);
  });
});

describe("round 5, finding 4: the live badge lets go of a field that left the page", () => {
  test("a task change for a field no longer connected hides the badge", async () => {
    await mount();
    const task = await uploadInBackground();
    field("hero").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(badgeNode().hidden).toBe(false);
    field("hero").remove();
    task.resolve({ id: "m2", alt: "" });
    await settle();
    expect(badgeNode().hidden).toBe(true);
  });
});

describe("PR #67 review: the shell carries out a step's effects after the step released their entry", () => {
  test("handed over ready, its render is remembered: the commit's repaint makes no GET media", async () => {
    await mount();
    field("hero").click();
    await settle();
    // A ready answer that carries its render, as the server's does: remembered, it needs no lookup.
    const task = startBackgroundMedia({
      client: {
        uploadMedia: async () => ({ status: "ready", media: { id: "m2", render: render("m2") } }) as never,
        mediaJob: () => new Promise(() => {}),
        cancelMediaJob: async () => {},
      },
      field: { key: KEY, path: "hero" },
      file: Object.assign(new Blob(["x"]), { name: "m2.jpg" }),
      toValue: (media) => ({ id: media.id, alt: "Old" }),
      failure: () => ({ message: "Hero image: the upload stopped.", action: "Retry" }),
    });
    await settle();
    const before = calls.length;
    // remember, commit and release come in one step: the entry is gone when the shell carries them out.
    lastContext().continueInBackground(task);
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
    expect(calls.slice(before).some((call) => call.route === "GET /api/content/media")).toBe(false);
    expect(heroImg().getAttribute("src")).toBe("/m2.jpg");
  });

  test("a task failed with its value known at hand-over (E3) is told failed, then saved", async () => {
    await mount();
    field("hero").click();
    await settle();
    const ready = readyUpload();
    await settle();
    // Its value is known while its state says failed: claimed, told failed and saved in the same step.
    const task = Object.create(ready, {
      state: { value: { phase: "failed", message: "Hero image: the server broke." } },
    }) as BackgroundTask;
    const shown = vi.spyOn(Toast.prototype, "show");
    lastContext().continueInBackground(task);
    // The save's own toast follows at once: the failure toast is proven by its showing.
    expect(shown).toHaveBeenCalledWith("Hero image: the server broke.", "error", []);
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
  });
});

describe("PR #67 review, round 2: the core decides from facts the shell reads fresh at each event", () => {
  const description = (node: Element) =>
    document.getElementById(node.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

  /** A host task with a `state` getter and no `subscribe`: nothing tells the chrome its state changed. */
  function unsubscribedTask() {
    let state: BackgroundTaskState = { phase: "running", percent: 10 };
    const task: BackgroundTask = {
      done: new Promise(() => {}),
      abort: vi.fn(),
      get state() {
        return state;
      },
    };
    return { task, fail: () => (state = { phase: "failed", message: "Hero image: the upload stopped." }) };
  }

  test("a task with no subscribe whose state turns failed counts as failed: Done goes ahead", async () => {
    const onExit = vi.fn();
    await mount({ onExit });
    const host = unsubscribedTask();
    field("hero").click();
    await settle();
    lastContext().continueInBackground(host.task);
    await settle();
    host.fail();
    buttonNamed("Done").click();
    await settle();
    expect(sheet().hidden).toBe(true);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  test("a task with no subscribe whose state turns failed: the field says upload failed", async () => {
    await mount();
    const host = unsubscribedTask();
    field("hero").click();
    await settle();
    lastContext().continueInBackground(host.task);
    await settle();
    expect(description(field("hero"))).toContain("Hero image · uploading");
    host.fail();
    field("hero").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(description(field("hero"))).toContain("Hero image · upload failed");
  });

  test("toast Save with the popover open, whose widget hands its task over in destroy(): no abort, the value saved", async () => {
    /** What `ctx.background` read while the popover closed. */
    const seen: (BackgroundTask | undefined)[] = [];
    const widget = markDefaultMediaWidget({
      mount(ctx) {
        contexts.push(ctx);
        const held = ctx.background;
        return {
          destroy() {
            seen.push(ctx.background);
            // A host widget that hands back whatever it holds as it goes.
            if (held) ctx.continueInBackground(held);
          },
          commit() {
            if (ctx.background) ctx.continueInBackground(ctx.background);
            else ctx.cancel();
          },
        };
      },
    });
    await mount({}, widget);
    const task = await uploadInBackground("hero");
    task.resolve({ id: "m2", alt: "Old" });
    await settle();
    const save = buttonNamed(defaultStrings.mediaSave, toastNode());
    // The editor opens the field from the page, then presses the Save the toast offered.
    field("hero").click();
    await settle();
    expect(lastContext().background).toBe(task.task);
    seen.length = 0;
    save.click();
    await settle();
    expect(seen).toEqual([task.task]);
    expect(task.abort).not.toHaveBeenCalled();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
  });
});

describe("PR #67 review, round 3: claims are per entry, and each effect is carried out on its own", () => {
  /** A host task that counts the chrome's live subscriptions and the notifications they get. */
  function countedTask(abort?: (notify: () => void) => void) {
    let resolve!: (value: unknown) => void;
    const done = new Promise<unknown>((yes) => {
      resolve = yes;
    });
    const listeners = new Set<() => void>();
    let told = 0;
    const notify = () => {
      for (const listener of [...listeners]) listener();
    };
    const task: BackgroundTask = {
      done,
      abort: vi.fn(() => abort?.(notify)),
      state: { phase: "running", percent: 10 },
      subscribe(listener) {
        const counted = () => {
          told += 1;
          listener();
        };
        listeners.add(counted);
        return () => listeners.delete(counted);
      },
    };
    return { task, resolve, notify, subscriptions: () => listeners.size, told: () => told };
  }

  test("one task on two slots (ruling 1): committing one leaves the other its task and its subscription", async () => {
    await mount();
    const shared = countedTask();
    for (const path of ["hero", "gallery"]) {
      field(path).click();
      await settle();
      lastContext().continueInBackground(shared.task);
    }
    await settle();
    // One subscription per claimed entry.
    expect(shared.subscriptions()).toBe(2);
    shared.resolve({ id: "m2", alt: "Old" });
    await settle();
    expect(field("hero").dataset.cmsState).toBe("ready");
    expect(field("gallery").dataset.cmsState).toBe("ready");
    // The hero's popover takes its ready entry and hands it back: committed and released.
    field("hero").click();
    await settle();
    expect(lastContext().background).toBe(shared.task);
    lastContext().continueInBackground(shared.task);
    await settle();
    expect(fieldPosts().map((call) => call.body?.path)).toEqual(["hero"]);
    // The gallery's entry keeps its task and its own subscription, which still reaches it.
    expect(shared.subscriptions()).toBe(1);
    const before = shared.told();
    shared.notify();
    expect(shared.told()).toBe(before + 1);
    expect(field("gallery").dataset.cmsState).toBe("ready");
    field("gallery").click();
    await settle();
    expect(lastContext().background).toBe(shared.task);
    lastContext().continueInBackground(shared.task);
    await settle();
    expect(fieldPosts().map((call) => [call.body?.path, call.body?.value])).toEqual([
      ["hero", { id: "m2", alt: "Old" }],
      ["gallery", { id: "m2", alt: "Old" }],
    ]);
    // Each claim released once: nothing leaked.
    expect(shared.subscriptions()).toBe(0);
  });

  test("a throwing abort() on hand-over (ruling 2): the new task is still claimed and follows done", async () => {
    await mount();
    const old = fakeTask();
    old.abort.mockImplementation(() => {
      throw new Error("host abort broke");
    });
    await uploadInBackground("hero", old);
    field("hero").click();
    await settle();
    const next = fakeTask();
    // The host's throw still reaches the caller, as on main, once every effect of the step is carried out.
    expect(() => lastContext().continueInBackground(next.task)).toThrow("host abort broke");
    expect(old.abort).toHaveBeenCalledTimes(1);
    expect(field("hero").dataset.cmsState).toBe("uploading");
    expect(unloadBlocked()).toBe(true);
    next.resolve({ id: "m3", alt: "" });
    await settle();
    expect(field("hero").dataset.cmsState).toBe("ready");
    saveFromToast();
    await settle();
    expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m3", alt: "" }]);
  });

  test("unsubscribe before abort (ruling 3, a divergence from main): an abort() that notifies synchronously tells nothing", async () => {
    await mount();
    const old = countedTask((notify) => notify());
    field("hero").click();
    await settle();
    lastContext().continueInBackground(old.task);
    await settle();
    expect(old.subscriptions()).toBe(1);
    const before = old.told();
    field("hero").click();
    await settle();
    lastContext().continueInBackground(fakeTask().task);
    expect(old.task.abort).toHaveBeenCalledTimes(1);
    expect(old.told()).toBe(before);
    expect(old.subscriptions()).toBe(0);
  });
});

describe("PR #67 review, round 4: failure toasts, a throwing abort on the mount's own paths, facts read when used", () => {
  test("finding 1: told failed, then done resolves and the value is saved: the failure toast is hidden", async () => {
    await mount();
    const task = await uploadInBackground();
    task.fail("Hero image: the upload stopped.");
    await settle();
    expect(toastText()).toContain("the upload stopped");
    // A host task whose state still says failed when its `done` resolves: ready, announced under the error toast.
    task.resolve({ id: "m1", alt: "Old" });
    await settle();
    expect(field("hero").dataset.cmsState).toBe("ready");
    field("hero").click();
    await settle();
    lastContext().continueInBackground(task.task);
    await settle();
    // Equal to where the widget started: nothing is sent, so no Saved toast covers what is left showing.
    expect(fieldPosts()).toHaveLength(0);
    expect(toastText()).not.toContain("the upload stopped");
  });

  /** A task whose `abort()` throws, as a host task may. */
  function throwingTask(): FakeTask {
    const task = fakeTask();
    task.abort.mockImplementation(() => {
      throw new Error("host abort broke");
    });
    return task;
  }

  test("finding 2: Stop and finish with a throwing abort() still finishes, and reports the error once", async () => {
    const onExit = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount({ onExit });
    const task = await uploadInBackground("hero", throwingTask());
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Stop and finish").click();
    await settle();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(field("hero").classList.contains("cms-field")).toBe(false);
    expect(unloadBlocked()).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "host abort broke" }));
  });

  test("finding 2: destroy() with a throwing abort() still tears everything down", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount();
    await uploadInBackground("hero", throwingTask());
    expect(() => handle?.destroy()).not.toThrow();
    expect(document.querySelector(".cms-root")).toBeNull();
    expect(field("hero").classList.contains("cms-field")).toBe(false);
    expect(unloadBlocked()).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("finding 2: a refresh that stops a task whose abort() throws is not a failed load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mount();
    await uploadInBackground("hero", throwingTask());
    canEdit = false;
    await handle?.api.refresh();
    await settle();
    expect(liveText() + toastText()).not.toContain(defaultStrings.loadFailed);
    expect(liveText() + toastText()).toContain(format(defaultStrings.mediaCantSave, { label: "Hero image" }));
  });

  test("finding 3: a catch-up reads the save slots of its own document's entries only", async () => {
    const other = "pages/other";
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${other}:cover" data-edit-type="media" data-edit-label="Cover"></div>`,
      );
    const summaries = handlers["GET /api/content/documents"] as Handler;
    handlers["GET /api/content/documents"] = async (body, url) => {
      const answer = (await summaries(body, url)) as { json: { documents: Record<string, object> } };
      const home = answer.json.documents[KEY] as object;
      return { json: { documents: { ...answer.json.documents, [other]: { ...home, key: other } } } };
    };
    handlers["GET /api/content/document"] = (_, url) => ({
      json: { document: { ...wireDocument(), key: url.searchParams.get("key") ?? KEY }, publishedPayload: published },
    });
    await mount();
    await uploadInBackground("hero");
    const cover = document.querySelector<HTMLElement>(`[data-edit-field="${other}:cover"]`) as HTMLElement;
    cover.click();
    await settle();
    expect(lastContext().element).toBe(cover);
    lastContext().continueInBackground(fakeTask().task);
    const slot = vi.spyOn(Session.prototype, "slot");
    await catchUp();
    expect(slot.mock.calls.filter(([key]) => key === other)).toEqual([]);
  });

  test("finding 3: a task's state change reads no list slot of its positional address", async () => {
    stored = { ...stored, artists: [{ name: "A" }, { name: "B" }] };
    document
      .querySelector("main")
      ?.insertAdjacentHTML(
        "beforeend",
        `<div data-edit-field="${KEY}:artists.1.photo" data-edit-type="media" data-edit-label="Photo"></div>`,
      );
    await mount();
    const task = await uploadInBackground("artists.1.photo");
    await settle();
    const slot = vi.spyOn(Session.prototype, "slot");
    // The field redraws from its own slot; no list write is looked for, since nothing is saved on a state change.
    task.fail("Photo: the upload stopped.");
    expect(slot.mock.calls.filter(([, path]) => path === "artists")).toEqual([]);
  });
});

describe("PR #67 review, round 5: each host call on its own, and steps the task starts report host errors", () => {
  /** A task whose unsubscribe throws, as a host task may; it still unsubscribes its listener first. */
  function unsubscribeThrows(): FakeTask {
    const fake = fakeTask();
    const subscribe = fake.task.subscribe?.bind(fake.task);
    fake.task.subscribe = (listener) => {
      const end = subscribe?.(listener);
      return () => {
        end?.();
        throw new Error("host unsubscribe broke");
      };
    };
    return fake;
  }

  test("finding 1: Stop and finish still aborts a task whose unsubscribe throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onExit = vi.fn();
    await mount({ onExit });
    const task = await uploadInBackground("hero", unsubscribeThrows());
    buttonNamed("Done").click();
    await settle();
    buttonNamed("Stop and finish").click();
    await settle();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "host unsubscribe broke" }));
  });

  test("finding 1: destroy() still aborts a task whose unsubscribe throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount();
    const task = await uploadInBackground("hero", unsubscribeThrows());
    expect(() => handle?.destroy()).not.toThrow();
    expect(task.abort).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("finding 2: a leaving task whose unsubscribe throws is saved when done resolves, reported once, no unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await mount();
      field("hero").click();
      await settle();
      // Finished inside its popover: leaving hands it over, and its done saves it and lets it go.
      const task = unsubscribeThrows();
      task.resolve({ id: "m2", alt: "Old" });
      lastContext().continueInBackground(task.task);
      await settle();
      for (let tick = 0; tick < 2; tick++) await new Promise((resolve) => process.nextTick(resolve));
      expect(fieldPosts().map((call) => call.body?.value)).toEqual([{ id: "m2", alt: "Old" }]);
      expect(unhandled).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "host unsubscribe broke" }));
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  test("finding 2: a subscribe listener's step that throws never throws into the host's notify; reported once", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount();
    const task = fakeTask();
    // A host task whose state getter throws once, read by the step its own notification starts.
    let broken = false;
    const state = Object.getOwnPropertyDescriptor(task.task, "state")?.get?.bind(task.task);
    Object.defineProperty(task.task, "state", {
      get() {
        if (broken) {
          broken = false;
          throw new Error("host state broke");
        }
        return state?.();
      },
    });
    await uploadInBackground("hero", task);
    await settle();
    broken = true;
    expect(() => task.fail("Hero image: the upload stopped.")).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "host state broke" }));
  });
});
