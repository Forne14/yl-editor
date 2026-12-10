// @vitest-environment happy-dom
// The default media widget's popover, mounted on a fake context with a fake client (spec
// docs/specs/artefacts/2026-11-media-widget.html §2.2-2.7, §3, §8.1, §8.10, §8.13). happy-dom only: it proves the
// states, values and focus rules, not browser behaviour (file dialogs, progress events, decoding).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MediaUploadOptions } from "../http/client.ts";
import { ContentRequestError } from "../http/client.ts";
import type { MediaUploadResult, WireMediaRender } from "../http/wire-types.ts";
import { isDefaultMediaWidget, provideMediaOptions } from "./media-lifecycle.ts";
import { mediaWidget, provideMediaServices, resetMediaWidgetSession, type MediaServices } from "./media-widget.ts";
import { defaultStrings, format } from "./strings.ts";
import type { BackgroundTask, WidgetContext, WidgetHandle } from "./types.ts";
import { createDefaultWidgets, defaultWidgets, provideStatus } from "./widgets.ts";

// ---------- Fixture ----------

interface PendingUpload {
  file: Blob & { name: string };
  options: MediaUploadOptions;
  resolve(result: MediaUploadResult): void;
  reject(error: unknown): void;
}

let uploads: PendingUpload[];
let services: MediaServices;
let resolved: Map<string, WireMediaRender> | Error;
let handle: WidgetHandle | undefined;

const render = (id: string): WireMediaRender => ({
  kind: "image",
  src: `/media/${id}`,
  width: 2400,
  height: 1600,
  filename: `${id}.jpg`,
});

function fakeServices(): MediaServices {
  return {
    client: {
      uploadMedia: vi.fn(
        (_field, file, options = {}) =>
          new Promise<MediaUploadResult>((resolve, reject) => {
            uploads.push({ file, options, resolve, reject });
          }),
      ),
      mediaJob: vi.fn(() => new Promise<never>(() => {})),
      cancelMediaJob: vi.fn(async () => {}),
    },
    resolve: vi.fn(async (ids: readonly string[]) => {
      if (resolved instanceof Error) throw resolved;
      return new Map([...resolved].filter(([id]) => ids.includes(id)));
    }),
    remember: vi.fn(),
  };
}

interface Fixture {
  ctx: WidgetContext;
  commit: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  announce: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  handedOver: BackgroundTask[];
}

/** Mounts the widget on `#field`, as the chrome does: settling the context destroys the widget. */
function open(value: unknown, extra: Partial<WidgetContext> = {}): Fixture {
  const commit = vi.fn(async () => {
    handle?.destroy();
  });
  const cancel = vi.fn(() => handle?.destroy());
  const announce = vi.fn();
  const status = vi.fn();
  const handedOver: BackgroundTask[] = [];
  const ctx: WidgetContext = {
    element: document.getElementById("field") as HTMLElement,
    field: { key: "pages/home", path: "hero", type: "media", label: "Hero image" },
    value,
    unsaved: false,
    commit,
    cancel,
    announce,
    continueInBackground: vi.fn((task: BackgroundTask) => {
      handedOver.push(task);
      handle?.destroy();
    }),
    background: undefined,
    ...extra,
  };
  provideMediaServices(ctx, services);
  provideMediaOptions(ctx, { jobTimeoutMs: 600_000 });
  provideStatus(ctx, status);
  handle = mediaWidget(defaultStrings).mount(ctx);
  handle.focus?.();
  return { ctx, commit, cancel, announce, status, handedOver };
}

const popover = () => document.querySelector<HTMLElement>(".cms-popover.cms-media");

function buttonNamed(label: string): HTMLButtonElement {
  const found = [...(popover()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (candidate) => candidate.textContent === label && !candidate.closest("[hidden]"),
  );
  if (!found) throw new Error(`no visible button ${label}`);
  return found;
}

const hasButton = (label: string) =>
  [...(popover()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].some(
    (candidate) => candidate.textContent === label && !candidate.closest("[hidden]"),
  );

const altInput = () => popover()?.querySelector<HTMLInputElement>("input.cms-input") as HTMLInputElement;
const decorative = () => popover()?.querySelector<HTMLInputElement>("input[type=checkbox]") as HTMLInputElement;
const fileInput = () => popover()?.querySelector<HTMLInputElement>("input[type=file]") as HTMLInputElement;
const errorText = () =>
  [...(popover()?.querySelectorAll<HTMLElement>(".cms-diff") ?? [])]
    .filter((node) => !node.closest("[hidden]"))
    .map((node) => node.textContent ?? "")
    .join("");

function makeFile(name: string, type: string, size = 1200): File {
  const file = new File([new Uint8Array(Math.min(size, 16))], name, { type });
  if (size > 16) Object.defineProperty(file, "size", { value: size });
  return file;
}

/** Picks `file` through the hidden input, as the file dialog does. */
function pick(file: File): void {
  const input = fileInput();
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function settle(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function typeInto(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

const lastUpload = () => uploads.at(-1) as PendingUpload;

beforeEach(() => {
  document.body.innerHTML = `<main><div id="field" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-accept="image/jpeg,image/png,image/webp" data-edit-max-bytes="8000000"><img src="/media/m1" alt="A loaf"></div><p id="outside" tabindex="-1">Outside</p></main>`;
  // The prototype's copy is British: no serial comma in "JPEG, PNG or WebP".
  document.documentElement.lang = "en-GB";
  uploads = [];
  resolved = new Map([["m1", render("m1")]]);
  services = fakeServices();
  resetMediaWidgetSession();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:local"), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------- Registration ----------

test("the default media widget is this one, marked as the package's own", () => {
  expect(isDefaultMediaWidget(defaultWidgets.media)).toBe(true);
  expect(isDefaultMediaWidget(createDefaultWidgets(defaultStrings).media)).toBe(true);
});

// ---------- §2.2 Picker ----------

describe("the picker", () => {
  test("an empty field opens on Choose file, with the hints and only Cancel", () => {
    open(null);
    expect(popover()?.getAttribute("role")).toBe("dialog");
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
    expect(popover()?.textContent).toContain(defaultStrings.mediaDropHint);
    expect(popover()?.textContent).toContain("JPEG, PNG or WebP · up to 8 MB");
    expect(hasButton(defaultStrings.cancel)).toBe(true);
    expect(hasButton(defaultStrings.done)).toBe(false);
  });

  test("the file input is hidden, never a Tab stop, made per popover, with MIME types from accept", () => {
    open(null);
    const first = fileInput();
    expect(first.hidden).toBe(true);
    expect(first.tabIndex).toBe(-1);
    expect(first.accept).toBe("image/jpeg,image/png,image/webp");
    handle?.destroy();
    open(null);
    expect(fileInput()).not.toBe(first);
  });

  test("Choose file opens the file dialog", () => {
    open(null);
    const click = vi.spyOn(fileInput(), "click").mockImplementation(() => {});
    buttonNamed(defaultStrings.mediaChoose).click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  test("a field without hints leaves the accepts line out and the input takes image/*", () => {
    document.getElementById("field")?.removeAttribute("data-edit-accept");
    document.getElementById("field")?.removeAttribute("data-edit-max-bytes");
    open(null);
    expect(fileInput().accept).toBe("image/*");
    expect(popover()?.textContent).not.toContain("up to");
  });

  test("leaving an untouched picker cancels", () => {
    const { cancel, commit } = open(null);
    handle?.commit?.();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });
});

// ---------- §2.2 Filled field, §2.4 alt text and decorative ----------

describe("a filled field", () => {
  test("shows the page's image as the preview, focuses Alt text, offers Replace, Remove image, Cancel and Done", async () => {
    open({ id: "m1", alt: "A loaf" });
    // currentSrc, which the browser resolves: no request of its own.
    expect(popover()?.querySelector<HTMLImageElement>(".cms-media__preview img")?.getAttribute("src")).toMatch(
      /\/media\/m1$/,
    );
    expect(document.activeElement).toBe(altInput());
    expect(altInput().value).toBe("A loaf");
    for (const label of [
      defaultStrings.mediaReplace,
      defaultStrings.mediaRemove,
      defaultStrings.cancel,
      defaultStrings.done,
    ])
      expect(hasButton(label)).toBe(true);
  });

  test("a field that is the img itself has no Remove button", () => {
    document.body.innerHTML = `<img id="field" data-edit-field="pages/home:card" data-edit-type="media" src="/media/m1" alt="">`;
    open({ id: "m1", alt: "" });
    expect(hasButton(defaultStrings.mediaRemove)).toBe(false);
    expect(hasButton(defaultStrings.mediaReplace)).toBe(true);
  });

  test("leaving it untouched cancels; an alt edit commits { id, alt }, trimmed", () => {
    const first = open({ id: "m1", alt: "A loaf" });
    handle?.commit?.();
    expect(first.cancel).toHaveBeenCalledTimes(1);
    const second = open({ id: "m1", alt: "A loaf" });
    typeInto(altInput(), "  A sourdough loaf ");
    press(altInput(), "Enter");
    expect(second.commit).toHaveBeenCalledWith({ id: "m1", alt: "A sourdough loaf" });
  });

  test("an edit back to the same value writes nothing", () => {
    const { cancel, commit } = open({ id: "m1", alt: "A loaf" });
    typeInto(altInput(), "A loaf");
    buttonNamed(defaultStrings.done).click();
    expect(commit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("other keys of the stored value are kept", () => {
    const { commit } = open({ id: "m1", alt: "A loaf", focus: [0.5, 0.5] });
    typeInto(altInput(), "Bread");
    buttonNamed(defaultStrings.done).click();
    expect(commit).toHaveBeenCalledWith({ id: "m1", alt: "Bread", focus: [0.5, 0.5] });
  });

  test("Decorative empties and disables Alt text, gives it back when unticked, and stores decorative", () => {
    const { commit } = open({ id: "m1", alt: "A loaf" });
    decorative().click();
    expect(altInput().disabled).toBe(true);
    expect(altInput().value).toBe("");
    decorative().click();
    expect(altInput().value).toBe("A loaf");
    decorative().click();
    buttonNamed(defaultStrings.done).click();
    expect(commit).toHaveBeenCalledWith({ id: "m1", alt: "", decorative: true });
  });

  test("a decorative value with an alt opens checked, the alt held", () => {
    open({ id: "m1", alt: "Held", decorative: true });
    expect(decorative().checked).toBe(true);
    expect(altInput().value).toBe("");
    decorative().click();
    expect(altInput().value).toBe("Held");
  });

  test("Remove image commits null", () => {
    const { commit } = open({ id: "m1", alt: "A loaf" });
    buttonNamed(defaultStrings.mediaRemove).click();
    expect(commit).toHaveBeenCalledWith(null);
  });

  test("an unreadable value opens the picker, and leaving it untouched writes nothing", () => {
    const { cancel, commit } = open({ id: 7 });
    expect(hasButton(defaultStrings.mediaChoose)).toBe(true);
    handle?.commit?.();
    expect(commit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

// ---------- §8.1 Missing ----------

describe("a saved image the store no longer resolves", () => {
  test("shows the picker with mediaMissing, focus on Choose file, and leaving writes nothing", async () => {
    resolved = new Map();
    const { cancel, commit } = open({ id: "m1", alt: "A loaf" });
    await settle();
    expect(errorText()).toContain(defaultStrings.mediaMissing);
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
    handle?.commit?.();
    expect(commit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("a failed lookup is not a missing image", async () => {
    resolved = new Error("403");
    open({ id: "m1", alt: "A loaf" });
    await settle();
    expect(errorText()).toBe("");
    expect(document.activeElement).toBe(altInput());
  });
});

// ---------- §2.3 Uploading, §8.13 Files ----------

describe("an upload", () => {
  test("a file over the field's maxBytes is refused before sending", async () => {
    open(null);
    pick(makeFile("cardamom-buns.jpg", "image/jpeg", 12_400_000));
    await settle();
    expect(uploads).toHaveLength(0);
    expect(errorText()).toBe("cardamom-buns.jpg is 12.4 MB. The limit here is 8 MB.");
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
  });

  test("a long name is cut in the middle in the row, and the progress bar's label carries it whole", async () => {
    open(null);
    const name = "harbour-at-dusk-from-the-pier-final-v3.jpg";
    pick(makeFile(name, "image/jpeg"));
    await settle();
    const shown = popover()?.querySelector(".cms-media__name")?.textContent ?? "";
    expect([...shown].length).toBeLessThanOrEqual(32);
    expect(shown.endsWith("final-v3.jpg")).toBe(true);
    expect(popover()?.querySelector("progress")?.getAttribute("aria-label")).toBe(`Uploading ${name}`);
  });

  test("progress is floored, never 100 before every byte is sent, never backwards in one send", async () => {
    open(null);
    pick(makeFile("cardamom-buns.jpg", "image/jpeg", 4_000_000));
    await settle();
    expect(uploads).toHaveLength(1);
    const progress = () => popover()?.querySelector("progress") as HTMLProgressElement;
    const meta = () => popover()?.querySelector(".cms-media__file .cms-media__meta")?.textContent;
    expect(popover()?.querySelector(".cms-media__name")?.textContent).toBe("cardamom-buns.jpg");
    expect(progress().getAttribute("aria-label")).toBe("Uploading cardamom-buns.jpg");
    lastUpload().options.onProgress?.({ loaded: 1_699_000, total: 4_000_000 });
    expect(progress().value).toBe(42);
    expect(meta()).toBe("4 MB · 42%");
    lastUpload().options.onProgress?.({ loaded: 1_000_000, total: 4_000_000 });
    expect(progress().value).toBe(42);
    lastUpload().options.onProgress?.({ loaded: 3_999_999, total: 4_000_000 });
    expect(progress().value).toBe(99);
    lastUpload().options.onSent?.();
    expect(progress().hasAttribute("value")).toBe(false);
    expect(meta()).toBe(`4 MB · ${defaultStrings.mediaFinishing}`);
  });

  test("an unknown total is indeterminate, and Done waits as aria-disabled", async () => {
    open(null);
    pick(makeFile("IMG_2041.jpg", "image/jpeg", 4_100_000));
    await settle();
    lastUpload().options.onProgress?.({ loaded: 100, total: null });
    const progress = popover()?.querySelector("progress") as HTMLProgressElement;
    expect(progress.hasAttribute("value")).toBe(false);
    const done = buttonNamed(defaultStrings.done);
    expect(done.getAttribute("aria-disabled")).toBe("true");
    expect(done.disabled).toBe(false);
    expect(hasButton(defaultStrings.mediaCancelUpload)).toBe(true);
  });

  test("the input's value is reset after every read, and a 1-byte probe runs before sending", async () => {
    open(null);
    const file = makeFile("a.png", "image/png");
    const slice = vi.spyOn(file, "slice");
    pick(file);
    expect(fileInput().value).toBe("");
    await settle();
    expect(slice).toHaveBeenCalledWith(0, 1);
    expect(uploads).toHaveLength(1);
  });

  test("a file that can't be read is refused before sending with mediaUnreadable", async () => {
    open(null);
    const file = makeFile("Holiday photos", "");
    Object.defineProperty(file, "slice", {
      value: () => ({ arrayBuffer: () => Promise.reject(new DOMException("gone", "NotReadableError")) }),
    });
    pick(file);
    await settle();
    expect(uploads).toHaveLength(0);
    expect(errorText()).toBe(format(defaultStrings.mediaUnreadable, { name: "Holiday photos" }));
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
  });

  test("a wrong type is refused before sending", async () => {
    open(null);
    buttonNamed(defaultStrings.mediaChoose).focus();
    pick(makeFile("menu.pdf", "application/pdf"));
    await settle();
    expect(uploads).toHaveLength(0);
    expect(errorText()).toBe("PDF isn’t supported. Use JPEG, PNG or WebP.");
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
  });

  test("focus moves from Choose file to Alt text when the upload starts, and stays in a typed input at ready", async () => {
    open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    expect(document.activeElement).toBe(altInput());
    typeInto(altInput(), "Buns");
    lastUpload().resolve({ status: "ready", media: { id: "m9", render: render("m9") } });
    await settle();
    expect(document.activeElement).toBe(altInput());
    expect(popover()?.querySelector<HTMLImageElement>(".cms-media__preview img")?.getAttribute("src")).toBe(
      "/media/m9",
    );
    expect(popover()?.textContent).toContain("buns.jpg · 2400 × 1600");
    expect(services.remember).toHaveBeenCalledWith({ id: "m9", render: render("m9") });
  });

  test("focus on Cancel upload moves to Alt text at ready; Done commits { id, alt }", async () => {
    const { commit, announce } = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    typeInto(altInput(), "Buns on a rack");
    buttonNamed(defaultStrings.mediaCancelUpload).focus();
    lastUpload().resolve({ status: "ready", media: { id: "m9", render: render("m9") } });
    await settle();
    expect(document.activeElement).toBe(altInput());
    expect(announce).toHaveBeenCalledWith(format(defaultStrings.mediaReadyAnnounce, { label: "Hero image" }));
    buttonNamed(defaultStrings.done).click();
    expect(commit).toHaveBeenCalledWith({ id: "m9", alt: "Buns on a rack" });
  });

  test("focus left on body (Safari: a clicked button takes no focus) goes to the new view's control", async () => {
    open(null);
    const press = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperty(press, "pointerType", { value: "mouse" });
    buttonNamed(defaultStrings.mediaChoose).dispatchEvent(press);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    expect(document.activeElement).toBe(altInput());
  });

  test("Enter in Alt text before ready commits nothing and announces the status again", async () => {
    const { commit, announce } = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    announce.mockClear();
    press(altInput(), "Enter");
    expect(commit).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledTimes(1);
  });

  test("progress steps are announced once each, at 25, 50 and 75", async () => {
    const { announce } = open(null);
    pick(makeFile("buns.jpg", "image/jpeg", 1000));
    await settle();
    for (const loaded of [100, 260, 270, 510, 760, 780, 900])
      lastUpload().options.onProgress?.({ loaded, total: 1000 });
    const steps = announce.mock.calls.map(([message]) => String(message)).filter((line) => line.includes("% up"));
    expect(steps).toEqual(
      [25, 50, 75].map((percent) => format(defaultStrings.mediaProgressAnnounce, { label: "Hero image", percent })),
    );
  });

  test("Replace keeps the old alt text, selected, and asks whether it is still right", async () => {
    open({ id: "m1", alt: "A loaf" });
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    const check = () =>
      [...(popover()?.querySelectorAll<HTMLElement>(".cms-media__status--warn") ?? [])].find(
        (node) => node.textContent === defaultStrings.mediaAltCheck,
      ) as HTMLElement;
    expect(altInput().value).toBe("A loaf");
    expect(check().hidden).toBe(false);
    expect(altInput().getAttribute("aria-describedby")).toContain(check().id);
    expect(altInput().selectionStart).toBe(0);
    expect(altInput().selectionEnd).toBe("A loaf".length);
    typeInto(altInput(), "Buns");
    expect(check().hidden).toBe(true);
  });

  test("no blob preview above 20 MB or for a type the browser can't show; a blob error stops them for the session", async () => {
    document.getElementById("field")?.removeAttribute("data-edit-max-bytes");
    open(null);
    pick(makeFile("big.jpg", "image/jpeg", 21_000_000));
    await settle();
    expect(popover()?.querySelector("img.cms-media__thumb")).toBeNull();
    handle?.destroy();
    open(null);
    pick(makeFile("IMG.heic", "image/heic"));
    await settle();
    expect(popover()?.querySelector("img.cms-media__thumb")).toBeNull();
    handle?.destroy();
    open(null);
    pick(makeFile("small.jpg", "image/jpeg"));
    await settle();
    const thumb = popover()?.querySelector("img.cms-media__thumb") as HTMLImageElement;
    expect(thumb.getAttribute("src")).toBe("blob:local");
    thumb.dispatchEvent(new Event("error"));
    expect(popover()?.querySelector("img.cms-media__thumb")).toBeNull();
    handle?.destroy();
    open(null);
    pick(makeFile("again.jpg", "image/jpeg"));
    await settle();
    expect(popover()?.querySelector("img.cms-media__thumb")).toBeNull();
  });
});

// ---------- §2.5 Errors, retry, cancel ----------

describe("failures", () => {
  test("a network drop shows the error, moves focus to Retry, and Retry sends again", async () => {
    open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    buttonNamed(defaultStrings.mediaCancelUpload).focus();
    lastUpload().reject(new TypeError("offline"));
    await settle();
    expect(errorText()).toBe(defaultStrings.mediaNetwork);
    expect(document.activeElement?.textContent).toBe(defaultStrings.retry);
    expect(hasButton(defaultStrings.mediaChooseAnother)).toBe(true);
    buttonNamed(defaultStrings.retry).click();
    await settle();
    expect(uploads).toHaveLength(2);
  });

  test("a server refusal shows the picker with its reason and no Retry", async () => {
    open(null);
    pick(makeFile("scan.png", "image/png"));
    await settle();
    lastUpload().reject(new ContentRequestError(400, "bad_request", "the image is empty"));
    await settle();
    expect(errorText()).toBe("The server refused scan.png: the image is empty");
    expect(hasButton(defaultStrings.retry)).toBe(false);
    expect(document.activeElement?.textContent).toBe(defaultStrings.mediaChoose);
  });

  test("a 413 without a limit says too large for this site", async () => {
    document.getElementById("field")?.removeAttribute("data-edit-max-bytes");
    open(null);
    pick(makeFile("raw.png", "image/png", 9_000_000));
    await settle();
    lastUpload().reject(new ContentRequestError(413, "too_large", "Too large"));
    await settle();
    expect(errorText()).toBe("raw.png is 9 MB, too large for this site.");
  });

  test("a server error says so, with Retry", async () => {
    open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    lastUpload().reject(new ContentRequestError(500, "internal", "boom"));
    await settle();
    expect(errorText()).toBe(defaultStrings.mediaServerError);
    expect(hasButton(defaultStrings.retry)).toBe(true);
  });

  test("Esc mid-upload stops it, says so, and writes nothing", async () => {
    const { cancel, commit, status } = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    const signal = lastUpload().options.signal as AbortSignal;
    press(altInput(), "Escape");
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(defaultStrings.mediaCancelled);
    expect(popover()).toBeNull();
  });

  test("Cancel upload does the same", async () => {
    const { cancel, status } = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    buttonNamed(defaultStrings.mediaCancelUpload).click();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith(defaultStrings.mediaCancelled);
  });
});

// ---------- Background (option B) ----------

describe("leaving mid-upload", () => {
  test("hands the task over, and a reopened popover mounts from ctx.background with the name and typed alt", async () => {
    const first = open(null);
    pick(makeFile("cardamom-buns.jpg", "image/jpeg", 4_000_000));
    await settle();
    typeInto(altInput(), "Buns");
    lastUpload().options.onProgress?.({ loaded: 2_000_000, total: 4_000_000 });
    handle?.commit?.();
    expect(first.handedOver).toHaveLength(1);
    expect(popover()).toBeNull();
    expect(lastUpload().options.signal?.aborted).toBe(false);
    const task = first.handedOver[0] as BackgroundTask;
    open(null, { background: task });
    expect(popover()?.querySelector(".cms-media__name")?.textContent).toBe("cardamom-buns.jpg");
    expect(altInput().value).toBe("Buns");
    expect((popover()?.querySelector("progress") as HTMLProgressElement).value).toBe(50);
  });

  test("the handed-over task resolves with the value written from the alt typed", async () => {
    const first = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    typeInto(altInput(), "Buns");
    handle?.commit?.();
    const task = first.handedOver[0] as BackgroundTask;
    lastUpload().resolve({ status: "ready", media: { id: "m9", render: render("m9") } });
    await expect(task.done).resolves.toEqual({ id: "m9", alt: "Buns" });
  });

  test("a reopened ready task commits on Done, keeps on Esc, and offers Discard upload", async () => {
    const first = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    handle?.commit?.();
    const task = first.handedOver[0] as BackgroundTask;
    lastUpload().resolve({ status: "ready", media: { id: "m9", render: render("m9") } });
    await task.done;
    const esc = open(null, { background: task });
    expect(hasButton(defaultStrings.mediaDiscardUpload)).toBe(true);
    press(altInput(), "Escape");
    expect(esc.cancel).toHaveBeenCalledTimes(1);
    expect(esc.commit).not.toHaveBeenCalled();
    const done = open(null, { background: task });
    typeInto(altInput(), "Buns");
    buttonNamed(defaultStrings.done).click();
    expect(done.commit).toHaveBeenCalledWith({ id: "m9", alt: "Buns" });
  });
});

// ---------- Paste and drop inside the popover ----------

function clipboard(items: { type: string; data?: string; file?: File }[]): DataTransfer {
  const files = items.flatMap((item) => (item.file ? [item.file] : []));
  return {
    types: items.map((item) => (item.file ? "Files" : item.type)),
    files,
    items: [],
    getData: (type: string) => items.find((item) => item.type === type)?.data ?? "",
  } as unknown as DataTransfer;
}

function paste(target: EventTarget, data: DataTransfer): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  target.dispatchEvent(event);
  return event;
}

describe("paste and drop", () => {
  test("an image pasted on a popover control uploads", async () => {
    open(null);
    const event = paste(
      buttonNamed(defaultStrings.mediaChoose),
      clipboard([{ type: "image/png", file: makeFile("image.png", "image/png") }]),
    );
    expect(event.defaultPrevented).toBe(true);
    await settle();
    expect(uploads).toHaveLength(1);
  });

  test("an image is ignored when the clipboard holds RTF, or HTML beyond one img", async () => {
    open(null);
    const choose = buttonNamed(defaultStrings.mediaChoose);
    paste(
      choose,
      clipboard([
        { type: "text/rtf", data: "{\\rtf1}" },
        { type: "image/png", file: makeFile("a.png", "image/png") },
      ]),
    );
    paste(
      choose,
      clipboard([
        { type: "text/html", data: "<table><tr><td>1</td></tr></table>" },
        { type: "image/png", file: makeFile("a.png", "image/png") },
      ]),
    );
    await settle();
    expect(uploads).toHaveLength(0);
    paste(
      choose,
      clipboard([
        { type: "text/html", data: '<meta charset="utf-8"><img src="https://x/a.png">' },
        { type: "image/png", file: makeFile("a.png", "image/png") },
      ]),
    );
    await settle();
    expect(uploads).toHaveLength(1);
  });

  test("a paste Firefox fires on the body with Choose file focused uploads; one with Alt text focused never", async () => {
    open(null);
    buttonNamed(defaultStrings.mediaChoose).focus();
    const image = clipboard([{ type: "image/png", file: makeFile("image.png", "image/png") }]);
    expect(paste(document.body, image).defaultPrevented).toBe(true);
    await settle();
    expect(uploads).toHaveLength(1);
    handle?.destroy();
    uploads = [];
    open({ id: "m1", alt: "A loaf" });
    altInput().focus();
    expect(paste(document.body, image).defaultPrevented).toBe(false);
    // An Excel copy on the body with a button focused: filtered as in the popover.
    buttonNamed(defaultStrings.mediaReplace).focus();
    paste(
      document.body,
      clipboard([
        { type: "text/rtf", data: "{\\rtf1}" },
        { type: "image/png", file: makeFile("a.png", "image/png") },
      ]),
    );
    await settle();
    expect(uploads).toHaveLength(0);
    // Once the popover is gone, its listener is too.
    handle?.destroy();
    handle = undefined;
    expect(paste(document.body, image).defaultPrevented).toBe(false);
  });

  test("a paste into Alt text never uploads", async () => {
    open({ id: "m1", alt: "A loaf" });
    const event = paste(altInput(), clipboard([{ type: "image/png", file: makeFile("a.png", "image/png") }]));
    expect(event.defaultPrevented).toBe(false);
    await settle();
    expect(uploads).toHaveLength(0);
  });

  test("a file drop on the popover uploads the first file and says only one was used", async () => {
    const { status } = open(null);
    const dropZone = popover()?.querySelector(".cms-media__drop") as HTMLElement;
    const transfer = clipboard([
      { type: "image/png", file: makeFile("a.png", "image/png") },
      { type: "image/png", file: makeFile("b.png", "image/png") },
    ]);
    const over = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(over, "dataTransfer", { value: transfer });
    dropZone.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(dropZone.hasAttribute("data-over")).toBe(true);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: transfer });
    dropZone.dispatchEvent(drop);
    expect(dropZone.hasAttribute("data-over")).toBe(false);
    await settle();
    expect(uploads).toHaveLength(1);
    expect(lastUpload().file.name).toBe("a.png");
    expect(status).toHaveBeenCalledWith(defaultStrings.mediaManyFiles);
  });
});

// ---------- Teardown ----------

test("destroy removes the popover and aborts an upload nobody took over", async () => {
  open(null);
  pick(makeFile("buns.jpg", "image/jpeg"));
  await settle();
  const signal = lastUpload().options.signal as AbortSignal;
  handle?.destroy();
  handle = undefined;
  expect(popover()).toBeNull();
  expect(signal.aborted).toBe(true);
  expect(document.getElementById("field")?.outerHTML).toBe(
    `<div id="field" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-accept="image/jpeg,image/png,image/webp" data-edit-max-bytes="8000000"><img src="/media/m1" alt="A loaf"></div>`,
  );
});

// ---------- Mounted by the editor ----------

const DOCUMENT = {
  id: 1,
  key: "pages/home",
  type: "page",
  slug: "home",
  payload: { hero: null },
  isDraft: true,
  publishedAt: null,
  draftUpdatedAt: null,
  previousSlugs: [],
  retiredAt: null,
  version: 1,
  scheduledAt: null,
};

test("in mountEditor, the widget uploads through the editor's own client, on its base", async () => {
  const opened: string[] = [];
  class FakeXhr {
    upload = { addEventListener() {} };
    status = 0;
    responseText = "";
    open(_method: string, url: string) {
      opened.push(url);
    }
    setRequestHeader() {}
    addEventListener() {}
    getResponseHeader() {
      return null;
    }
    abort() {}
    send() {}
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const { pathname } = new URL(input, "http://localhost");
      if (pathname.endsWith("/documents"))
        return new Response(
          JSON.stringify({
            documents: {
              "pages/home": {
                key: "pages/home",
                type: "page",
                version: 1,
                isDraft: true,
                draftUpdatedAt: null,
                publishedAt: null,
                access: { edit: true, publish: true },
              },
            },
          }),
        );
      if (pathname.endsWith("/document"))
        return new Response(JSON.stringify({ document: DOCUMENT, published: { state: "none" } }));
      return new Response(JSON.stringify({ media: {} }));
    }),
  );
  document.body.innerHTML = `<div data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"></div>`;
  const { mountEditor } = await import("./mount.ts");
  const editor = mountEditor({ base: "/cms" });
  await editor.ready;
  (document.querySelector("[data-edit-field]") as HTMLElement).click();
  await settle();
  pick(makeFile("a.png", "image/png"));
  await settle();
  expect(opened).toEqual(["/cms/media?key=pages%2Fhome&path=hero"]);
  editor.destroy();
});

// ---------- Copy for the states the prototype shows ----------

describe("copy", () => {
  test("a failed job with no reason says the generic line, whatever its message", async () => {
    open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    lastUpload().resolve({ status: "processing", job: "j1" });
    await settle();
    (services.client.mediaJob as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "failed",
      reason: " ",
      message: "Something the store said",
    });
    // The first poll waits 1 s.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await settle();
    expect(errorText()).toBe(format(defaultStrings.mediaJobFailedGeneric, { name: "buns.jpg" }));
  });

  test("the progress bar says Processing {name} while the server processes", async () => {
    open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    lastUpload().resolve({ status: "processing", job: "j1" });
    await settle();
    expect(popover()?.querySelector("progress")?.getAttribute("aria-label")).toBe(
      format(defaultStrings.mediaProcessingLabel, { name: "buns.jpg" }),
    );
  });

  test("a failure told outside the popover names the field: mediaFieldMessage", async () => {
    const first = open(null);
    pick(makeFile("buns.jpg", "image/jpeg"));
    await settle();
    handle?.commit?.();
    const task = first.handedOver[0] as BackgroundTask;
    lastUpload().reject(new TypeError("offline"));
    await settle();
    const state = task.state as { phase: string; message: string };
    expect(state.phase).toBe("failed");
    expect(state.message).toBe(
      format(defaultStrings.mediaFieldMessage, { label: "Hero image", message: defaultStrings.mediaNetwork }),
    );
  });
});

// ---------- §2.1 At rest, in edit mode ----------

async function mountPage(html: string, payload: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://localhost");
      if (url.pathname.endsWith("/documents"))
        return new Response(
          JSON.stringify({
            documents: {
              "pages/home": {
                key: "pages/home",
                type: "page",
                version: 1,
                isDraft: true,
                draftUpdatedAt: null,
                publishedAt: null,
                access: { edit: true, publish: true },
              },
            },
          }),
        );
      if (url.pathname.endsWith("/document"))
        return new Response(JSON.stringify({ document: { ...DOCUMENT, payload }, published: { state: "none" } }));
      if (url.pathname.endsWith("/field")) {
        const body = JSON.parse(String(init?.body)) as { path: string; value: unknown };
        payload = { ...payload, [body.path]: body.value };
        return new Response(JSON.stringify({ document: { ...DOCUMENT, payload, version: 2 } }));
      }
      const ids = url.searchParams.getAll("id");
      return new Response(JSON.stringify({ media: Object.fromEntries(ids.map((id) => [id, render(id)])) }));
    }),
  );
  document.body.innerHTML = html;
  const { mountEditor } = await import("./mount.ts");
  const editor = mountEditor();
  await editor.ready;
  return editor;
}

const description = (field: Element) =>
  document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

/** Opens the field and backs out, so the session has loaded its value. */
async function load(field: HTMLElement): Promise<void> {
  field.click();
  await settle();
  press(document.activeElement as HTMLElement, "Escape");
  await settle();
}

describe("a media field at rest", () => {
  test("an empty wrapper carries data-cms-empty with mediaAdd while editing, and gives it back at Done", async () => {
    const editor = await mountPage(
      `<div id="hero" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"></div>`,
      { hero: null },
    );
    const hero = document.getElementById("hero") as HTMLElement;
    expect(hero.getAttribute("data-cms-empty")).toBe(defaultStrings.mediaAdd);
    expect(description(hero)).toContain(defaultStrings.mediaEmpty);
    editor.destroy();
    expect(hero.hasAttribute("data-cms-empty")).toBe(false);
  });

  test("a loaded value with no alt text shows the No alt text chip and says so in its description", async () => {
    const editor = await mountPage(
      `<div id="hero" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/media/m1" alt=""></div>`,
      { hero: { id: "m1", alt: "" } },
    );
    const hero = document.getElementById("hero") as HTMLElement;
    const chip = () => document.querySelector<HTMLElement>(".cms-badge--warning");
    // Not loaded yet: nothing is claimed about its alt text.
    hero.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(chip()?.hidden ?? true).toBe(true);
    await load(hero);
    hero.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(chip()?.hidden).toBe(false);
    expect(chip()?.textContent).toBe(defaultStrings.mediaAltMissing);
    // The field's badge stays the only `.cms-badge`, for hosts and specs that look it up.
    expect(document.querySelectorAll(".cms-badge")).toHaveLength(1);
    expect(description(hero)).toContain(defaultStrings.mediaAltMissing);
    hero.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(chip()?.hidden).toBe(true);
    editor.destroy();
  });

  describe("the No alt text chip is placed from the badge's rendered box", () => {
    // Its gap is a physical margin-left (4px here), read from its computed style: the same in RTL.
    const GAP = 4;
    const place = async (badge: { left: number; top: number; width: number }) => {
      const editor = await mountPage(
        `<div id="hero" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/media/m1" alt=""></div>`,
        { hero: { id: "m1", alt: "" } },
      );
      const style = document.createElement("style");
      style.textContent = `.cms-badge--warning { margin-left: ${GAP}px; }`;
      document.head.append(style);
      const hero = document.getElementById("hero") as HTMLElement;
      await load(hero);
      const rect = (left: number, top: number, width: number, height: number) =>
        ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("cms-badge--warning")) {
          const left = Number.parseFloat(this.style.getPropertyValue("--cms-badge-left")) || 0;
          const top = Number.parseFloat(this.style.getPropertyValue("--cms-badge-top")) || 0;
          // Drawn where its custom properties put it, shifted by its margin: 120 by 20.
          return rect(left + GAP, top, 120, 20);
        }
        if (this.classList.contains("cms-badge")) return rect(badge.left, badge.top, badge.width, 20);
        return rect(0, 0, 0, 0);
      });
      hero.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      const chip = document.querySelector<HTMLElement>(".cms-badge--warning") as HTMLElement;
      expect(chip.hidden).toBe(false);
      const drawn = chip.getBoundingClientRect();
      editor.destroy();
      style.remove();
      return drawn;
    };
    const viewport = () => document.documentElement.clientWidth || window.innerWidth;

    test("after the badge, a gap away, on its line", async () => {
      const drawn = await place({ left: 100, top: 30, width: 100 });
      expect(drawn.left).toBe(200 + GAP);
      expect(drawn.top).toBe(30);
    });

    test("before the badge when after it would overflow, never over it", async () => {
      const width = viewport();
      const drawn = await place({ left: width - 140, top: 30, width: 100 });
      expect(drawn.right).toBe(width - 140 - GAP);
      expect(drawn.top).toBe(30);
    });

    test("on the next line, under the badge, when neither side fits", async () => {
      const width = viewport();
      const drawn = await place({ left: 50, top: 30, width: width - 60 });
      expect(drawn.left).toBe(50);
      expect(drawn.top).toBe(50 + GAP);
      expect(drawn.right).toBeLessThanOrEqual(width);
    });
  });

  test("Remove image: once the render empties the wrapper, the description says it is empty", async () => {
    const editor = await mountPage(
      `<div id="hero" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/media/m1" alt="A loaf"></div>`,
      { hero: { id: "m1", alt: "A loaf" } },
    );
    const hero = document.getElementById("hero") as HTMLElement;
    hero.click();
    await settle();
    buttonNamed(defaultStrings.mediaRemove).click();
    await settle();
    expect(hero.getAttribute("data-cms-empty")).toBe(defaultStrings.mediaAdd);
    expect(description(hero)).toContain(defaultStrings.mediaEmpty);
    editor.destroy();
  });

  test("a decorative value, or one with alt text, has no chip", async () => {
    const editor = await mountPage(
      `<div id="a" data-edit-field="pages/home:a" data-edit-type="media" data-edit-label="A"><img src="/media/m1" alt=""></div>
       <div id="b" data-edit-field="pages/home:b" data-edit-type="media" data-edit-label="B"><img src="/media/m2" alt="Buns"></div>`,
      { a: { id: "m1", alt: "", decorative: true }, b: { id: "m2", alt: "Buns" } },
    );
    for (const id of ["a", "b"]) {
      const field = document.getElementById(id) as HTMLElement;
      await load(field);
      field.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      expect(document.querySelector<HTMLElement>(".cms-badge--warning")?.hidden ?? true).toBe(true);
      expect(description(field)).not.toContain(defaultStrings.mediaAltMissing);
    }
    editor.destroy();
  });

  test("an upload left in the background says uploading, then upload failed, in the description", async () => {
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        upload = { addEventListener() {} };
        status = 0;
        responseText = "";
        private listeners = new Map<string, () => void>();
        open() {}
        setRequestHeader() {}
        addEventListener(type: string, listener: () => void) {
          this.listeners.set(type, listener);
        }
        getResponseHeader() {
          return null;
        }
        abort() {}
        send() {
          (globalThis as { failUpload?: () => void }).failUpload = () => this.listeners.get("error")?.();
        }
      },
    );
    const editor = await mountPage(
      `<div id="hero" data-edit-field="pages/home:hero" data-edit-type="media" data-edit-label="Hero image"><img src="/media/m1" alt="A loaf"></div>`,
      { hero: { id: "m1", alt: "A loaf" } },
    );
    const hero = document.getElementById("hero") as HTMLElement;
    hero.click();
    await settle();
    pick(makeFile("a.png", "image/png"));
    await settle();
    // Leaving: focus moves out of the popover, which hands the upload over.
    const elsewhere = document.body.appendChild(document.createElement("button"));
    elsewhere.focus();
    await settle();
    expect(document.querySelector(".cms-popover.cms-media")).toBeNull();
    expect(description(hero)).toContain(format(defaultStrings.mediaBadgeUploading, { label: "Hero image" }));
    (globalThis as { failUpload?: () => void }).failUpload?.();
    await settle();
    expect(description(hero)).toContain(format(defaultStrings.mediaBadgeFailed, { label: "Hero image" }));
    editor.destroy();
  });
});
